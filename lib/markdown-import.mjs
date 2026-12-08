import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkStringify from 'remark-stringify';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import remarkRehype from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import { visit } from 'unist-util-visit';
import { parse as parseYaml } from 'yaml';
import { SAXParser } from 'parse5-sax-parser';
import parseSrcset from 'parse-srcset';
import { downloadImage } from './media.mjs';

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter).use(remarkStringify);
const render = unified().use(remarkRehype, { allowDangerousHtml: true }).use(rehypeRaw)
  .use(rehypeSanitize, {
    ...defaultSchema,
    tagNames: [...defaultSchema.tagNames, 'picture', 'source'],
    attributes: {
      ...defaultSchema.attributes,
      img: [...defaultSchema.attributes.img, 'srcSet', 'sizes'],
      source: ['srcSet', 'sizes', 'type', 'media']
    },
    strip: [...defaultSchema.strip, 'style', 'video', 'audio', 'iframe', 'object', 'embed']
  }).use(() => tree => visit(tree, 'element', (node, index, parent) => {
    if (node.tagName === 'source' && parent?.tagName !== 'picture') {
      parent.children.splice(index, 1);
      return index;
    }
    if (node.tagName === 'img') {
      node.properties.loading = 'lazy';
      node.properties.decoding = 'async';
    }
  })).use(rehypeStringify);

function remoteUrl(value) {
  if (/^\s*\/\//.test(value)) value = `https:${value.trim()}`;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

const escapeAttribute = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

async function rewriteHtml(html, localize, context) {
  const replacements = [];
  const parser = new SAXParser({ sourceCodeLocationInfo: true });
  parser.on('startTag', tag => {
    if (tag.tagName === 'video' || tag.tagName === 'audio') context.mediaDepth++;
    if (tag.tagName === 'picture') context.pictureDepth++;
    if (context.mediaDepth) return;
    const attributes = tag.tagName === 'img' ? ['src', 'srcset'] :
      tag.tagName === 'source' && context.pictureDepth ? ['srcset'] : [];
    for (const attr of tag.attrs) {
      if (attr.prefix || !attributes.includes(attr.name)) continue;
      replacements.push({ ...tag.sourceCodeLocation.attrs[attr.name], ...attr });
    }
  });
  parser.on('endTag', tag => {
    if (tag.tagName === 'video' || tag.tagName === 'audio') context.mediaDepth = Math.max(0, context.mediaDepth - 1);
    if (tag.tagName === 'picture') context.pictureDepth = Math.max(0, context.pictureDepth - 1);
  });
  parser.end(html);
  for (const attr of replacements.sort((a, b) => b.startOffset - a.startOffset)) {
    let value = attr.value;
    if (attr.name === 'srcset') {
      const candidates = parseSrcset(value);
      const resolved = [];
      for (const candidate of candidates) {
        const src = await localize(candidate.url);
        const descriptor = candidate.w ? ` ${candidate.w}w` : candidate.d ? ` ${candidate.d}x` : '';
        resolved.push(src + descriptor);
      }
      value = resolved.join(', ');
    } else {
      value = await localize(value);
    }
    if (value !== attr.value) {
      html = `${html.slice(0, attr.startOffset)}${attr.name}="${escapeAttribute(value)}"${html.slice(attr.endOffset)}`;
    }
  }
  return html;
}

function plainText(node) {
  if (node.type === 'image' || node.type === 'imageReference' || node.type === 'html') return '';
  return node.value ?? (node.children ?? []).map(plainText).join('');
}

function validDate(value) {
  if (typeof value !== 'string') return false;
  const date = value.slice(0, 10);
  const time = Date.parse(date);
  return /^\d{4}-\d{2}-\d{2}(?:$|T| )/.test(value) && Number.isFinite(time) && new Date(time).toISOString().startsWith(date);
}

function metadata(tree, filename, previousDate) {
  const frontmatter = tree.children.find(node => node.type === 'yaml');
  let fields;
  if (frontmatter) {
    try {
      fields = parseYaml(frontmatter.value, { maxAliasCount: 0 });
    } catch {
      throw new Error('Markdown 开头的 YAML 信息格式有误');
    }
  }
  const headings = tree.children.filter(node => node.type === 'heading');
  const heading = headings.find(node => node.depth === 1) ?? headings[0];
  const title = (typeof fields?.title === 'string' && fields.title.trim()) ||
    (heading && plainText(heading).trim()) || filename.replace(/\.md$/i, '');
  const date = validDate(fields?.date) ? fields.date.slice(0, 10) :
    previousDate ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const paragraph = tree.children.find(node => node.type === 'paragraph' && plainText(node).trim());
  const excerpt = typeof fields?.description === 'string' ? fields.description : paragraph ? plainText(paragraph) : '';
  return { title: title.slice(0, 180), date, excerpt: excerpt.replace(/\s+/g, ' ').trim().slice(0, 140), heading };
}

export async function importMarkdown(source, { filename, id, storeMedia, resolveMedia, mediaPorts, previous, isStoredMedia = () => false }) {
  const tree = markdown.parse(source);
  const { heading, ...summary } = metadata(tree, filename, previous?.date);
  if (!tree.children.some(node => !['yaml', 'definition'].includes(node.type))) throw new Error('Markdown 没有可发布的内容');
  const references = new Set();
  const replacements = [];
  const definitions = new Map();
  const links = [];
  visit(tree, node => {
    if (node.type === 'imageReference') references.add(node.identifier);
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if (node.type === 'linkReference') links.push(node);
    if (['definition', 'image', 'html'].includes(node.type)) replacements.push(node);
  });
  // A definition can be shared by an image and an ordinary link. Localize only the image.
  for (const link of links) {
    const definition = definitions.get(link.identifier);
    if (references.has(link.identifier) && definition && remoteUrl(definition.url)) {
      Object.assign(link, { type: 'link', url: definition.url, title: definition.title });
    }
  }
  const files = new Map();
  const signal = AbortSignal.timeout(45_000);
  const maxTotalBytes = 100 * 1024 * 1024;
  let total = 0;
  const localize = async original => {
    signal.throwIfAborted();
    const remote = remoteUrl(original);
    if (!remote || isStoredMedia(remote)) return original;
    const fragment = remote.hash;
    remote.hash = '';
    if (!files.has(remote.href)) {
      if (files.size >= 60) throw new Error('每个文件最多保存 60 张外部图片');
      const key = createHash('sha256').update(remote.href).digest('hex').slice(0, 24);
      let asset;
      try {
        asset = await downloadImage(remote.href, {
          resolveMedia, mediaPorts, signal,
          remainingBytes: maxTotalBytes - total
        });
      } catch (error) {
        const label = `${remote.hostname}${remote.pathname}`.slice(0, 140);
        const reason = error.name === 'AbortError' || error.name === 'TimeoutError' ? '下载超时' : error.message;
        throw new Error(`无法保存 ${label}（${reason}）`);
      }
      signal.throwIfAborted();
      total += asset.size;
      const url = await storeMedia(`${key}.${asset.extension}`, asset.bytes, asset.type);
      files.set(remote.href, url);
    }
    return files.get(remote.href) + fragment;
  };
  const context = { mediaDepth: 0, pictureDepth: 0 };
  for (const node of replacements) {
    if (node.type === 'html') node.value = await rewriteHtml(node.value, localize, context);
    else if (node.type === 'image' || (references.has(node.identifier) && definitions.get(node.identifier) === node)) {
      node.url = await localize(node.url);
    }
  }
  const normalizedMarkdown = markdown.stringify(tree);
  if (heading?.depth === 1 && plainText(heading).trim() === summary.title) {
    tree.children.splice(tree.children.indexOf(heading), 1);
  }
  const html = render.stringify(await render.run(tree));
  const updatedAt = new Date().toISOString();
  const article = { id, ...summary, createdAt: previous?.createdAt ?? updatedAt, updatedAt, imported: true, html, mediaCount: files.size };
  return { article, markdown: normalizedMarkdown };
}

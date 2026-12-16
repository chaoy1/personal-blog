import { repairFragments } from './fragments.mjs';
import { truncateText } from './validation.mjs';
import { createHash, randomUUID } from 'node:crypto';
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
const render = unified()
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSanitize, {
    ...defaultSchema,
    tagNames: [...defaultSchema.tagNames, 'picture', 'source'],
    attributes: {
      ...defaultSchema.attributes,
      img: [...defaultSchema.attributes.img, 'srcSet', 'sizes'],
      source: ['srcSet', 'sizes', 'type', 'media'],
    },
    strip: [...defaultSchema.strip, 'style', 'video', 'audio', 'iframe', 'object', 'embed'],
  })
  .use(
    () => (tree) =>
      visit(tree, 'element', (node, index, parent) => {
        if (node.tagName === 'source' && parent?.tagName !== 'picture') {
          parent.children.splice(index, 1);
          return index;
        }
        if (node.tagName === 'img') {
          node.properties.loading = 'lazy';
          node.properties.decoding = 'async';
        }
      }),
  )
  .use(rehypeStringify);

function remoteUrl(value) {
  if (/^\s*\/\//.test(value)) value = `https:${value.trim()}`;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

const escapeAttribute = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

async function rewriteHtml(html, localize, context) {
  const replacements = [];
  const parser = new SAXParser({ sourceCodeLocationInfo: true });
  parser.on('startTag', (tag) => {
    if (tag.tagName === 'video' || tag.tagName === 'audio') context.mediaDepth++;
    if (tag.tagName === 'picture') context.pictureDepth++;
    if (context.mediaDepth) return;
    const attributes =
      tag.tagName === 'img'
        ? ['src', 'srcset']
        : tag.tagName === 'source' && context.pictureDepth
          ? ['srcset']
          : [];
    for (const attr of tag.attrs) {
      if (attr.prefix || !attributes.includes(attr.name)) continue;
      replacements.push({ ...tag.sourceCodeLocation.attrs[attr.name], ...attr });
    }
  });
  parser.on('endTag', (tag) => {
    if (tag.tagName === 'video' || tag.tagName === 'audio')
      context.mediaDepth = Math.max(0, context.mediaDepth - 1);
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
  return (
    !date.startsWith('0000') &&
    /^\d{4}-\d{2}-\d{2}(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:(?:0\d|1[0-3]):?[0-5]\d|14:?00))?)?$/.test(
      value,
    ) &&
    Number.isFinite(time) &&
    new Date(time).toISOString().startsWith(date)
  );
}

function metadata(tree, filename, previousDate, restoring) {
  const frontmatter = tree.children.find((node) => node.type === 'yaml');
  let fields;
  if (frontmatter) {
    try {
      fields = parseYaml(frontmatter.value, { maxAliasCount: 0 });
    } catch {
      throw new Error('Markdown 开头的 YAML 信息格式有误');
    }
  }
  const headings = tree.children.filter((node) => node.type === 'heading');
  const heading = headings.find((node) => node.depth === 1) ?? headings[0];
  const title =
    (typeof fields?.title === 'string' && fields.title.trim()) ||
    (heading && plainText(heading).trim()) ||
    filename.replace(/\.md$/i, '');
  if (!hasVisibleText(truncateText(title.trim(), 180)) || title.includes('\0'))
    throw new Error('Markdown 标题不能为空，请填写标题或使用有效的文件名');
  if (typeof fields?.description === 'string' && fields.description.includes('\0'))
    throw new Error('Markdown 摘要包含空字符，请先移除');
  if (!restoring && fields?.date != null && fields.date !== '' && !validDate(fields.date))
    throw new Error('Markdown 发布日期无效，请使用有效的 YYYY-MM-DD 日期');
  const date = validDate(fields?.date)
    ? fields.date.slice(0, 10)
    : (previousDate ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()));
  const paragraph = tree.children.find((node) => node.type === 'paragraph' && plainText(node).trim());
  const excerpt =
    typeof fields?.description === 'string' ? fields.description : paragraph ? plainText(paragraph) : '';
  return {
    title: truncateText(title.trim(), 180),
    readingTime:
      typeof fields?.reading_time === 'string' && /^[1-9]\d{0,6} 分钟$/.test(fields.reading_time)
        ? fields.reading_time
        : undefined,
    date,
    excerpt: truncateText(excerpt.replace(/\s+/g, ' ').trim(), 140),
    heading,
  };
}

function hasVisibleText(text) {
  return /[^\s\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/u.test(text);
}
function hasContent(tree, hidden) {
  let visible = false;
  visit(tree, (node) => {
    if (node.type === 'text' && !hidden.has(node.value.trim()) && hasVisibleText(node.value)) visible = true;
    if (node.type === 'element' && node.tagName === 'img') {
      const { src, srcSet } = node.properties;
      const usable = (url) => typeof url === 'string' && (/^\/(?!\/)\S/.test(url) || !!remoteUrl(url));
      if (usable(src) || (typeof srcSet === 'string' && parseSrcset(srcSet).some((c) => usable(c.url))))
        visible = true;
    }
    if (visible) return false;
  });
  return visible;
}

// Large rectangular tables of literal cells can be rendered row by row.
// Rich cells stay on the remark/rehype path. The whitelist excludes HTML and entities.
function plainTable(source) {
  if (!source.startsWith('|') || source.length > 2_000_000 || !/^[-|\p{L}\p{N} .，。\n]+$/u.test(source))
    return '';
  const rows = source.trimEnd().split('\n');
  if (rows.length < 2 || rows.length > 50002 || !/^\|(?: *-+ *\|)+$/.test(rows[1])) return '';
  const width = rows[1].split('|').length - 2;
  if (width * (rows.length - 1) > 100000) throw new Error('文档结构过于复杂，请拆分大表格');
  const output = ['<table><thead>'];
  const links = new Map();
  let visible = false;
  for (let i = 0; i < rows.length; i++) {
    if (i === 1) {
      output.push('</thead><tbody>');
      continue;
    }
    const row = rows[i].trim();
    if (!row.startsWith('|') || !row.endsWith('|')) return '';
    const cells = row.slice(1, -1).split('|');
    if (cells.length !== width) return '';
    const tag = i ? 'td' : 'th';
    output.push('<tr>');
    for (const value of cells) {
      const text = value.trim();
      if (text) visible = true;
      let cell = text;
      // The plain-cell alphabet still admits GFM www. autolinks.
      if (/www\./i.test(text)) {
        if (!links.has(text)) {
          const tree = render.runSync(markdown.parse(text));
          const paragraph = tree.children[0];
          if (tree.children.length !== 1 || paragraph?.tagName !== 'p') return '';
          links.set(text, render.stringify({ type: 'root', children: paragraph.children }));
        }
        cell = links.get(text);
      }
      output.push('<' + tag + '>' + cell + '</' + tag + '>');
    }
    output.push('</tr>');
  }
  return { visible, html: output.join('') + '</tbody></table>' };
}

// Keep oversized plain tables and fenced code out of the parser's token stream.
// Stand-ins are fenced code nodes, so they never become titles or excerpts.
function compactBlocks(source) {
  const blocks = [];
  if (source.length <= 32768) return { source, blocks };
  const start = /^(\x60{3,}|~{3,})([a-zA-Z0-9_+.#-]*)[ \t]*\n|^\|/gm;
  let match,
    cursor = 0;
  const output = [];
  while ((match = start.exec(source))) {
    const offset = match.index;
    let html = '',
      end,
      visible = true;
    if (match[1]) {
      const close = new RegExp('^ {0,3}' + match[1][0] + '{' + match[1].length + ',}[ \\t]*$', 'gm');
      close.lastIndex = start.lastIndex;
      const found = close.exec(source);
      if (!found) break;
      end = close.lastIndex;
      start.lastIndex = end;
      if (end - offset <= 32768) continue;
      const body = source.slice(offset + match[0].length, found.index);
      visible = hasVisibleText(body);
      html =
        '<pre><code' +
        (match[2] ? ' class="language-' + match[2] + '"' : '') +
        '>' +
        body
          .replaceAll('\0', '\uFFFD')
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;') +
        '</code></pre>';
    } else {
      end = offset;
      do {
        const newline = source.indexOf('\n', end);
        end = newline === -1 ? source.length : newline;
        if (end - offset > 2_000_000) throw new Error('文档结构过于复杂，请拆分大表格');
        if (source[end + 1] !== '|') break;
        end++;
      } while (end < source.length);
      start.lastIndex = Math.max(end, offset + 1);
      if (end - offset <= 32768) continue;
      const table = plainTable(source.slice(offset, end));
      if (!table) continue;
      ({ html, visible } = table);
    }
    const token = 'zhishi' + randomUUID().replaceAll('-', '');
    const marker = '\x60\x60\x60\n' + token + '\n\x60\x60\x60';
    blocks.push({ token, marker, html, raw: source.slice(offset, end), visible });
    output.push(source.slice(cursor, offset), marker);
    cursor = end;
  }
  if (!blocks.length) return { source, blocks };
  output.push(source.slice(cursor));
  return { source: output.join(''), blocks };
}

export async function importMarkdown(
  source,
  {
    filename,
    id,
    storeMedia,
    resolveMedia,
    mediaPorts,
    previous,
    restoring = false,
    isStoredMedia = () => false,
  },
) {
  if (source.includes('\0')) throw new Error('Markdown 含有空字符，请移除后以 UTF-8 格式保存');
  const rawSource = source;
  if (source.includes('\r')) source = source.replace(/\r\n?/g, '\n');
  const literal = source.length > 131072 && /^[\p{L}\p{N}][\p{L}\p{N} ，。！？]+$/u.test(source);
  const compact = literal ? { source: '', blocks: [] } : compactBlocks(source);
  if (compact.source.length > 131072) {
    let cost = 0;
    for (const _ of compact.source.matchAll(/[\n\r|*_\x60~><&\\\[\]#]/g)) {
      if (++cost > 40000) throw new Error('文档结构过于复杂，请拆分表格、代码或段落后重试');
    }
  }
  const tree = literal
    ? { type: 'root', children: [{ type: 'paragraph', children: [] }] }
    : markdown.parse(compact.source);
  const { heading, ...summary } = metadata(tree, filename, previous?.date, restoring);
  if (!tree.children.some((node) => !['yaml', 'definition'].includes(node.type)))
    throw new Error('Markdown 没有可发布的内容');
  const references = new Set();
  const replacements = [];
  const definitions = new Map();
  const links = [];
  visit(tree, (node) => {
    if (node.type === 'imageReference') references.add(node.identifier);
    if (node.type === 'definition' && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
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
  const localize = async (original) => {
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
          resolveMedia,
          mediaPorts,
          signal,
          remainingBytes: maxTotalBytes - total,
        });
      } catch (error) {
        const label = remote.hostname.slice(0, 140);
        const reason =
          error.name === 'AbortError' || error.name === 'TimeoutError'
            ? '下载超时'
            : /^(源站|资源|不支持|图片|单张)/.test(error.message)
              ? error.message
              : '下载失败';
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
    else if (
      node.type === 'image' ||
      (references.has(node.identifier) && definitions.get(node.identifier) === node)
    ) {
      node.url = await localize(node.url);
    }
  }
  let normalizedMarkdown = files.size ? markdown.stringify(tree) : rawSource;
  if (
    heading?.depth === 1 &&
    heading.children.every((node) => node.type === 'text') &&
    plainText(heading).trim() === summary.title
  ) {
    tree.children.splice(tree.children.indexOf(heading), 1);
  }
  let html;
  if (literal) {
    summary.excerpt = truncateText(source, 140);
    html = '<p>' + source + '</p>';
  } else {
    const sanitized = await render.run(tree);
    const hidden = new Set(compact.blocks.filter((block) => !block.visible).map((block) => block.token));
    if (!hasContent(sanitized, hidden)) throw new Error('正文为空，请在标题后补充可显示的内容');
    html = repairFragments(render.stringify(sanitized));
    for (const block of compact.blocks) {
      const tag = '<pre><code>' + block.token + '\n</code></pre>';
      if (!html.includes(tag) || (files.size && !normalizedMarkdown.includes(block.marker)))
        throw new Error('文档中的大段代码或表格无法安全解析，请检查段落边界');
      html = html.replace(tag, () => block.html);
      if (files.size) normalizedMarkdown = normalizedMarkdown.replace(block.marker, () => block.raw);
    }
  }
  const updatedAt = new Date(
    Math.max(Date.now(), previous?.updatedAt ? Date.parse(previous.updatedAt) + 1 : 0),
  ).toISOString();
  const article = {
    id,
    ...summary,
    createdAt: previous?.createdAt ?? updatedAt,
    updatedAt,
    imported: true,
    html,
    mediaCount: files.size,
  };
  return { article, markdown: normalizedMarkdown };
}

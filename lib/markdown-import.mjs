import { deadline } from './workload.mjs';
import { legacySectionIds, promotedTitle, repairFragments } from './fragments.mjs';
import { largeBlocks } from './markdown-blocks.mjs';
import { hasVisibleText, truncateText } from './validation.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { unified } from 'unified';
import { normalizeUri } from 'micromark-util-sanitize-uri';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import remarkRehype from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import { visit } from 'unist-util-visit';
import { parse as parseYaml } from 'yaml';
import { parseSrcset } from './srcset.mjs';
import { imageAddress, imageSource, mediaEdits } from './media-source.mjs';
import {
  closesHtmlText,
  documentReferences,
  renderedChildren,
  visitMediaTags,
  removedMedia,
  scopesHtml,
  finishScope,
  visibleFragment,
} from './html-media.mjs';
import { downloadImage, withinDeadline } from './media.mjs';

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter);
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
    strip: [...defaultSchema.strip, 'style', ...removedMedia, 'iframe', 'embed'],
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
  try {
    const url = new URL(imageAddress(value));
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

// HTML attributes can also be inside Markdown table cells. Keep decoded
// separators and line endings from creating new cells or rows on reimport.
const escapeAttribute = (value) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replace(/[|\r\n]/g, (c) => '&#' + c.charCodeAt(0) + ';');

function imageAttributes(html, context, container) {
  const replacements = [];
  const value = visitMediaTags(html, context, container, (tag) => {
    const attributes = tag.tagName === 'img' ? ['src', 'srcset'] : tag.tagName === 'source' ? ['srcset'] : [];
    for (const attr of tag.attrs) {
      if (attr.prefix || !attributes.includes(attr.name)) continue;
      replacements.push({ ...tag.sourceCodeLocation.attrs[attr.name], ...attr });
    }
  });
  return { value, attributes: replacements };
}
async function rewriteHtml(node, replacements, localize, restoring, edits) {
  let html = node.value;
  const changes = [];
  for (const attr of replacements.sort((a, b) => b.startOffset - a.startOffset)) {
    let value = attr.value;
    const candidates = [];
    if (attr.name === 'srcset') {
      const resolved = [];
      let cursor = 0;
      // Older imports silently discarded bad descriptors. Rebuild these
      // snapshots without losing the fallback image or valid alternatives.
      for (const { start, end, url, descriptorEnd } of parseSrcset(value, {
        skipInvalid: restoring,
      })) {
        const replacement = await localize(url);
        if (url !== replacement) candidates.push({ start, url, replacement });
        if (restoring) resolved.push(replacement + value.slice(end, descriptorEnd));
        else resolved.push(value.slice(cursor, start), replacement);
        cursor = end;
      }
      value = restoring ? resolved.join(', ') : resolved.join('') + value.slice(cursor);
    } else {
      const { start, url } = imageSource(value);
      value = await localize(url);
      if (url !== value) candidates.push({ start, url, replacement: value });
    }
    if (value !== attr.value) {
      const replacement = attr.name + '="' + escapeAttribute(value) + '"';
      if (candidates.length) changes.push({ attr, candidates });
      html = html.slice(0, attr.startOffset) + replacement + html.slice(attr.endOffset);
    }
  }
  if (!restoring) edits.attributes(node, changes);
  node.value = html;
}

function plainText(node) {
  if (node.properties?.dataFootnoteRef != null) return '';
  if (node.type === 'image' || node.type === 'imageReference' || node.type === 'html') return '';
  return node.value ?? (node.children ?? []).map(plainText).join('');
}

// An HTML element can hide multiple Markdown blocks. Match surviving
// headings and paragraphs by their original position, before fetching media.
function sanitizedText(tree) {
  const text = new Map();
  visit(render.runSync(tree), 'element', (node) => {
    if (node.position && /^(?:p|h[1-6])$/.test(node.tagName))
      text.set(node.position.start.offset, plainText(node));
  });
  return (node) => text.get(node.position?.start.offset) ?? '';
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

// Normalize only the prefix we display, even for multi-megabyte paragraphs.
function summarize(text) {
  let result = '',
    space = false,
    remaining = 140;
  for (const ch of text) {
    if (/\s/.test(ch)) {
      space = !!result;
      continue;
    }
    if (space) {
      result += ' ';
      if (!--remaining) break;
      space = false;
    }
    result += ch;
    if (!--remaining) break;
  }
  return result;
}

function metadata(tree, filename, previousDate, restoring, metadataText) {
  const frontmatter = tree.children.find((node) => node.type === 'yaml');
  let fields;
  if (frontmatter) {
    try {
      fields = parseYaml(frontmatter.value, { maxAliasCount: 0 });
    } catch {
      throw new Error('Markdown 开头的 YAML 信息格式有误');
    }
  }
  // Empty headings and cover images stay in the body but cannot supply a title.
  let heading, inferred;
  for (const node of tree.children) {
    if (node.type !== 'heading' || (heading && node.depth !== 1)) continue;
    const candidate = metadataText(node).trim();
    if (!hasVisibleText(candidate)) continue;
    heading = node;
    inferred = candidate;
    if (node.depth === 1) break;
  }
  const title =
    (typeof fields?.title === 'string' && fields.title.trim()) || inferred || filename.replace(/\.md$/i, '');
  if (!hasVisibleText(truncateText(title.trim(), 180)) || title.includes('\0'))
    throw new Error('Markdown 标题不能为空，请填写标题或使用有效的文件名');
  if (typeof fields?.description === 'string' && fields.description.includes('\0'))
    throw new Error('Markdown 摘要包含空字符，请先移除');
  if (!restoring && fields?.date != null && fields.date !== '' && !validDate(fields.date))
    throw new Error('Markdown 发布日期无效，请使用有效的 YYYY-MM-DD 日期');
  const date = validDate(fields?.date)
    ? fields.date.slice(0, 10)
    : (previousDate ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()));
  let excerpt = '';
  if (typeof fields?.description === 'string') excerpt = fields.description;
  else {
    for (const node of tree.children) {
      if (node.type !== 'paragraph') continue;
      const candidate = metadataText(node);
      if (!hasVisibleText(candidate)) continue;
      excerpt = candidate;
      break;
    }
  }
  return {
    title: truncateText(title.trim(), 180),
    readingTime:
      typeof fields?.reading_time === 'string' && /^[1-9]\d{0,6} 分钟$/.test(fields.reading_time)
        ? fields.reading_time
        : undefined,
    date,
    excerpt: summarize(excerpt),
    sectionIds: fields?.zhishi_section_ids === true,
    heading,
  };
}

function hasContent(tree, hidden) {
  let visible = false;
  const usable = (url) => typeof url === 'string' && (/^\/(?!\/)\S/.test(url) || !!remoteUrl(url));
  const hasCandidate = (set) => typeof set === 'string' && parseSrcset(set).some((c) => usable(c.url));
  visit(tree, (node, index, parent) => {
    if (node.type === 'text' && !hidden.has(node.value.trim()) && hasVisibleText(node.value)) visible = true;
    if (node.type === 'element' && node.tagName === 'img') {
      const { src, srcSet } = node.properties;
      visible =
        usable(src) ||
        hasCandidate(srcSet) ||
        (parent.tagName === 'picture' &&
          parent.children
            .slice(0, index)
            .some((sibling) => sibling.tagName === 'source' && hasCandidate(sibling.properties.srcSet)));
    }
    if (visible) return false;
  });
  return visible;
}

// Large rectangular tables of literal cells can be rendered row by row.
// Rich cells stay on the remark/rehype path. The whitelist excludes HTML and entities.
function tableCells(row) {
  row = row.trim();
  return row.slice(row.startsWith('|') ? 1 : 0, row.endsWith('|') ? -1 : undefined).split('|');
}
function plainTable(source) {
  if (source.length > 2_000_000 || /[^-|\p{L}\p{N} .，。\n]/u.test(source)) return '';
  const rows = source.trimEnd().split('\n');
  if (rows.length < 2 || rows.length > 50002 || rows[0].trim() === '|' || !rows[1].includes('|')) return '';
  const separators = tableCells(rows[1]);
  if (!separators.every((cell) => /^ *-+ *$/.test(cell))) return '';
  const width = separators.length;
  if (width * (rows.length - 1) > 100000) throw new Error('文档结构过于复杂，请拆分大表格');
  const output = ['<table><thead>'];
  const links = new Map();
  let visible = false;
  for (let i = 0; i < rows.length; i++) {
    if (i === 1) {
      output.push('</thead><tbody>');
      continue;
    }
    const cells = tableCells(rows[i]);
    if (cells.length !== width) return '';
    const tag = i ? 'td' : 'th';
    output.push('<tr>');
    for (const value of cells) {
      const text = value.trim();
      if (hasVisibleText(text)) visible = true;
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

// Bound temporary allocations for blocks containing many HTML delimiters.
function escapeCode(body) {
  if (!/[&<>]/.test(body)) return body;
  const chunks = [];
  for (let i = 0; i < body.length; i += 32768) {
    const chunk = body.slice(i, i + 32768);
    chunks.push(chunk.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;')));
  }
  return chunks.join('');
}

// Each replacement is located in the small template, never in previous expanded blocks.
function expandBlocks(template, blocks) {
  let cursor = 0;
  const parts = [];
  for (const block of blocks) {
    const marker = '<pre><code>' + block.token + '\n</code></pre>';
    const start = template.indexOf(marker, cursor);
    if (start < 0) throw new Error('文档中的大段代码或表格无法安全解析，请检查段落边界');
    parts.push(template.slice(cursor, start), block.html);
    cursor = start + marker.length;
  }
  return parts.length ? parts.join('') + template.slice(cursor) : template;
}
// Use the same Markdown block type until GFM confirms both boundaries.
function compactBlocks(source) {
  const blocks = [];
  if (source.length <= 32768) return { source, blocks };
  let cursor = 0;
  const output = [];
  for (const { match, offset, end, body } of largeBlocks(source, true)) {
    let html = '',
      tablePrefix,
      visible = true;
    if (match[1]) {
      visible = hasVisibleText(body);
      html =
        '<pre><code' +
        (match[2] ? ' class="language-' + match[2] + '"' : '') +
        '>' +
        escapeCode(body) +
        '</code></pre>';
    } else {
      const candidate = source.slice(offset, end);
      // A delimiter can belong to an unpiped header on the preceding line.
      // Replacing it with a text cell would silently move the table start.
      if (offset) {
        const firstLine = candidate.slice(0, candidate.indexOf('\n'));
        // A short dash run may also underline a preceding setext heading.
        if (/^-- *$/.test(firstLine)) tablePrefix = firstLine + '\n|-|\n';
        else if (firstLine.includes('|') && tableCells(firstLine).every((cell) => /^ *-+ *$/.test(cell)))
          tablePrefix = (firstLine + '\n').repeat(2);
      }
      const table = plainTable(candidate);
      if (!table) continue;
      ({ html, visible } = table);
    }
    const token = 'zhishi' + randomUUID().replaceAll('-', '');
    const fence = '\x60\x60\x60\n' + token + '\n\x60\x60\x60';
    const marker = match[1]
      ? fence
      : tablePrefix
        ? tablePrefix + '|' + token + '|'
        : '|' + token + '|\n|-|\n|x|';
    blocks.push({
      token,
      marker,
      html,
      raw: source.slice(match.index, end),
      visible,
      indent: offset - match.index,
    });
    output.push(source.slice(cursor, offset), marker);
    cursor = end;
  }
  if (!blocks.length) return { source, blocks };
  output.push(source.slice(cursor));
  return { source: output.join(''), blocks };
}

function isPromotedHeading(tree, heading, title) {
  return (
    heading?.depth === 1 &&
    tree.children.find((node) => !['yaml', 'definition'].includes(node.type)) === heading &&
    heading.children.every((node) => node.type === 'text') &&
    plainText(heading).trim() === title
  );
}

export function legacyPromotedTitle(source, title) {
  // Old imports removed the first plain H1 even after an introduction.
  // Count real rendered headings, including raw HTML and nested blocks,
  // so a second identical H1 cannot masquerade as the removed one.
  const { tree, compact } = parseDocument(source.replace(/\r\n?/g, '\n'));
  const heading = tree.children.find((node) => node.type === 'heading' && node.depth === 1);
  if (
    !heading ||
    !heading.children.every((node) => node.type === 'text') ||
    plainText(heading).trim() !== title
  )
    return null;
  const marker = randomUUID();
  heading.children = [{ type: 'text', value: marker }];
  let index = -1,
    count = 0,
    h1Count = 0;
  visit(render.runSync(scanDocument(tree, compact).view), 'element', (node) => {
    if (!/^h[1-6]$/.test(node.tagName)) return;
    if (node.tagName === 'h1') {
      h1Count++;
      if (plainText(node) === marker) index = count;
    }
    count++;
  });
  return index === -1 ? null : { index, h1Count };
}

function parseDocument(source) {
  const bom = Number(source.startsWith('\uFEFF'));
  // A repeated Unicode class can exhaust V8's regexp stack on a 50 MiB
  // two-byte string. Search for a disallowed character in a single pass.
  const content = source.slice(bom);
  const literal =
    content.length > 131072 && /^[\p{L}\p{N}]/u.test(content) && !/[^\p{L}\p{N} ，。！？]/u.test(content);
  const compact = literal ? { source: '', blocks: [] } : compactBlocks(source);
  const parseChecked = (text) => {
    if (text.length > 131072) {
      let cost = 0;
      for (const _ of text.matchAll(/[\n\r|*_\x60~><&\\\[\]#]/g)) {
        if (++cost > 40000) throw new Error('文档结构过于复杂，请拆分表格、代码或段落后重试');
      }
    }
    return markdown.parse(text);
  };
  let tree = literal
    ? { type: 'root', children: [{ type: 'paragraph', children: [] }] }
    : parseChecked(compact.source);
  while (compact.blocks.length) {
    // A table inside a list or with a rich continuation is not an exact
    // top-level match. Restore those candidates before rendering anything.
    const pending = new Map(compact.blocks.map((block) => [block.marker, block]));
    const confirmed = [];
    for (const [i, node] of tree.children.entries()) {
      if (node.type !== 'code' && node.type !== 'table') continue;
      const { start, end } = node.position;
      const marker = compact.source.slice(start.offset + bom, end.offset + bom);
      const block = pending.get(marker);
      if (!block) continue;
      pending.delete(marker);
      confirmed.push(block);
      // A code node keeps the token out of headings, excerpts and table formatting.
      tree.children[i] = { type: 'code', value: block.token };
    }
    // Retried blocks may precede an earlier match. Expand in final tree order.
    compact.blocks = confirmed;
    if (!pending.size) break;
    for (const block of pending.values()) {
      let replacement = block.raw.slice(block.indent);
      // A setext underline, closing fence or literal HTML line can look
      // like the start of a large block. Check for blocks it obscured.
      if (/^(?:-- *|(?:~{3,}|\x60{3,})[^\n]*)\n/.test(replacement)) {
        const start = replacement.indexOf('\n') + 1;
        const retry = compactBlocks(replacement.slice(start));
        replacement = replacement.slice(0, start) + retry.source;
        compact.blocks.push(...retry.blocks);
      }
      compact.source = compact.source.replace(block.marker, () => replacement);
    }
    tree = parseChecked(compact.source);
  }
  return { tree, compact, literal };
}

// The view and the list of images come from the same walk. Keep the
// original Markdown tree intact for source downloads and URL edits.
function scanDocument(tree, compact) {
  const references = new Map();
  const { definitions, links, referenced, useFootnote } = documentReferences(tree);
  const replacements = Array.from(definitions.values(), (node) => ({ node }));
  let hasHtml = false;
  const omitted = new Set();
  const bom = Number(compact.source.startsWith('\uFEFF'));
  function scan(node, context, container) {
    if (node.type === 'definition' || node.type === 'footnoteDefinition') return null;
    if (node.type === 'html') {
      hasHtml = true;
      const { value, attributes } = imageAttributes(node.value, context, container);
      if (attributes.length) replacements.push({ node, attributes });
      return value ? { ...node, value } : null;
    }
    if (context.rawText && !closesHtmlText(node, context.rawText.tag)) {
      // A Markdown paragraph inside raw text is literal, including markup.
      // A compacted code block has no position or usable literal source.
      if (!node.position && node.type === 'code') {
        if (visibleFragment(node.value, context))
          throw new Error('文档中的大段代码或表格无法安全解析，请检查段落边界');
        omitted.add(node.value);
        return null;
      }
      const { start, end } = node.position;
      const value = visibleFragment(compact.source.slice(bom + start.offset, bom + end.offset), context);
      return value ? { type: 'html', value, position: node.position } : null;
    }
    if (!context.media && !context.rawText) {
      if (node.type === 'footnoteReference') useFootnote(node);
      if (node.type === 'imageReference') {
        if (!references.has(node.identifier)) references.set(node.identifier, []);
        references.get(node.identifier).push(node);
      }
      if (node.type === 'image') replacements.push({ node });
    }
    if (!node.children) {
      if (!context.media) return node;
      if (node.type === 'code' && !node.position) omitted.add(node.value);
      return null;
    }
    const scope = scopesHtml(node) ? { ...context } : context;
    const children = renderedChildren(node)
      .map((child) => scan(child, scope, node))
      .filter(Boolean);
    if (scope !== context) {
      finishScope(context, scope);
    }
    if (
      !children.length &&
      node.type !== 'root' &&
      (context.media || (node.children.length && node.type !== 'tableCell'))
    )
      return null;
    return { ...node, children };
  }
  const view = scan(tree, { render: true });
  // Each footer starts in a fresh HTML context. Even an empty note needs
  // an anchor for its reference and a backlink to the body.
  for (const note of referenced) {
    const context = { render: true };
    const children = note.children.map((child) => scan(child, context, note)).filter(Boolean);
    view.children.push({ ...note, children });
  }
  for (const definition of definitions.values()) view.children.push(definition);
  if (definitions.size || referenced.size)
    replacements.sort((a, b) => a.node.position.start.offset - b.node.position.start.offset);
  return { view, hasHtml, omitted, references, replacements, links };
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
  const { tree, compact, literal } = parseDocument(source);
  if (!tree.children.some((node) => !['yaml', 'definition'].includes(node.type)))
    throw new Error('Markdown 没有可发布的内容');
  const { view, hasHtml, omitted, references, replacements, links } = scanDocument(tree, compact);
  const { heading, sectionIds, ...summary } = metadata(
    tree,
    filename,
    previous?.date,
    restoring,
    hasHtml ? sanitizedText(view) : plainText,
  );
  const edits = mediaEdits(compact);
  const files = new Map();
  const limit = deadline();
  const signal = limit ? AbortSignal.any([limit, AbortSignal.timeout(45000)]) : AbortSignal.timeout(45000);
  const maxTotalBytes = 100 * 1024 * 1024;
  let total = 0;
  const localize = async (original) => {
    signal.throwIfAborted();
    const remote = remoteUrl(original);
    if (!remote) {
      if (!restoring && original.trim() && !/^(?:\/(?![\/\\])|#)/.test(imageAddress(original)))
        throw new Error('图片无法从本地路径上传，请使用 HTTPS 图片地址或以 / 开头的站内路径。');
      return original;
    }
    if (isStoredMedia(remote)) return original;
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
      const url = await withinDeadline(
        storeMedia(key + '.' + asset.extension, asset.bytes, asset.type, signal),
        signal,
      ).catch((error) => {
        if (signal.aborted) throw new Error('图片保存超时，请重试');
        throw error;
      });
      files.set(remote.href, url);
    }
    return files.get(remote.href) + fragment;
  };
  for (const { node, attributes } of replacements) {
    if (attributes) await rewriteHtml(node, attributes, localize, restoring, edits);
    else if (node.type === 'image' || references.has(node.identifier)) {
      // Match mdast-util-to-hast before resolving a Markdown destination.
      // Raw HTML attributes follow the browser's own URL parsing rules.
      const destination = normalizeUri(node.url);
      const url = await localize(destination);
      if (url === destination) continue;
      if (node.type === 'definition' && links.has(node.identifier)) {
        // Inline only the visible images. The shared definition and all
        // ordinary links, including raw text examples, keep their spelling.
        for (const image of references.get(node.identifier)) {
          edits.destination(image, url, node.title);
          Object.assign(image, { type: 'image', url, title: node.title });
        }
      } else {
        edits.destination(node, url);
        node.url = url;
      }
    }
  }
  const normalizedMarkdown = files.size ? edits.apply(rawSource) : rawSource;
  const promoted = isPromotedHeading(tree, heading, summary.title);
  if (promoted) {
    tree.children.splice(tree.children.indexOf(heading), 1);
  }
  let html;
  if (literal) {
    if (!hasVisibleText(source)) throw new Error('正文为空，请在标题后补充可显示的内容');
    summary.excerpt = summarize(source);
    html = '<p>' + source.trim() + '</p>';
  } else {
    const sanitized = await render.run(hasHtml ? scanDocument(tree, compact).view : tree);
    const hidden = new Set(compact.blocks.filter((block) => !block.visible).map((block) => block.token));
    if (!hasContent(sanitized, hidden)) throw new Error('正文为空，请在标题后补充可显示的内容');
    html = repairFragments(render.stringify(sanitized));
    html = expandBlocks(
      html,
      compact.blocks.filter((block) => !omitted.has(block.token)),
    );
  }
  // Preserve the original heading order without changing downloaded Markdown.
  if (sectionIds && /<h2\b/.test(html)) html = legacySectionIds + html;
  if (promoted && /<h[1-6]\b/.test(html)) html = promotedTitle + html;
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

import {
  destinationOffsets,
  htmlOffsets,
  attributeOffsets,
  imageSource,
  imageAddress,
} from '../lib/media-source.mjs';
import { normalizeUri } from 'micromark-util-sanitize-uri';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import { visit } from 'unist-util-visit';
import { parseSrcset } from '../lib/srcset.mjs';
import {
  visitMediaTags,
  finishScope,
  scopesHtml,
  documentReferences,
  renderedChildren,
} from '../lib/html-media.mjs';
import { decodeHTMLAttribute } from 'entities';

const parser = unified().use(remarkParse).use(remarkFrontmatter).use(remarkGfm);

// Only change the URL prefix. Do not reserialize surrounding Markdown, HTML or example text.
export function mediaRewriter(oldRoot, newRoot, paths) {
  const legacy = new URL(oldRoot);
  const destination = new URL(newRoot);
  // Only scheme and host are case-insensitive. Keep the exact bucket path
  // and source offsets for the prefix edit, including in encoded attributes.
  const originLength = oldRoot.indexOf('/', oldRoot.indexOf('://') + 3);
  const origin = oldRoot.slice(0, originLength).toLowerCase();
  const rootPath = oldRoot.slice(originLength);
  const schemeLength = legacy.protocol === 'https:' ? legacy.protocol.length : 0;
  const searchRoot = oldRoot.slice(schemeLength);
  function rootLength(text, offset = 0) {
    const prefix = text.startsWith('//', offset) ? origin.slice(schemeLength) : origin;
    return text.slice(offset, offset + prefix.length).toLowerCase() === prefix &&
      text.startsWith(rootPath, offset + prefix.length)
      ? prefix.length + rootPath.length
      : 0;
  }
  function eligible(value) {
    const url = imageAddress(value);
    if (!rootLength(url)) return false;
    try {
      const { pathname } = new URL(url);
      if (!pathname.startsWith(legacy.pathname)) return false;
      const path = pathname.slice(legacy.pathname.length);
      // Dot segments may escape the bucket or point back into the old one.
      const migrated = new URL(newRoot + url.slice(oldRoot.length));
      return migrated.pathname === destination.pathname + path && paths.has(decodeURIComponent(path));
    } catch {
      return false;
    }
  }
  function rewriteFigure(src) {
    // figureSource treats anything without a literal HTTP(S) scheme as a local path.
    if (!/^https?:\/\//i.test(src) || !eligible(imageSource(src).url)) return src;
    if (!rootLength(src)) throw new Error('无法可靠定位图片地址，停止迁移');
    return newRoot + src.slice(oldRoot.length);
  }
  function rewriteText(source, field) {
    // micromark discards one initial BOM before calculating source positions.
    const bom = field === 'markdown' && source.startsWith('\uFEFF') ? 1 : 0;
    if (!source.includes(searchRoot)) {
      // Escaped destinations still need the same position checks as literal URLs.
      let decoded = source;
      if (field === 'markdown' && decoded.includes('\\'))
        decoded = decoded.replace(/\\([!-/:-@\x5b-\x60{-~])/g, '$1');
      if (field === 'markdown') decoded = decoded.replace(/(\r\n?|\n)[ \t>]+/g, '$1');
      if (decoded.includes('&')) decoded = decodeHTMLAttribute(decoded);
      if (
        !decoded
          .replace(/[\t\r\n]/g, '')
          .toLowerCase()
          .includes(searchRoot.toLowerCase())
      )
        return source;
    }
    const edits = new Set();
    let destinations;
    function mark(node) {
      // Markdown destinations are percent-encoded by mdast-util-to-hast
      // before the browser resolves them, unlike raw HTML attributes.
      if (!eligible(normalizeUri(node.url))) return;
      destinations ??= destinationOffsets(source);
      const offset = destinations.get(node.position.start.offset)?.start;
      if (offset === undefined || !rootLength(source, bom + offset))
        throw new Error('无法可靠定位图片地址，停止迁移');
      edits.add(bom + offset);
    }
    let codeDepth = 0;
    const ignoredTags = ['pre', 'code'];
    function html(text, originalOffset, context, container) {
      visitMediaTags(
        text,
        context,
        container,
        (tag) => {
          if (ignoredTags.includes(tag.tagName)) codeDepth++;
          if (codeDepth || !['img', 'source'].includes(tag.tagName)) return;
          for (const attr of tag.attrs) {
            if (attr.name !== 'src' && attr.name !== 'srcset') continue;
            if (tag.tagName === 'source' && attr.name !== 'srcset') continue;
            const loc = tag.sourceCodeLocation.attrs[attr.name];
            const candidates = attr.name === 'src' ? [imageSource(attr.value)] : parseSrcset(attr.value);
            const raw = text.slice(loc.startOffset, loc.endOffset);
            if (!candidates.some(({ url }) => eligible(url))) continue;
            for (const { url, start } of attributeOffsets(raw, attr.value, candidates)) {
              if (eligible(url)) {
                if (!rootLength(raw, start)) throw new Error('无法可靠定位图片地址，停止迁移');
                const offset = originalOffset(loc.startOffset + start);
                if (!rootLength(source, offset)) throw new Error('无法可靠定位图片地址，停止迁移');
                edits.add(offset);
              }
            }
          }
        },
        (tag) => {
          if (ignoredTags.includes(tag.tagName)) codeDepth = Math.max(0, codeDepth - 1);
        },
      );
    }
    if (field === 'html') html(source, (offset) => offset, {});
    else {
      const tree = parser.parse(source);
      const { definitions: defs, links, referenced, useFootnote } = documentReferences(tree);
      const refs = new Set();
      // Unclosed raw tags cannot extend beyond their Markdown container.
      function scan(node, context, container) {
        if (node.type === 'definition' || node.type === 'footnoteDefinition') return;
        const initialDepth = codeDepth;
        if (node.type === 'html') {
          const start = bom + node.position.start.offset,
            end = bom + node.position.end.offset;
          html(node.value, htmlOffsets(source.slice(start, end), node.value, start), context, container);
          return;
        }
        if (node.type === 'footnoteReference' && !context.rawText && !context.media) useFootnote(node);
        if (!codeDepth && !context.rawText && !context.media) {
          if (node.type === 'image') mark(node);
          if (node.type === 'imageReference') refs.add(node.identifier);
        }
        const scope = scopesHtml(node) ? { ...context } : context;
        for (const child of renderedChildren(node)) scan(child, scope, node);
        if (scope !== context) {
          codeDepth = Math.min(initialDepth, codeDepth);
          finishScope(context, scope);
        }
      }
      scan(tree, {});
      for (const note of referenced) {
        const context = {};
        codeDepth = 0;
        for (const child of note.children) scan(child, context, note);
      }
      for (const id of refs) {
        const def = defs.get(id);
        // A shared definition also changes an ordinary link. Keep it on the legacy bucket.
        if (def && !links.has(id)) mark(def);
      }
    }
    let cursor = 0;
    const chunks = [];
    for (const index of [...edits].sort((a, b) => a - b)) {
      chunks.push(source.slice(cursor, index), newRoot);
      cursor = index + rootLength(source, index);
    }
    const result = chunks.join('') + source.slice(cursor);
    if (field === 'markdown' && edits.size) {
      const structure = (text) => {
        const items = [];
        visit(parser.parse(text), (n) => {
          if (['image', 'link', 'definition', 'imageReference', 'linkReference'].includes(n.type))
            items.push([
              n.type,
              n.identifier,
              n.alt,
              n.title,
              n.label,
              n.type === 'link' ? n.url : undefined,
            ]);
        });
        return JSON.stringify(items);
      };
      if (structure(source) !== structure(result)) throw new Error('迁移会改变原稿引用结构，停止写入');
    }
    return result;
  }
  return (field, value) => {
    if (field === 'sections') {
      if (!Array.isArray(value)) return value;
      return value.map((section) =>
        !Array.isArray(section?.blocks)
          ? section
          : {
              ...section,
              blocks: section.blocks.map((block) =>
                typeof block?.src === 'string' ? { ...block, src: rewriteFigure(block.src) } : block,
              ),
            },
      );
    }
    return rewriteText(value, field);
  };
}

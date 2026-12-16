import { parse, preprocess, postprocess } from 'micromark';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkFrontmatter from 'remark-frontmatter';
import { visit } from 'unist-util-visit';
import { SAXParser } from 'parse5-sax-parser';
import parseSrcset from 'parse-srcset';

const parser = unified().use(remarkParse).use(remarkFrontmatter).use(remarkGfm);

// Only change the URL prefix. Do not reserialize surrounding Markdown, HTML or example text.
export function mediaRewriter(oldRoot, newRoot, paths) {
  function mapped(url) {
    if (!url?.startsWith(oldRoot)) return url;
    const tail = url.slice(oldRoot.length);
    try {
      const path = decodeURIComponent(tail.split(/[?#]/, 1)[0]);
      return paths.has(path) ? newRoot + tail : url;
    } catch {
      return url;
    }
  }
  function rewriteText(source, field) {
    if (!source.includes(oldRoot)) return source;
    const edits = new Set();
    function mark(node) {
      if (mapped(node.url) === node.url) return;
      const start = node.position.start.offset;
      const text = source.slice(start, node.position.end.offset);
      // Use destination tokens only, never search labels, alt text or titles for a matching URL.
      const events = postprocess(
        parse()
          .document()
          .write(preprocess()(text, undefined, true)),
      );
      const type = node.type === 'image' ? 'resourceDestinationString' : 'definitionDestinationString';
      const destination = events.find(([event, token]) => event === 'enter' && token.type === type)?.[1];
      if (!destination || !text.startsWith(oldRoot, destination.start.offset))
        throw new Error('无法可靠定位图片地址，停止迁移');
      edits.add(start + destination.start.offset);
    }
    let codeDepth = 0;
    function html(text, base) {
      const sax = new SAXParser({ sourceCodeLocationInfo: true });
      sax.on('startTag', (tag) => {
        if (['pre', 'code'].includes(tag.tagName)) codeDepth++;
        if (codeDepth || !['img', 'source'].includes(tag.tagName)) return;
        for (const attr of tag.attrs) {
          if (attr.name !== 'src' && attr.name !== 'srcset') continue;
          const loc = tag.sourceCodeLocation.attrs[attr.name];
          const urls = attr.name === 'src' ? [attr.value] : parseSrcset(attr.value).map((c) => c.url);
          const raw = text.slice(loc.startOffset, loc.endOffset);
          for (const url of urls) {
            if (mapped(url) === url) continue;
            const encoded = url.replaceAll('&', '&amp;');
            const spelling = raw.includes(url) ? url : encoded;
            let cursor = 0;
            for (;;) {
              const index = raw.indexOf(spelling, cursor);
              if (index === -1) break;
              const end = index + spelling.length;
              if (/[\s"',=]/.test(raw[index - 1]) && (end === raw.length || /[\s"',]/.test(raw[end])))
                edits.add(base + loc.startOffset + index);
              cursor = end;
            }
          }
        }
      });
      sax.on('endTag', (tag) => {
        if (['pre', 'code'].includes(tag.tagName)) codeDepth = Math.max(0, codeDepth - 1);
      });
      sax.end(text);
    }
    if (field === 'html') html(source, 0);
    else {
      const tree = parser.parse(source);
      const refs = new Set(),
        links = new Set(),
        defs = new Map();
      visit(tree, (node) => {
        const start = node.position.start.offset,
          end = node.position.end.offset;
        if (node.type === 'html') {
          html(source.slice(start, end), start);
          return;
        }
        if (codeDepth) return;
        if (node.type === 'image') mark(node);
        if (node.type === 'definition' && !defs.has(node.identifier)) defs.set(node.identifier, node);
        if (node.type === 'imageReference') refs.add(node.identifier);
        if (node.type === 'linkReference') links.add(node.identifier);
      });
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
      cursor = index + oldRoot.length;
    }
    const result = chunks.join('') + source.slice(cursor);
    if (field === 'markdown' && edits.size) {
      const structure = (text) => {
        const items = [];
        visit(parser.parse(text), (n) => {
          if (['image', 'link', 'definition', 'imageReference', 'linkReference'].includes(n.type))
            items.push([n.type, n.identifier, n.alt, n.title, n.label]);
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
                typeof block?.src === 'string' ? { ...block, src: mapped(block.src) } : block,
              ),
            },
      );
    }
    return rewriteText(value, field);
  };
}

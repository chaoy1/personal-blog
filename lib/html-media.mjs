import { SAXParser } from 'parse5-sax-parser';

// Match GFM's document-wide definitions and its footer traversal. The first
// definition wins, and a visible footnote can reference another footnote.
// Iterating the growing set processes each referenced note exactly once.
export function documentReferences(tree) {
  const definitions = new Map();
  const links = new Set();
  const notes = new Map();
  const referenced = new Set();
  function index(node) {
    // Rewriting a shared image definition would also change ordinary links
    // in the downloadable source, including links in unreferenced notes.
    if (node.type === 'linkReference') links.add(node.identifier);
    if (node.type === 'definition' && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
    if (node.type === 'footnoteDefinition') {
      const key = node.identifier.toUpperCase();
      if (!notes.has(key)) notes.set(key, node);
    }
    for (const child of node.children ?? []) index(child);
  }
  index(tree);
  return {
    definitions,
    links,
    referenced,
    useFootnote(node) {
      const definition = notes.get(node.identifier.toUpperCase());
      if (definition) referenced.add(definition);
    },
  };
}

// Markdown can split an opening tag, literal contents and closing tag into
// separate HTML nodes. A tag-shaped example in raw text cannot start a new
// element, including another instance of the same text element.
const textElements = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'iframe',
  'xmp',
  'noembed',
  'noframes',
  'plaintext',
]);

// Tags opened in inline Markdown or a nested container must not suppress
// images in a later, independent block.
export function scopesHtml(node) {
  return ['paragraph', 'heading', 'tableCell', 'blockquote', 'listItem'].includes(node.type);
}

export const removedMedia = new Set(['audio', 'video', 'object', 'template']);

// GFM pads short rows and ignores cells past the header. Keep the original
// nodes for download, but only inspect cells that can be rendered.
export function renderedChildren(node) {
  if (node.type !== 'table') return node.children ?? [];
  return node.children.map((row) => ({ ...row, children: row.children.slice(0, node.align.length) }));
}
const strippedText = new Set(['iframe', 'style', 'script']);
const voidElements = new Set(
  'area base br col embed hr img input link meta param source track wbr'.split(' '),
);

// A scope can close inherited elements but its own openings end with the
// block. Keep the identity of each opening, even when two have the same tag.
export function finishScope(context, scope) {
  if (context.rawText !== scope.rawText) context.rawText = null;
  while (scope.picture && scope.picture.scope === scope) scope.picture = scope.picture.parent;
  context.picture = scope.picture;
  while (scope.media && scope.media.scope === scope) scope.media = scope.media.parent;
  context.media = scope.media;
}

export function visibleFragment(text, context) {
  const tag = context.rawText?.tag;
  if (context.media || strippedText.has(tag)) return '';
  if (!tag) return text;
  // Textarea and title decode entities. All other raw text is literal.
  if (tag !== 'textarea' && tag !== 'title') text = text.replaceAll('&', '&amp;');
  return text.replaceAll('<', '&lt;');
}

export function visitMediaTags(text, context, container, open, close) {
  // Restore the tokenizer's text mode too. Otherwise a literal <script>
  // in an iframe can consume the real closing tag and everything after it.
  const prefix = context.rawText ? '<' + context.rawText.tag + '>' : '';
  const parser = new SAXParser({ sourceCodeLocationInfo: true });
  // Project only visible spans for rendering. Leaving the original tags
  // around synthetic Markdown paragraphs changes how the HTML parser nests
  // those paragraphs and can hide the rest of the document.
  let cursor = 0;
  const spans = [];
  function boundary(tag) {
    if (!context.render) return;
    const { startOffset, endOffset } = tag.sourceCodeLocation;
    const before = visibleFragment(text.slice(cursor, startOffset - prefix.length), context);
    if (before) spans.push(before, '<!---->');
    cursor = endOffset - prefix.length;
  }
  parser.on('startTag', (tag) => {
    if (tag.sourceCodeLocation.startOffset < prefix.length) return;
    if (textElements.has(tag.tagName)) {
      boundary(tag);
      context.rawText = { tag: tag.tagName };
      return;
    }
    if (removedMedia.has(tag.tagName)) {
      boundary(tag);
      context.media = { tag: tag.tagName, parent: context.media, scope: context };
      return;
    }
    if (context.media) return;
    // Only direct children survive sanitization. Markdown emphasis, quotes
    // and other generated elements are parents just like literal HTML tags.
    if (
      tag.tagName === 'source' &&
      (context.picture?.tag !== 'picture' || context.picture.container !== container)
    ) {
      boundary(tag);
      return;
    }
    if (tag.tagName === 'picture' || (context.picture && !voidElements.has(tag.tagName))) {
      context.picture = { tag: tag.tagName, parent: context.picture, scope: context, container };
    }
    if (prefix) {
      for (const location of Object.values(tag.sourceCodeLocation.attrs ?? {})) {
        location.startOffset -= prefix.length;
        location.endOffset -= prefix.length;
      }
    }
    open(tag);
  });
  parser.on('endTag', (tag) => {
    if (tag.tagName === context.rawText?.tag) {
      boundary(tag);
      context.rawText = null;
    } else if (removedMedia.has(tag.tagName)) {
      boundary(tag);
      if (tag.tagName === context.media?.tag) context.media = context.media.parent;
    } else if (!context.media) {
      if (tag.tagName === 'picture') {
        while (context.picture && context.picture.tag !== 'picture') context.picture = context.picture.parent;
      }
      if (tag.tagName === context.picture?.tag) context.picture = context.picture.parent;
      close?.(tag);
    }
  });
  parser.end(prefix + text);
  if (context.render) {
    spans.push(visibleFragment(text.slice(cursor), context));
    return spans.join('');
  }
}

export function closesHtmlText(node, tag) {
  if (node.type === 'html') return new RegExp('</' + tag + '(?=[\\s/>])', 'i').test(node.value);
  return node.children?.some((child) => closesHtmlText(child, tag)) ?? false;
}

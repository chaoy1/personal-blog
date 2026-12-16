import { SAXParser } from 'parse5-sax-parser';
import { truncateText } from './validation.mjs';
import { sectionId } from './content-types';

// Keep old indexed TOC links valid, resolving Markdown fragments after all headings are known.
export function prepareHeadings(html: string) {
  const items: { id: string; label: string }[] = [];
  if (!/<h[1-6]\b/.test(html)) return { html, items };
  const parser = new SAXParser({ sourceCodeLocationInfo: true });
  const headings: { start: number; end: number; tag: string; original: string; label: string }[] = [];
  const links: { start: number; end: number; target: string }[] = [];
  const used = new Set<string>(),
    aliases = new Map<string, string>();
  let current: (typeof headings)[number] | undefined;
  parser.on('startTag', (tag) => {
    const loc = tag.sourceCodeLocation!;
    const id = tag.attrs.find((a) => a.name === 'id')?.value ?? '';
    if (tag.tagName === 'a') {
      const href = tag.attrs.find((a) => a.name === 'href')?.value;
      if (href?.startsWith('#') && href.length > 1) {
        try {
          const { startOffset, endOffset } = (
            loc as typeof loc & { attrs: Record<string, { startOffset: number; endOffset: number }> }
          ).attrs.href;
          links.push({ start: startOffset, end: endOffset, target: decodeURIComponent(href.slice(1)) });
        } catch {
          /* Leave malformed fragments alone. */
        }
      }
    }
    if (/^h[1-6]$/.test(tag.tagName)) {
      current = { start: loc.startOffset, end: loc.endOffset, tag: tag.tagName, original: id, label: '' };
    } else if (id) used.add(id);
  });
  parser.on('text', (token) => {
    if (current) current.label += token.text;
  });
  parser.on('endTag', (tag) => {
    if (current?.tag === tag.tagName) {
      headings.push(current);
      current = undefined;
    }
  });
  parser.end(html);
  const edits: { start: number; end: number; text: string }[] = [];
  for (const h of headings) {
    const label = h.label.trim();
    const base =
      h.original ||
      (h.tag === 'h2' ? sectionId(truncateText(label, 100), items.length) : 'heading-' + (used.size + 1));
    let id = base,
      n = 2;
    while (used.has(id)) id = base + '-' + n++;
    used.add(id);
    if (label && h.tag === 'h2') items.push({ id, label });
    if (id !== h.original) {
      const escaped = id.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
      edits.push({ ...h, text: '<' + h.tag + ' id="' + escaped + '">' });
    }
    const slug = label
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '')
      .replace(/\s+/g, '-');
    if (!slug) continue;
    let alias = slug,
      index = 1;
    while (aliases.has(alias)) alias = slug + '-' + index++;
    aliases.set(alias, id);
  }
  for (const link of links) {
    if (used.has(link.target)) continue;
    const id = aliases.get(link.target);
    if (id) edits.push({ ...link, text: 'href="#' + encodeURIComponent(id) + '"' });
  }
  const parts: string[] = [];
  let cursor = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    parts.push(html.slice(cursor, edit.start), edit.text);
    cursor = edit.end;
  }
  return { items, html: parts.length ? parts.join('') + html.slice(cursor) : html };
}

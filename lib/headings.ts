import { SAXParser } from 'parse5-sax-parser';
import { hasVisibleText, truncateText } from './validation.mjs';
import { legacySectionIds, promotedTitle } from './fragments.mjs';
import { sectionId } from './content-types';

// Keep old indexed TOC links valid, resolving Markdown fragments after all headings are known.
function fragment(label: string) {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '')
    .replace(/\s+/g, '-');
}
function addAlias(map: Map<string, string>, slug: string, id: string) {
  if (!slug) return;
  let alias = slug,
    index = 1;
  while (map.has(alias)) alias = slug + '-' + index++;
  map.set(alias, id);
}

export async function prepareHeadings(
  html: string,
  title: string,
  legacy: () => Promise<{ index: number; h1Count: number } | null>,
) {
  const promoted = html.startsWith(promotedTitle);
  if (promoted) html = html.slice(promotedTitle.length);
  const structured = html.startsWith(legacySectionIds);
  if (structured) html = html.slice(legacySectionIds.length);
  const items: { id: string; label: string }[] = [];
  if (!/<h[1-6]\b/.test(html) && !html.includes('href="#')) return { html, items };
  const parser = new SAXParser({ sourceCodeLocationInfo: true });
  const headings: {
    start: number;
    end: number;
    tag: string;
    idLoc?: { startOffset: number; endOffset: number };
    original: string;
    hasImage: boolean;
    indexedText: string;
    label: string;
  }[] = [];
  const links: { start: number; end: number; target: string }[] = [];
  const generated = new Set<string>();
  const used = new Set<string>(),
    aliases = new Map<string, string>();
  const main = fragment(title);

  let current: (typeof headings)[number] | undefined;
  let footnoteLink = false;
  parser.on('startTag', (tag) => {
    if (current && tag.tagName === 'img') current.hasImage = true;
    const loc = tag.sourceCodeLocation!;
    const id = tag.attrs.find((a) => a.name === 'id')?.value ?? '';
    if (tag.tagName === 'a') {
      footnoteLink = tag.attrs.some(
        ({ name }) => name === 'data-footnote-ref' || name === 'data-footnote-backref',
      );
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
      const idLoc = (
        loc as typeof loc & { attrs?: Record<string, { startOffset: number; endOffset: number }> }
      ).attrs?.id;
      current = {
        idLoc,
        start: loc.startOffset,
        end: loc.endOffset,
        tag: tag.tagName,
        original: id,
        hasImage: false,
        indexedText: '',
        label: '',
      };
    } else if (id) used.add(id);
  });
  parser.on('text', (token) => {
    if (!current) return;
    current.indexedText += token.text;
    if (!footnoteLink) current.label += token.text;
  });
  parser.on('endTag', (tag) => {
    if (tag.tagName === 'a') footnoteLink = false;
    if (current?.tag === tag.tagName) {
      headings.push(current);
      current = undefined;
    }
  });
  parser.end(html);
  let titleIndex = promoted ? 0 : null;
  // Duplicate headings can claim a numeric suffix, and old bookmarks may
  // include a footnote number. Either can collide with a removed title.
  const unsuffixed = main.replace(/-[1-9]\d*$/, '');
  const overlapsTitle = (label: string) => {
    const slug = fragment(label);
    return slug === main || slug === unsuffixed;
  };
  if (
    main &&
    !promoted &&
    links.length &&
    headings.some(
      (h) => overlapsTitle(h.label) || (h.label !== h.indexedText && overlapsTitle(h.indexedText)),
    )
  ) {
    const candidate = await legacy();
    // Current imports leave a non-leading H1 in place.
    if (candidate && candidate.h1Count > headings.filter((h) => h.tag === 'h1').length)
      titleIndex = candidate.index;
  }
  const edits: { start: number; end: number; text: string }[] = [];
  // Legacy Markdown links counted footnote numbers when disambiguating duplicates.
  const oldAliases = headings.some((h) => h.label !== h.indexedText) ? new Map<string, string>() : null;
  // Existing bookmarks include footnote numbers, even for footnote-only headings.
  let section = 0;
  for (const [index, h] of headings.entries()) {
    if (index === titleIndex) addAlias(aliases, main, 'page-title');
    const label = h.label.trim();
    const indexed = h.indexedText.trim();
    const base =
      h.original ||
      (h.tag === 'h2'
        ? sectionId(structured ? indexed : truncateText(indexed, 100), section)
        : 'heading-' + (used.size + 1));
    if ((structured || indexed) && h.tag === 'h2') section++;
    let id = base,
      n = 2;
    // Reserve the page heading without shifting legacy heading-N links.
    while (id === 'page-title' || used.has(id)) id = base + '-' + n++;
    used.add(id);
    if (!h.original) generated.add(id);
    if (h.tag === 'h2' && hasVisibleText(label)) items.push({ id, label });
    if (id !== h.original) {
      const escaped = id.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
      const insert = h.start + 1 + h.tag.length;
      edits.push({
        start: h.idLoc?.startOffset ?? insert,
        end: h.idLoc?.endOffset ?? insert,
        text: (h.idLoc ? '' : ' ') + 'id="' + escaped + '"',
      });
    }
    if (oldAliases) addAlias(oldAliases, fragment(indexed), id);
    const slug = fragment(label);
    if (!slug) continue;
    // A leading title with a cover image stays in the body to display the cover.
    if (
      titleIndex === null &&
      h.hasImage &&
      h === headings[0] &&
      h.start === 0 &&
      h.tag === 'h1' &&
      label === title.trim()
    ) {
      aliases.set(main, 'page-title');
      continue;
    }
    addAlias(aliases, slug, id);
  }
  if (titleIndex === headings.length) addAlias(aliases, main, 'page-title');
  // Inferred titles are fallback targets only. They must not shift body anchors.
  if (main && !aliases.has(main) && !oldAliases?.has(main)) aliases.set(main, 'page-title');
  for (const link of links) {
    // A generated heading-N ID can also be the author's Markdown alias
    // for another heading. Keep DOM IDs stable for incoming bookmarks.
    if (used.has(link.target) && !generated.has(link.target)) continue;
    const id = aliases.get(link.target) ?? (used.has(link.target) ? undefined : oldAliases?.get(link.target));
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

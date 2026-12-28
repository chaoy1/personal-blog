import { SAXParser } from 'parse5-sax-parser';

export const promotedTitle = '<!--zhishi-promoted-title-->';
export const legacySectionIds = '<!--zhishi-section-ids-->';

function decodeFragment(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    // GFM labels may contain literal percent sequences such as %FF.
    return null;
  }
}

// Retain sanitizer prefixes on IDs. Repair only local links with a real target,
// including older stored HTML where footnote IDs were prefixed twice.
export function repairFragments(html) {
  if (!html.includes('href="#') || !html.includes('user-content-')) return html;
  const ids = new Set(),
    reserved = new Set(),
    links = [],
    backlinks = new Map(),
    references = new Map(),
    anchors = [];
  let currentRef,
    currentNote,
    footnotes = 0,
    listDepth = 0;
  const parser = new SAXParser({ sourceCodeLocationInfo: true });
  parser.on('startTag', (tag) => {
    const attrs = Object.fromEntries(tag.attrs.map(({ name, value }) => [name, value]));
    const generatedSection =
      Object.hasOwn(attrs, 'data-footnotes') && attrs.class?.split(/\s+/).includes('footnotes');
    if (tag.tagName === 'section' && (footnotes || generatedSection)) {
      footnotes++;
    }
    if (footnotes && (tag.tagName === 'ol' || tag.tagName === 'ul')) listDepth++;
    const isNote =
      footnotes &&
      listDepth === 1 &&
      tag.tagName === 'li' &&
      attrs.id?.startsWith('user-content-user-content-fn-');
    // Raw HTML can use the same data attributes and visible numbers. GFM
    // references also identify the footnote heading and have both ID prefixes.
    const isRef =
      tag.tagName === 'a' &&
      Object.hasOwn(attrs, 'data-footnote-ref') &&
      attrs.id?.startsWith('user-content-user-content-fnref-') &&
      attrs['aria-describedby'] === 'user-content-footnote-label';
    let anchor;
    if (attrs.id && (isNote || isRef)) {
      anchor = { id: attrs.id, loc: tag.sourceCodeLocation.attrs.id };
      anchors.push(anchor);
      if (isNote) currentNote = anchor;
    }
    for (const { name, value } of tag.attrs) {
      if (name === 'id') {
        ids.add(value);
        if (!anchor) reserved.add(value);
      }
      if (tag.tagName === 'a' && name === 'href' && value.startsWith('#') && value.length > 1) {
        const { startOffset, endOffset } = tag.sourceCodeLocation.attrs.href;
        const raw = value.slice(1);
        const link = { target: decodeFragment(raw), raw, startOffset, endOffset };
        if (isRef && anchor) currentRef = { anchor, link };
        if (currentNote && Object.hasOwn(attrs, 'data-footnote-backref')) {
          const back = /^Back to reference (\d+)(?:-(\d+))?$/.exec(attrs['aria-label']);
          if (back) {
            const group = backlinks.get(back[1]) ?? [];
            group.push({ link, note: currentNote, index: Number(back[2] ?? 1) - 1 });
            backlinks.set(back[1], group);
          }
        }
        links.push(link);
      }
    }
  });
  parser.on('text', ({ text }) => {
    if (!currentRef || !/^\d+$/.test(text)) return;
    const refs = references.get(text) ?? [];
    refs.push(currentRef);
    references.set(text, refs);
    currentRef = undefined;
  });
  parser.on('endTag', (tag) => {
    if (tag.tagName === 'a') currentRef = undefined;
    if (footnotes && tag.tagName === 'li' && listDepth === 1) currentNote = undefined;
    if (footnotes && (tag.tagName === 'ol' || tag.tagName === 'ul')) listDepth--;
    if (footnotes && tag.tagName === 'section' && --footnotes === 0) {
      // Pasted GFM starts numbering at one, just like the generated footer.
      // Pair each section with its own preceding references. Earlier unmatched
      // references can still belong to the footer at the end of the document.
      for (const [number, group] of backlinks) {
        const refs = references.get(number);
        if (!refs) continue;
        const local = refs.splice(-group.length);
        for (const { link, note, index } of group) {
          const ref = local[index];
          if (!ref) continue;
          link.anchor = ref.anchor;
          ref.link.anchor = note;
        }
      }
      backlinks.clear();
    }
  });
  parser.end(html);
  // Different labels can normalize to the same ID. A repeated reference
  // suffix can also collide with a label ending in e.g. "-2". Keep the first
  // bookmark and use GFM's note and reference numbers for the rest.
  const edits = [],
    next = new Map();
  for (const anchor of anchors) {
    const { id, loc } = anchor;
    let n = next.get(id) ?? (reserved.has(id) ? 2 : undefined);
    if (n) {
      while (ids.has(id + '-' + n)) n++;
      anchor.unique = id + '-' + n++;
      ids.add(anchor.unique);
      const escaped = anchor.unique
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;')
        .replaceAll('<', '&lt;');
      edits.push({ ...loc, text: 'id="' + escaped + '"' });
    }
    next.set(id, n ?? 2);
  }
  for (const { target, raw, startOffset, endOffset, anchor } of links) {
    // GFM retains percent escapes literally in footnote IDs. Encode the
    // actual DOM id once, including any percent signs it contains.
    const candidates = [raw, 'user-content-' + raw];
    if (target !== null) candidates.push('user-content-' + target);
    // Earlier exports sometimes decoded the label into a different valid ID.
    // Only use that alias when the note number identifies its original anchor.
    const footnote =
      anchor &&
      (anchor.id === target ||
        candidates.includes(anchor.id) ||
        (target !== null && decodeFragment(anchor.id) === target))
        ? (anchor.unique ?? anchor.id)
        : null;
    const id = footnote ?? (ids.has(target) ? target : candidates.find((candidate) => ids.has(candidate)));
    if (!id || id === target) continue;
    edits.push({ startOffset, endOffset, text: 'href="#' + encodeURIComponent(id) + '"' });
  }
  const output = [];
  let cursor = 0;
  for (const { startOffset, endOffset, text } of edits.sort((a, b) => a.startOffset - b.startOffset)) {
    output.push(html.slice(cursor, startOffset), text);
    cursor = endOffset;
  }
  return cursor ? output.join('') + html.slice(cursor) : html;
}

import { SAXParser } from 'parse5-sax-parser';

// Retain sanitizer prefixes on IDs. Repair only local links with a real target,
// including older stored HTML where footnote IDs were prefixed twice.
export function repairFragments(html) {
  if (!html.includes('href="#') || !html.includes('user-content-')) return html;
  const ids = new Set(),
    links = [];
  const parser = new SAXParser({ sourceCodeLocationInfo: true });
  parser.on('startTag', (tag) => {
    for (const { name, value } of tag.attrs) {
      if (name === 'id') ids.add(value);
      if (tag.tagName === 'a' && name === 'href' && value.startsWith('#') && value.length > 1) {
        const { startOffset, endOffset } = tag.sourceCodeLocation.attrs.href;
        let target;
        try {
          target = decodeURIComponent(value.slice(1));
        } catch {
          continue;
        }
        links.push({ target, startOffset, endOffset });
      }
    }
  });
  parser.end(html);
  const output = [];
  let cursor = 0;
  for (const { target, startOffset, endOffset } of links) {
    if (ids.has(target) || !ids.has('user-content-' + target)) continue;
    output.push(html.slice(cursor, startOffset), 'href="#user-content-' + encodeURIComponent(target) + '"');
    cursor = endOffset;
  }
  return cursor ? output.join('') + html.slice(cursor) : html;
}

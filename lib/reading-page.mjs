import { createHash } from 'node:crypto';
// Only split a single unescaped paragraph. Never cut an element or entity.
const chunk = 131072;
function paragraph(html) {
  if (
    !html ||
    html.length <= 1048576 + 7 ||
    !html.startsWith('<p>') ||
    !html.endsWith('</p>') ||
    /[<&]/.test(html.slice(3, -4))
  )
    return null;
  return html.slice(3, -4);
}
// Keep a surrogate pair together on the following page.
function edge(text, n) {
  const i = Math.min(n * chunk, text.length);
  return i < text.length && text.charCodeAt(i) >= 0xdc00 && text.charCodeAt(i) <= 0xdfff ? i - 1 : i;
}
export function readingIndex(html) {
  const text = paragraph(html);
  if (!text) return null;
  // PostgreSQL substr counts Unicode code points, JS counts UTF-16 units.
  const ends = [];
  let start = 0,
    pairs = 0;
  for (let n = 1; start < text.length; n++) {
    const end = edge(text, n);
    pairs += text.slice(start, end).match(/[\udc00-\udfff]/g)?.length ?? 0;
    ends.push(end - pairs);
    start = end;
  }
  return { ends, length: html.length, digest: createHash('sha256').update(html).digest('hex') };
}
export function requestedPage(raw) {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, 2147483647) : 1;
}
export function readingPage(html, raw) {
  const text = paragraph(html);
  if (!text) return { html, page: 1, pages: 1 };
  const pages = Math.ceil(text.length / chunk);
  const page = Math.min(requestedPage(raw), pages);
  return { html: '<p>' + text.slice(edge(text, page - 1), edge(text, page)) + '</p>', page, pages };
}

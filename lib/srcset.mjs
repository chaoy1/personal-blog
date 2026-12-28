// Keep offsets in the decoded HTML attribute. Import and migration can then
// change only URLs, without rounding densities or losing width/height hints.
export function parseSrcset(value, { skipInvalid = false } = {}) {
  const candidates = [];
  const space = /[ \t\r\n\f]/;
  let pos = 0;
  while (pos < value.length) {
    if (value[pos] === ',' || space.test(value[pos])) {
      pos++;
      continue;
    }
    const start = pos;
    // A comma inside a URL (e.g. a crop parameter) is not a separator.
    while (pos < value.length && !space.test(value[pos])) pos++;
    let end = pos;
    while (value[end - 1] === ',') end--;
    const candidate = { start, end, url: value.slice(start, end), descriptorEnd: end };
    candidates.push(candidate);
    if (end < pos) continue;

    const seen = new Set();
    let invalid = false;
    while (pos < value.length && value[pos] !== ',') {
      if (space.test(value[pos])) {
        pos++;
        continue;
      }
      const from = pos;
      // Parentheses keep commas and spaces inside one descriptor. When
      // restoring an invalid candidate, never turn its suffix into a URL.
      let inParens = false;
      while (pos < value.length) {
        const ch = value[pos];
        if (!inParens && (ch === ',' || space.test(ch))) break;
        if (ch === '(') inParens = true;
        if (ch === ')') inParens = false;
        pos++;
      }
      const token = value.slice(from, pos);
      const kind = token.at(-1);
      const number = Number(token.slice(0, -1));
      const valid =
        kind === 'x'
          ? !seen.size && /^-?(?:\d+|\d*\.\d+)(?:[Ee][+-]?\d+)?x$/.test(token) && number >= 0
          : !seen.has('x') && !seen.has(kind) && /^\d+[wh]$/.test(token) && number > 0;
      if (!valid || !Number.isFinite(number)) {
        if (skipInvalid) {
          invalid = true;
          continue;
        }
        throw Error('图片 srcset 描述符无效，请检查宽度、高度或像素密度。');
      }
      candidate.descriptorEnd = pos;
      seen.add(kind);
    }
    // Browsers discard a height-only candidate. Width may come after height.
    if (seen.has('h') && !seen.has('w')) {
      if (!skipInvalid) throw Error('图片 srcset 高度必须搭配宽度。');
      invalid = true;
    }
    if (invalid) candidates.pop();
  }
  return candidates;
}

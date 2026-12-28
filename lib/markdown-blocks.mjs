import { parse, postprocess, preprocess } from 'micromark';
import { frontmatter } from 'micromark-extension-frontmatter';
import { gfm } from 'micromark-extension-gfm';

export function thematicBreak(line) {
  return /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
}
// A standalone fence can also close a list's code block or be literal HTML.
// Check only the prefix before a large candidate, never its potentially huge body.
function opensBlock(source, from, offset, after, type) {
  if (from === offset) return true;
  const prefix = source.slice(from, after);
  if (prefix.length > 131072) {
    let cost = 0;
    for (const _ of prefix.matchAll(/[\n\t|*_\x60~><&\\\[\]#]/g)) {
      if (++cost > 40000) return true; // The full template still checks the match.
    }
  }
  const events = postprocess(
    parse({ extensions: from ? [gfm()] : [gfm(), frontmatter()] })
      .document()
      .write(preprocess()(prefix, undefined, true)),
  );
  const start = offset - from - Number(prefix.startsWith('\uFEFF'));
  return events.some(
    ([kind, token]) => kind === 'enter' && token.type === type && token.start.offset === start,
  );
}
// Candidate ranges in LF-normalized Markdown. The renderer confirms the parsed
// block type before substituting its HTML.
export function* largeBlocks(source, strict = false, excludedFences) {
  // CR and CRLF have already become LF. JS multiline anchors also match
  // U+2028 and U+2029, which Markdown treats as ordinary content.
  // Match just the first character of a possible table header. A Unicode
  // lookahead spanning an entire multi-megabyte paragraph can exhaust V8.
  const start =
    /(?:^|(?<=^\uFEFF)|(?<=\n))(?:(\x60{3,}|~{3,})[ \t]*(?:([a-zA-Z0-9_+.#-]+)[ \t]*)?\n| {0,3}(?:\||(?!-(?: |\n)|\d{1,9}\.(?: |\n))[-.\p{L}\p{N}，。]))/gu;
  let match,
    previousEnd = 0;
  const unmatched = new Map();
  while ((match = start.exec(source))) {
    // Keep the header's indentation in the template so remark can distinguish
    // a top-level table from a continuation of a list item.
    let offset = match.index;
    while (source[offset] === ' ') offset++;
    let end;
    if (match[1]) {
      // A standalone fence can be literal HTML content or the end of a
      // non-compact fence. Keep scanning without searching the same suffix.
      const char = match[1][0];
      if (start.lastIndex === source.length) break;
      if (excludedFences?.has(offset) || match[1].length >= (unmatched.get(char) ?? Infinity)) continue;
      const close = new RegExp(
        '(?<=\\n) {0,3}' + match[1][0] + '{' + match[1].length + ',}[ \\t]*(?=\\n|$)',
        'g',
      );
      close.lastIndex = start.lastIndex;
      const found = close.exec(source);
      if (!found) {
        unmatched.set(char, match[1].length);
        continue;
      }
      end = close.lastIndex;
      if (end - offset <= 32768 || !opensBlock(source, previousEnd, offset, start.lastIndex, 'codeFenced'))
        continue;
      start.lastIndex = previousEnd = end;
      const body = source.slice(offset + match[0].length, found.index);
      yield { match, offset, end, body };
    } else {
      // GFM requires a pipe in the separator, but neither the header nor
      // the body of a one-column table needs any outer pipes.
      const headerEnd = source.indexOf('\n', offset);
      if (headerEnd < 0) break;
      const delimiterEnd = source.indexOf('\n', headerEnd + 1);
      const separator = source.slice(headerEnd + 1, delimiterEnd < 0 ? undefined : delimiterEnd);
      const header = source.slice(offset, headerEnd);
      if (
        !separator.includes('|') ||
        !/^ {0,3}[-|][- |]*$/.test(separator) ||
        (header[0] !== '|' &&
          (/[^-|\p{L}\p{N} .，。]/u.test(header) || !/^ {0,3}(?:\| *-|-+ *\|)/.test(separator))) ||
        thematicBreak(header)
      ) {
        start.lastIndex = headerEnd + 1;
        continue;
      }
      const single = /^\|? *-+ *\|?$/.test(separator.trim());
      end = offset;
      do {
        const newline = source.indexOf('\n', end);
        end = newline === -1 ? source.length : newline;
        if (end - offset > 2_000_000) {
          if (strict) throw new Error('文档结构过于复杂，请拆分大表格');
          return;
        }
        if (source[end + 1] !== '|') {
          // GFM permits rows without outer pipes. Only include plain rows
          // that cannot begin a different block (for example, an ordered list).
          const next = source.indexOf('\n', end + 1);
          const line = source.slice(end + 1, next < 0 ? undefined : next);
          const pipe = line.indexOf('|');
          const first = pipe < 0 ? line : line.slice(0, pipe);
          if (
            (pipe < 0 && !single) ||
            (!/^ {0,3}[-.\p{L}\p{N}，。]/u.test(first) && !(pipe >= 0 && /^ {0,3}$/.test(first))) ||
            /[^-\p{L}\p{N} .，。]/u.test(first) ||
            /^ *(?:-|\d{1,9}\.)(?: |$)/.test(line) ||
            thematicBreak(line)
          )
            break;
        }
        end++;
      } while (end < source.length);
      start.lastIndex = Math.max(end, offset + 1);
      if (end - offset <= 32768) continue;
      // Only skip the table body in later prefix checks if its header and
      // delimiter really start a table, not an example inside a code fence.
      if (opensBlock(source, previousEnd, offset, delimiterEnd < 0 ? source.length : delimiterEnd, 'table'))
        previousEnd = end;
      yield { match, offset, end };
    }
  }
}

import { largeBlocks, thematicBreak } from './markdown-blocks.mjs';
import { parse, postprocess, preprocess } from 'micromark';
import { frontmatter } from 'micromark-extension-frontmatter';
import { gfm } from 'micromark-extension-gfm';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
export const maxMarkdownBytes = 50 * 1024 * 1024;
export function hasVisibleText(text) {
  return /[^\s\u2800\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/u.test(text);
}
export function validDay(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    !value.startsWith('0000') &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value)
  );
}
export function validVersion(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  )
    return false;
  return Number.isFinite(Date.parse(value)) && validDay(value.slice(0, 10));
}
// Slice on code point boundaries without spreading a potentially large input.
export function truncateText(value, limit) {
  let end = 0;
  for (const character of value) {
    if (limit-- <= 0) break;
    end += character.length;
  }
  return value.slice(0, end);
}
// Keep the whole Markdown context: a list item can continue across blank
// lines, and its indentation changes the meaning of code and link titles.
// The importer checks normalized Markdown after removing the download tag.
// Reserve the same trailer allowance here, without shifting source offsets.
export const trailerAllowance = 1024;
const inlineLimit = 131072 + trailerAllowance;
function overInlineBudget(text, includeTabs = false) {
  if (text.length <= inlineLimit) return false;
  if (
    text.length <= 2 * inlineLimit &&
    text.includes('\r\n') &&
    text.replaceAll('\r\n', '\n').length <= inlineLimit
  )
    return false;
  let cost = 0;
  for (const [token] of text.matchAll(/\r\n|[\n\r\t|*_\x60~><&\\\[\]#]/g)) {
    if (token === '\t' && !includeTabs) continue;
    if (++cost > 40000 + trailerAllowance) return true;
  }
  return false;
}
// Replace only large fenced blocks and literal tables. Keep a map from
// positions in this smaller parse back to offsets in the untouched draft.
function compactInlineSource(text, gaps, fences, excluded) {
  const lines = text.replace(/\r\n?/g, (nl) => (nl.length === 2 ? ' \n' : '\n'));
  const parts = [];
  let cursor = 0,
    removed = 0;
  for (const { match, offset, end, body } of largeBlocks(lines, false, excluded)) {
    if (body === undefined && /[^-|\p{L}\p{N} .，。\n]/u.test(lines.slice(offset, end))) continue;
    const marker = body === undefined ? '|x|\n|-|\n|x|' : match[1] + '\nx\n' + match[1];
    if (body !== undefined) fences.set(offset - removed, { offset, size: marker.length });
    parts.push(text.slice(cursor, offset), marker);
    removed += end - offset - marker.length;
    gaps.push({ at: end - removed, removed });
    cursor = end;
  }
  if (!cursor) return text;
  parts.push(text.slice(cursor));
  return parts.join('');
}
function inlineSpans(source) {
  if (!/\x60|\]|<\/?(?:pre|code)\b|(?:^|[\r\n])(?:[ \t>]|~{3,}|\d{1,9}[.)][ \t])/i.test(source)) return null;
  const gaps = [];
  const compact = overInlineBudget(source);
  const excluded = new Set();
  const bom = Number(source.startsWith('\uFEFF'));
  let events;
  for (;;) {
    const fences = new Map();
    gaps.length = 0;
    let text = compact ? compactInlineSource(source, gaps, fences, excluded) : source;
    if (compact && overInlineBudget(text)) return null;
    // Tabs do not count towards the importer's structural limit. Bound their
    // expansion in this analysis copy while preserving indentation and offsets.
    if (text.includes('\t') && overInlineBudget(text, true)) {
      text = text.replace(/[^\r\n]+/g, (line) => {
        const prefix = /^[ \t]*(?:(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))[ \t]*)*/.exec(line)[0];
        return (
          prefix.replace(/\t{5,}/g, (run) => '\t'.repeat(4) + ' '.repeat(run.length - 4)) +
          line.slice(prefix.length).replaceAll('\t', ' ')
        );
      });
    }
    events = postprocess(
      parse({ extensions: [gfm(), frontmatter()] })
        .document()
        .write(preprocess()(text, undefined, true)),
    );
    if (!fences.size) break;
    // A literal or closing fence must not hide inline examples later in the file.
    for (const [kind, token] of events) {
      if (kind !== 'enter' || token.type !== 'codeFenced') continue;
      const start = token.start.offset + bom;
      if (fences.get(start)?.size === token.end.offset - token.start.offset) fences.delete(start);
    }
    if (!fences.size) break;
    for (const { offset } of fences.values()) excluded.add(offset);
  }
  let gap = 0,
    removed = 0;
  function originalOffset(offset) {
    offset += bom;
    while (gap < gaps.length && gaps[gap].at <= offset) removed = gaps[gap++].removed;
    return offset + removed;
  }
  const spans = [],
    html = [],
    listStarts = new Set(),
    fenceStarts = new Set();
  for (const [kind, token] of events) {
    if (kind !== 'enter') continue;
    if (token.type === 'listItemPrefix') listStarts.add(originalOffset(token.start.offset));
    if (token.type === 'codeFenced') fenceStarts.add(originalOffset(token.start.offset));
    if (token.type === 'htmlFlow' || token.type === 'htmlText')
      html.push({ start: originalOffset(token.start.offset), end: originalOffset(token.end.offset) });
    if (
      [
        'codeText',
        'codeIndented',
        'codeFenced',
        'characterEscape',
        'resource',
        'definitionTitle',
        'definitionDestination',
      ].includes(token.type)
    )
      spans.push({ start: originalOffset(token.start.offset), end: originalOffset(token.end.offset) });
  }
  return { spans, html, listStarts, fenceStarts };
}
// Scan only files containing our reserved comment. Keep code examples intact
// without building an entire Markdown tree in the browser for large drafts.
function versionOffset(text, context) {
  if (!text.includes('<') && !/export-v3:/i.test(text)) return -1;
  // Ignore wrapping only for detection. Strict parsing below must still reject
  // a split identifier, timestamp or nonce rather than forgetting provenance.
  let envelope;
  const v2Offsets = [];
  // A blockquote can prefix every continuation line with one or more '>'.
  // Detect the envelope across those prefixes, but reject it in the strict
  // parser below rather than dropping provenance or editing quoted content.
  // Stray angle brackets can be typos in either identifier. Only a full
  // comment delimiter terminates the candidate before strict validation.
  for (const comment of text.matchAll(/<[\s>]*![\s>]*-[\s>]*-(?:(?!<!--|-->)[\s\S]){0,1020}/g)) {
    const compact = comment[0]
      .replace(/[\r\n][ \t>]+/g, '')
      .replace(/\s/g, '')
      .toLowerCase();
    // A slug can itself be "export-v3". Only inspect the fields after the target.
    const fields = compact.replace(/^<!--zhishi-version:?(?:articles\/[a-z0-9-]+|about)/, '');
    if (compact.startsWith('<!--zhishi-version:') && fields.endsWith('export-v2'))
      v2Offsets.push(comment.index);
    const numbered = /export-v3:[a-f0-9]{8}-[a-f0-9]{4}-/.test(fields);
    // A legacy example ends at the timestamp. A trailing field, even
    // one surviving character, can be the beginning of a damaged export.
    const suffix = /^<!--\s*zhishi-version\s*:\s*(?:about|articles\/[a-z0-9-]+)\s+[0-9T:.+Z-]+\s+([\s\S]+)$/i
      .exec(comment[0])?.[1]
      .trim();
    if (
      !numbered &&
      !(suffix && !fields.endsWith('export-v2')) &&
      !(
        compact.startsWith('<!--zhishi-version') &&
        // Only an intact v2 suffix can be a legacy example. Even a cut-off
        // export marker must reach strict validation inside a closed fence.
        /export-(?!v2$)|:[a-f0-9]{8}-[a-f0-9]{4}-/.test(fields)
      )
    )
      continue;
    if (envelope) throw new Error('原稿包含重复的版本标记，请核对文件。');
    envelope = comment;
  }
  // A damaged opening delimiter must not turn a numbered draft into
  // an unversioned upload, even when it is inside a code example.
  for (const nonce of text.matchAll(/export-v3:[a-f0-9]{8}-[a-f0-9]{4}-/gi)) {
    if (envelope && nonce.index >= envelope.index && nonce.index < envelope.index + envelope[0].length)
      continue;
    const preceding = text.slice(Math.max(0, nonce.index - trailerAllowance), nonce.index);
    const prefix = preceding.slice(preceding.lastIndexOf('-->') + 1);
    // Selecting and deleting the entire opening line can leave only the
    // target, timestamp and download ID in the draft.
    if (
      /zhishi-version\s*:/i.test(prefix) ||
      /\b(?:about|articles\/[a-z0-9-]+)[\s>]+\d{4}-\d\d-\d\dT[0-9:.+Z-]+[\s>]+$/i.test(prefix)
    )
      throw new Error('原稿版本标记不完整，请重新下载核对。');
  }
  if (!envelope && !v2Offsets.length && !/<!--\s*zhishi-version\s*:/i.test(text)) return -1;
  const syntax = inlineSpans(text);
  const spans = syntax?.spans;
  let span = 0,
    htmlIndex = 0;
  let first = -1,
    openAt = -1,
    skipUntil = 0,
    fence = '',
    emptyItem = false,
    inline = 0,
    raw = '',
    rawDepth = 0,
    yaml = false;
  const containers = [];
  // Scan Markdown line endings without changing the offsets in the original file.
  const breaks = /\r\n?|\n/g;
  for (let start = 0; start < text.length;) {
    const next = breaks.exec(text);
    const line = text.slice(start, next?.index ?? text.length);
    const base = start;
    start = next ? breaks.lastIndex : text.length;
    if (base + line.length <= skipUntil) continue;
    if (!base && /^---\s*$/.test(line) && /[\r\n](?:---|\.\.\.)[ \t]*(?:[\r\n]|$)/.test(text)) {
      yaml = true;
      continue;
    }
    if (yaml) {
      if (/^(---|\.\.\.)\s*$/.test(line)) yaml = false;
      continue;
    }
    // Each containing list consumes its marker width on following lines.
    // Quotes instead require an explicit >, even inside a list. Keep offsets
    // in the original text while counting tab stops in display columns.
    let column = 0,
      index = 0,
      margin = 0;
    function skipSpaces() {
      while (line[index] === ' ' || line[index] === '\t')
        column += line[index++] === '\t' ? 4 - (column % 4) : 1;
    }
    function quote() {
      index++;
      column++;
      margin = column + Number(line[index] === ' ' || line[index] === '\t');
      skipSpaces();
    }
    skipSpaces();
    let depth = 0;
    for (const width of containers) {
      if (width === 0) {
        if (line[index] !== '>' || column > margin + 3) break;
        quote();
      } else {
        if (index < line.length && column < margin + width) break;
        margin += width;
      }
      depth++;
    }
    // An empty item accepts content on the very next line, but a second
    // blank line ends that item before a subsequent indented code fence.
    if (emptyItem && index === line.length && depth === containers.length) depth--;
    emptyItem = false;
    const exited = depth < containers.length;
    if (exited) {
      containers.length = depth;
      fence = '';
      raw = '';
      rawDepth = 0;
      // An unprefixed line can still continue the preceding inline code span.
      // Blank lines and new fences below terminate paragraph context.
    }
    if (index === line.length) {
      inline = 0;
      continue;
    }
    if (fence) {
      if (
        column <= margin + 3 &&
        line.startsWith(fence, index) &&
        /^(~{3,}|\x60{3,})[ \t]*$/.test(line.slice(index))
      )
        fence = '';
      continue;
    }
    while (!raw && column <= margin + 3) {
      if (line[index] === '>') {
        inline = 0;
        containers.push(0);
        quote();
        continue;
      }
      const rest = line.slice(index);
      const marker = /^(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)/.exec(rest);
      if (!marker || thematicBreak(rest)) break;
      if (syntax && !syntax.listStarts.has(base + index)) break;
      if (inline && !exited && /^\d/.test(marker[0]) && !/^1[.)]$/.test(marker[0])) break;
      inline = 0;
      index += marker[0].length;
      column += marker[0].length;
      const afterMarker = column;
      skipSpaces();
      emptyItem = index === line.length;
      const nextMargin = emptyItem || column - afterMarker > 4 ? afterMarker + 1 : column;
      containers.push(nextMargin - margin);
      margin = nextMargin;
    }
    // Four spaces can continue a paragraph. When available, use the parsed
    // code spans below to distinguish its comments from literal examples.
    const indented = column > margin + 3;
    if (indented && !raw && !spans) continue;
    const heading = /^#{1,6}(?:[ \t]|$)/.test(line.slice(index));
    if (heading || /^(?:=+|-+)[ \t]*$/.test(line.slice(index)) || thematicBreak(line.slice(index)))
      inline = 0;
    const open = !indented && /^(~{3,}|\x60{3,})(.*)$/.exec(line.slice(index));
    if (
      !raw &&
      open &&
      (!syntax || syntax.fenceStarts.has(base + index)) &&
      (open[1][0] === '~' || !open[2].includes('\x60'))
    ) {
      openAt = base;
      fence = open[1];
      inline = 0;
      continue;
    }
    // The parser distinguishes Markdown escapes from literal backslashes in
    // HTML blocks. Only the fallback scan must consume escapes itself.
    const tokens = syntax
      ? /<\/(?:code|pre)(?=[ \t>]|$)|<[a-z][a-z0-9-]*(?=[ \t>]|$)|<!--/gi
      : /\\[\\<]|\x60+|<\/(?:code|pre)(?=[ \t>]|$)|<[a-z][a-z0-9-]*(?=[ \t>]|$)|<!--/gi;
    for (const token of line.matchAll(tokens)) {
      const value = token[0];
      const offset = base + token.index;
      if (offset < skipUntil) continue;
      if (spans) {
        while (span < spans.length && spans[span].end <= offset) span++;
        if (span < spans.length && spans[span].start <= offset) continue;
        if (value !== '<!--') {
          const html = syntax.html;
          while (htmlIndex < html.length && html[htmlIndex].end <= offset) htmlIndex++;
          if (htmlIndex === html.length || html[htmlIndex].start > offset) continue;
        }
      }
      if (!inline && value === '<!--') {
        // Literal tags in an HTML comment cannot open or close a code block.
        const end = text.indexOf('-->', offset + 4);
        skipUntil = end === -1 ? text.length : end + 3;
        // A version prefix may itself wrap onto the next line.
        if (raw || !/^<!--\s*zhishi-version\s*:/i.test(text.slice(offset, offset + 1024))) continue;
        if (first !== -1 && first !== offset) throw new Error('原稿包含重复的版本标记，请核对文件。');
        first = offset;
      } else if (!inline && /^<[a-z]/i.test(value)) {
        // Attributes can span lines and contain literal opening or closing tags.
        const tagEnd = /[^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*>/y;
        tagEnd.lastIndex = offset + value.length;
        if (!tagEnd.test(text)) continue;
        skipUntil = tagEnd.lastIndex;
        if (/^<(?:code|pre)$/i.test(value)) {
          const name = value.slice(1).toLowerCase();
          if (!raw) {
            openAt = offset;
            raw = name;
          }
          if (name === raw) rawDepth++;
        }
      } else if (raw) {
        if (value.toLowerCase() !== '</' + raw) continue;
        const end = /[ \t\r\n]*>/y;
        end.lastIndex = offset + value.length;
        if (end.test(text) && --rawDepth === 0) raw = '';
      } else if (value[0] === '\x60') {
        // Backslashes escape opening ticks in prose, but are literal in a code span.
        if (!inline) {
          let start = token.index;
          while (line[start - 1] === '\\') start--;
          inline = value.length - ((token.index - start) % 2);
        } else if (inline === value.length) inline = 0;
      }
    }
    if (heading) inline = 0;
  }
  if (envelope) {
    if (first !== -1 && first !== envelope.index) throw new Error('原稿包含重复的版本标记，请核对文件。');
    context.insideBlock = first < 0;
    return envelope.index;
  }
  // A v2 export may close an unfinished block, or be a literal example
  // preceding a real trailer. Use the same wrapping rules for both cases.
  if (fence || raw) {
    const tags = v2Offsets.filter((offset) => offset >= openAt);
    if (tags.length) {
      if (first >= 0 || tags.length > 1) throw new Error('原稿包含重复的版本标记，请核对文件。');
      return tags[0];
    }
  }
  if (first < 0 && v2Offsets.length)
    throw new Error('原稿中的旧版标记位于代码内，请重新下载最新原稿或将版本注释移到正文末尾。');
  if (first < 0 && (fence || raw)) {
    const legacy = /(?:\n\r?\n|\r\r)(<!-- zhishi-version: [^\r\n>]+ -->)\r?\n?$/.exec(text);
    if (legacy) return legacy.index + legacy[0].indexOf('<!--');
  }
  return first;
}
export function readDraftSource(text) {
  const context = { insideBlock: false };
  // Match Markdown's first line without letting the BOM affect indentation
  // or frontmatter. Only cut the version tag out of the original draft.
  const bom = Number(text.startsWith('\uFEFF'));
  const index = versionOffset(text.slice(bom), context);
  if (index === -1) return { source: text };
  const offset = index + bom;
  const match =
    /^<!--\s*zhishi-version\s*:\s*(about|articles\/[a-z0-9]+(?:-[a-z0-9]+)*)\s+([0-9T:.+Z-]+)(?:\s+export-v(?:2|3:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}))?\s*-->/i.exec(
      text.slice(offset, offset + 1024),
    );
  if (!match || !validVersion(match[2])) throw new Error('原稿版本标记不完整，请重新下载核对。');
  const after = text.slice(offset + match[0].length);
  let before = text.slice(0, offset);
  // Retain the blank line when more Markdown follows, except inside literal blocks.
  if (!after.trim() || context.insideBlock) before = before.replace(/\r\n\r\n$|\n\n$|\r\r$/, '');
  else if (/export-v3:/i.test(match[0]) && /(?:\r\n\r\n|\n\n|\r\r)$/.test(before))
    return { source: before + after.replace(/^(?:\r\n?|\n)/, ''), target: match[1], version: match[2] };
  return { source: before + (after.trim() ? after : ''), target: match[1], version: match[2] };
}
export function safeFilename(value) {
  return truncateText(String(value).replace(/[\r\n\x00-\x1f"\\/]/g, '-'), 240);
}
export function validateUpload(value) {
  if (
    !value ||
    typeof value.filename !== 'string' ||
    !/\.md$/i.test(value.filename) ||
    value.filename.length > 480 ||
    truncateText(value.filename, 240) !== value.filename
  )
    throw new Error('请选择一个 .md 文件');
  if (!value.filename.slice(0, -3).trim() || value.filename.includes('\0'))
    throw new Error('请为 .md 文件填写有效文件名');
  if (!Number.isSafeInteger(value.size) || value.size < 1 || value.size > maxMarkdownBytes)
    throw new Error('Markdown 文件须为 1 字节至 50 MiB');
  if (!['articles', 'about'].includes(value.target)) throw new Error('上传类型无效');
  if (
    value.id != null &&
    (value.target !== 'articles' ||
      typeof value.id !== 'string' ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.id))
  )
    throw new Error('文章标识无效');
  if ((value.id || value.target === 'about') && value.expectedVersion === undefined)
    throw new Error('缺少编辑版本，请刷新后台');
  if (value.expectedVersion != null && !validVersion(value.expectedVersion)) throw new Error('编辑版本无效');
  if (value.sourceVersion != null && !validVersion(value.sourceVersion)) throw new Error('原稿版本无效');
  if (
    value.operation != null &&
    (value.id ||
      value.target !== 'articles' ||
      typeof value.operation !== 'string' ||
      !new RegExp('^' + uuid + '$').test(value.operation))
  )
    throw new Error('上传操作标识无效');
  return {
    operation: value.operation ?? null,
    sourceVersion: value.sourceVersion ?? null,
    expectedVersion: value.expectedVersion ?? null,
    filename: safeFilename(value.filename),
    size: value.size,
    target: value.target,
    id: value.id || null,
  };
}
const draftPath = new RegExp('^' + uuid + '/content\\.md$');
export function validDraftPath(path) {
  return typeof path === 'string' && draftPath.test(path);
}
export function validatePublish(value) {
  if (!validDraftPath(value?.path)) throw new Error('上传路径无效');
  return { ...validateUpload(value), path: value.path, expectedVersion: value.expectedVersion ?? null };
}

// Postgres JSON timestamps can omit trailing zeros and use +00:00 instead of Z.
export function compareVersions(a, b) {
  const micros = (value) => Number((value.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0'));
  return Date.parse(a) - Date.parse(b) || micros(a) - micros(b);
}
export function sameVersion(a, b) {
  if (a == null || b == null) return a === b;
  return validVersion(a) && validVersion(b) && compareVersions(a, b) === 0;
}

export const searchLimit = 180;
export function searchTooLong(value) {
  const term = value.trim();
  return truncateText(term, searchLimit) !== term;
}

export function matchesInventorySearch(post, term) {
  if (!term) return true;
  // Match the database's simple lowercase mapping without turning an
  // existing final sigma into an ordinary sigma or dropping literal marks.
  const fold = (value) => value.replaceAll('Σ', 'σ').replaceAll('İ', 'i').toLowerCase();
  const keyword = fold(term);
  return fold(post.title).includes(keyword) || post.id.includes(keyword);
}

export const inventoryPageSize = 10;
export function inventoryPage(params) {
  return Math.max(1, Math.min(1000000, parseInt(params.get('page') ?? '1', 10) || 1));
}
function validPostState(id, title, updatedAt, archivedAt) {
  return (
    typeof id === 'string' &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) &&
    typeof title === 'string' &&
    !!title.trim() &&
    validVersion(updatedAt) &&
    (archivedAt === null || validVersion(archivedAt))
  );
}
export function validPostSummary(id, title, date, updatedAt, archivedAt) {
  return validDay(date) && validPostState(id, title, updatedAt, archivedAt);
}

// Check the initial server render and later browser refreshes against the same RPC contract.
export function validInventory(data, params = new URLSearchParams()) {
  const count = (value) => Number.isSafeInteger(value) && value >= 0;
  if (
    !data ||
    !Array.isArray(data.posts) ||
    (data.capacityWarning !== undefined && typeof data.capacityWarning !== 'string') ||
    !count(data.published) ||
    !count(data.archived) ||
    !count(data.matches) ||
    data.page !== Math.min(inventoryPage(params), Math.max(1, Math.ceil(data.matches / inventoryPageSize)))
  )
    return false;
  const status = params.get('status');
  const published = status === 'archived' ? 0 : data.published;
  const archived = status === 'published' ? 0 : data.archived;
  const total = published + archived;
  const term = params.get('q')?.trim();
  if (term ? data.matches > total : data.matches !== total) return false;
  const archivedRows = data.posts.filter((post) => post?.archivedAt != null).length;
  if (archivedRows > archived || data.posts.length - archivedRows > published) return false;
  const remaining = data.matches - (data.page - 1) * inventoryPageSize;
  const verified = data.verified;
  return (
    (verified == null ||
      validPostState(verified.id, verified.title, verified.updatedAt, verified.archivedAt)) &&
    data.posts.length === Math.min(inventoryPageSize, remaining) &&
    data.posts.every(
      (p) =>
        p &&
        validPostSummary(p.id, p.title, p.date, p.updatedAt, p.archivedAt) &&
        matchesInventorySearch(p, term) &&
        (p.createdAt == null || validVersion(p.createdAt)),
    ) &&
    new Set(data.posts.map((p) => p.id)).size === data.posts.length &&
    (data.latest == null || validVersion(data.latest)) &&
    typeof data.profile?.title === 'string' &&
    !!data.profile.title.trim() &&
    typeof data.profile.excerpt === 'string' &&
    (data.profile.updatedAt === undefined || validVersion(data.profile.updatedAt))
  );
}

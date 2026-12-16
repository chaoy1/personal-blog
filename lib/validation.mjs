const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
export const maxMarkdownBytes = 50 * 1024 * 1024;
// Slice on code point boundaries without spreading a potentially large input.
export function truncateText(value, limit) {
  let end = 0;
  for (const character of value) {
    if (limit-- <= 0) break;
    end += character.length;
  }
  return value.slice(0, end);
}
// Scan only files containing our reserved comment. Keep code examples intact
// without building an entire Markdown tree in the browser for large drafts.
function versionOffset(text) {
  if (!/<!--\s*zhishi-version\s*:/i.test(text)) return -1;
  let first = -1,
    openAt = -1,
    fence = '',
    inline = 0,
    raw = '',
    yaml = false;
  for (let start = 0; start < text.length;) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end).replace(/\r$/, '');
    const base = start;
    start = end + 1;
    if (!base && /^---\s*$/.test(line) && /\n(?:---|\.\.\.)[ \t]*\r?(?:\n|$)/.test(text)) {
      yaml = true;
      continue;
    }
    if (yaml) {
      if (/^(---|\.\.\.)\s*$/.test(line)) yaml = false;
      continue;
    }
    const content = line.replace(/^(?: {0,3}>[ \t]?)+/, '');
    if (fence) {
      if (!content.includes(fence[0])) continue;
      const close = /^ *(~{3,}|\x60{3,})[ \t]*$/.exec(content);
      if (close?.[1].startsWith(fence)) fence = '';
      continue;
    }
    const open = /^ *(?:[-*+] +|\d+[.)] +)?(~{3,}|\x60{3,})(.*)$/.exec(content);
    if (!raw && open && (open[1][0] === '~' || !open[2].includes('\x60'))) {
      openAt = base;
      fence = open[1];
      inline = 0;
      continue;
    }
    if (!content.trim()) {
      inline = 0;
      continue;
    }
    if (/^( {4}|\t)/.test(content) && !raw) continue;
    const tokens = /\\[\x60<]|\x60+|<\/?(?:code|pre)\b[^>]*>|<!--\s*zhishi-version\s*:/gi;
    for (const token of line.matchAll(tokens)) {
      const value = token[0];
      if (raw) {
        if (value.toLowerCase().startsWith('</' + raw)) raw = '';
      } else if (value[0] === '\x60') {
        if (!inline) inline = value.length;
        else if (inline === value.length) inline = 0;
      } else if (!inline && value.startsWith('<!--')) {
        if (first !== -1 && first !== base + token.index)
          throw new Error('原稿包含重复的版本标记，请核对文件。');
        first = base + token.index;
      } else if (!inline && /^<[a-z]/i.test(value)) {
        openAt = base + token.index;
        raw = value.slice(1, 4).toLowerCase() === 'pre' ? 'pre' : 'code';
      }
    }
  }
  // Only inspect ignored comments in an unfinished block. Closed code
  // examples, even ones quoting an exported marker, must round-trip literally.
  if (fence || raw) {
    const reserved = /<!--\s*zhishi-version\s*:[^\r\n>]{1,256} export-v2\s*-->/gi;
    reserved.lastIndex = openAt;
    const tag = reserved.exec(text);
    if (tag) {
      if (first >= 0 || reserved.exec(text)) throw new Error('原稿包含重复的版本标记，请核对文件。');
      return tag.index;
    }
  }
  if (first < 0 && (fence || raw)) {
    const legacy = /\n\r?\n(<!-- zhishi-version: [^\r\n>]+ -->)\r?\n?$/.exec(text);
    if (legacy) return legacy.index + legacy[0].indexOf('<!--');
  }
  return first;
}
export function readDraftSource(text) {
  const offset = versionOffset(text);
  if (offset === -1) return { source: text };
  const match =
    /^<!--\s*zhishi-version\s*:\s*(about|articles\/[a-z0-9]+(?:-[a-z0-9]+)*)\s+([0-9T:.+Z-]+)(?:\s+export-v2)?\s*-->/i.exec(
      text.slice(offset, offset + 1024),
    );
  if (!match || !Number.isFinite(Date.parse(match[2])))
    throw new Error('原稿版本标记不完整，请重新下载核对。');
  const after = text.slice(offset + match[0].length);
  let before = text.slice(0, offset);
  if (!after.trim()) before = before.replace(/\r\n\r\n$|\n\n$/, '');
  return { source: before + (after.trim() ? after : ''), target: match[1], version: match[2] };
}
export const trailerAllowance = 1024;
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
  if (
    value.expectedVersion != null &&
    (typeof value.expectedVersion !== 'string' || !Number.isFinite(Date.parse(value.expectedVersion)))
  )
    throw new Error('编辑版本无效');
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
    sourceVersion:
      typeof value.sourceVersion === 'string' &&
      value.sourceVersion.length < 64 &&
      Number.isFinite(Date.parse(value.sourceVersion))
        ? value.sourceVersion
        : null,
    expectedVersion: value.expectedVersion ?? null,
    filename: safeFilename(value.filename),
    size: value.size,
    target: value.target,
    id: value.id || null,
  };
}
export function validatePublish(value) {
  if (!value || !new RegExp('^' + uuid + '/content\\.md$').test(value.path)) throw new Error('上传路径无效');
  return { ...validateUpload(value), path: value.path, expectedVersion: value.expectedVersion ?? null };
}

// Postgres JSON timestamps can omit trailing zeros and use +00:00 instead of Z.
export function sameVersion(a, b) {
  if (a == null || b == null) return a === b;
  const micros = (value) => (value.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0');
  return Date.parse(a) === Date.parse(b) && micros(a) === micros(b);
}

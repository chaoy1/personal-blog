import { maintenance } from './maintenance.mjs';
import { storageObjects } from './storage-list.mjs';
import { validSections } from '../lib/revision.mjs';
import { compareVersions, validDay, validDraftPath, validVersion } from '../lib/validation.mjs';
import { decodeHTMLAttribute } from 'entities';
import { createClient } from '@supabase/supabase-js';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';

const staging = 'zhishi-markdown-staging',
  media = 'zhishi-blog-media';
const generated =
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/[a-f0-9]{24}\.(?:jpg|png|webp|gif|ico|avif)$/;
function take({ data, error }) {
  if (error) throw error;
  return data;
}

// A filename identifies the source URL. Different uploads may share that name.
// Ambiguous references are reported separately and never passed to apply.
function retainReferences(pending, text) {
  // Old Markdown-only snapshots may escape punctuation in image destinations.
  // Keep the literal form as well, since HTML and code do not use these escapes.
  if (text.includes('\\')) {
    const unescaped = text.replace(/\\([!-/:-@\x5b-\x60{-~])/g, '$1');
    if (unescaped !== text) scanVariants(pending, unescaped);
  }
  if (pending.size) scanVariants(pending, text);
}
function scanVariants(pending, text) {
  // Use parse5's HTML attribute decoder before URL decoding. Legacy HTML
  // permits numeric references without semicolons, even inside filenames.
  scanReferences(pending, text);
  if (!pending.size) return;
  const normalized = decodeHTMLAttribute(text).replace(/[\t\r\n]/g, '');
  if (normalized !== text) scanReferences(pending, normalized);
  // A Markdown container strips indentation and quote markers before
  // parsing multiline HTML. Check this additional form conservatively.
  if (pending.size && /[\r\n][ \t>]/.test(text)) {
    // A line break can terminate a numeric entity without a semicolon.
    // Decode attributes before stripping URL whitespace or percent escapes.
    const unquoted = text.replace(/(\r\n?|\n)[ \t>]+/g, '$1');
    scanReferences(pending, decodeHTMLAttribute(unquoted).replace(/[\t\r\n]/g, ''));
  }
}
function scanReferences(pending, text) {
  let decoded = text;
  for (let depth = 0; depth < 4 && /%[a-f0-9]{2}/i.test(decoded); depth++) {
    decoded = decoded.replace(/%([a-f0-9]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
  if (decoded.includes('&')) decoded = decodeHTMLAttribute(decoded);
  if (/%[a-f0-9]{2}/i.test(decoded) || /zhishi-blog-media[^\s"'<>]*%(?![a-f0-9]{2})/i.test(decoded)) {
    for (const item of pending.values()) item.manual = true;
    return;
  }
  decoded = decoded.replace(/[\t\r\n]/g, '');
  const bare = decoded.replace(
    /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/[a-f0-9]{24}\.(?:jpg|png|webp|gif|ico|avif)/g,
    (path) => {
      pending.delete(path);
      return '';
    },
  );
  for (const [path, item] of pending) {
    const hash = path.split('/')[1].split('.')[0];
    if (bare.includes(hash)) item.manual = true;
  }
}

// Inspect decoded JSON values. Stringification would escape embedded tabs
// and line breaks before the URL normalization pass can see them.
function retainField(pending, value) {
  if (typeof value === 'string') retainReferences(pending, value);
  else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) retainField(pending, child);
  }
}

function objectAge({ created_at: created, updated_at: updated }, now) {
  // Date.parse coerces numbers and short strings into unrelated calendar dates.
  // For a date without a time, wait until the entire day has elapsed.
  const timestamp = (value) => (validDay(value) ? value + 'T23:59:59.999Z' : value);
  const first = timestamp(created);
  const last = timestamp(updated);
  if (!validVersion(first) || !validVersion(last) || compareVersions(first, last) > 0)
    throw Error('存储对象时间异常，停止清理');
  return now - Date.parse(last);
}

export async function reviewStorage(db, now = Date.now()) {
  const pending = new Map(),
    drafts = [];
  for (const name of [staging, media]) {
    for await (const obj of storageObjects(db.storage.from(name), 1)) {
      if (name === staging ? !validDraftPath(obj.path) : !generated.test(obj.path)) continue;
      const age = objectAge(obj, now);
      const item = { bucket: name, path: obj.path, id: obj.id };
      if (name === staging && age > 86400000) drafts.push(item);
      if (name === media && age > 30 * 86400000) pending.set(obj.path, item);
    }
  }
  // Read archived records too. Never infer deletion from the public inventory.
  for (const [table, key, fields] of [
    ['zhishi_posts', 'slug', 'markdown,html,sections,excerpt,title'],
    ['zhishi_profile', 'id', 'markdown,html,excerpt,title'],
    ['zhishi_revisions', 'id', 'markdown,sections,title,html,excerpt'],
  ]) {
    let expectedCount;
    const seen = new Set();
    const columns = fields.split(',');
    let batched = table !== 'zhishi_profile' && typeof db.rpc === 'function';
    let sizes = [];
    for (let i = 0; pending.size;) {
      if (batched && !sizes.length) {
        const page = await db.rpc('zhishi_cleanup_sizes', { p_table: table, p_offset: i });
        if (!i && page.error?.code === 'PGRST202') batched = false;
        else {
          sizes = take(page);
          if (
            !Array.isArray(sizes) ||
            sizes.some((row) => !Number.isSafeInteger(row?.bytes) || row.bytes < 0)
          )
            throw Error(table + ' 容量信息异常，停止清理');
        }
      }
      let batch = 1;
      if (sizes.length) {
        let bytes = sizes[0].bytes;
        while (batch < sizes.length && bytes + sizes[batch].bytes <= 4 * 1024 * 1024) {
          bytes += sizes[batch++].bytes;
        }
      }
      const result = await db
        .from(table)
        .select(key + ',' + fields, { count: 'exact' })
        .order(key)
        .range(i, i + batch - 1);
      const rows = take(result);
      if (expectedCount === undefined) expectedCount = result.count;
      if (
        !Number.isSafeInteger(expectedCount) ||
        expectedCount < 0 ||
        result.count !== expectedCount ||
        i + sizes.length > expectedCount ||
        !Array.isArray(rows) ||
        rows.length !== Math.min(batch, expectedCount - i)
      )
        throw Error(table + ' 内容读取不完整，停止清理');
      if (!rows.length) break;
      for (const row of rows) {
        if (batched && sizes.shift()?.record_key !== String(row?.[key]))
          throw Error(table + ' 记录顺序变化，停止清理');
        const id = row?.[key];
        const validKey =
          key === 'slug' ? typeof id === 'string' && id.length > 0 : Number.isSafeInteger(id) && id > 0;
        if (!validKey || seen.has(id)) throw Error(table + ' 记录标识缺失或重复，停止清理');
        seen.add(id);
        for (const column of columns) {
          const field = row[column];
          const nullable =
            column === 'sections' ||
            (column === 'html' && table !== 'zhishi_profile') ||
            (column === 'excerpt' && table === 'zhishi_revisions');
          if (field === null && nullable) continue;
          if (column === 'sections' ? !validSections(field) : typeof field !== 'string')
            throw Error(table + '/' + id + ' 字段异常 ' + column + '，停止清理');
          if (!field) continue;
          retainField(pending, field);
        }
      }
      i += rows.length;
      if (i >= result.count) break;
    }
  }
  const items = [...drafts],
    manual = [];
  for (const item of pending.values()) (item.manual ? manual : items).push(item);
  return { items, manual };
}

export async function candidates(db, now = Date.now()) {
  return (await reviewStorage(db, now)).items;
}

async function run() {
  const [mode = 'preview', file] = process.argv.slice(2);
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  if (mode === 'preview') {
    console.log(JSON.stringify({ url, ...(await reviewStorage(db)) }, null, 2));
    return;
  }
  if (mode !== 'apply' || !file) throw Error('usage: preview | apply reviewed.json');
  const plan = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  if (plan.url !== url) throw Error('清理清单与项目不匹配');
  const approved = new Set(plan.items.map((item) => JSON.stringify([item.bucket, item.path, item.id])));
  await maintenance(db, 'cleanup', crypto.randomUUID(), async () => {
    for (const item of await candidates(db)) {
      if (!approved.has(JSON.stringify([item.bucket, item.path, item.id]))) continue;
      take(await db.storage.from(item.bucket).remove([item.path]));
      console.log('Removed', item.bucket, item.path);
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();

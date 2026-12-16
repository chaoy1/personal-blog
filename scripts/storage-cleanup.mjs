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

async function* walk(bucket, folder = '') {
  for (let offset = 0; ;) {
    const rows = take(
      await bucket.list(folder, { offset, limit: 100, sortBy: { column: 'name', order: 'asc' } }),
    );
    if (!rows.length) return;
    for (const row of rows) {
      const path = folder ? folder + '/' + row.name : row.name;
      if (row.id == null) {
        if (!folder) yield* walk(bucket, path);
      } else yield { ...row, path };
    }
    offset += rows.length;
    if (rows.length < 100) return;
  }
}

// A filename identifies the source URL. Different uploads may share that name.
// Ambiguous references are reported separately and never passed to apply.
function retainReferences(pending, text) {
  let decoded = text;
  for (let depth = 0; depth < 4 && /%[a-f0-9]{2}/i.test(decoded); depth++) {
    decoded = decoded.replace(/%([a-f0-9]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
  decoded = decoded.replace(/&#(x[a-f0-9]+|[0-9]+);/gi, (_, n) =>
    String.fromCharCode(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n)),
  );
  if (/%[a-f0-9]{2}/i.test(decoded) || /zhishi-blog-media[^\s"'<>]*%(?![a-f0-9]{2})/i.test(decoded)) {
    for (const item of pending.values()) item.manual = true;
    return;
  }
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

export async function reviewStorage(db, now = Date.now()) {
  const pending = new Map(),
    drafts = [];
  for (const name of [staging, media]) {
    for await (const obj of walk(db.storage.from(name))) {
      const age = now - Date.parse(obj.updated_at ?? obj.created_at);
      const item = { bucket: name, path: obj.path, id: obj.id };
      if (name === staging && age > 86400000 && /^[a-f0-9-]{36}\/content\.md$/.test(obj.path))
        drafts.push(item);
      if (name === media && age > 30 * 86400000 && generated.test(obj.path)) pending.set(obj.path, item);
    }
  }
  // Read archived records too. Never infer deletion from the public inventory.
  for (const [table, key, fields] of [
    ['zhishi_posts', 'slug', 'markdown,html,sections,excerpt,title'],
    ['zhishi_profile', 'id', 'markdown,html,excerpt,title'],
    ['zhishi_revisions', 'id', 'markdown,sections,title,html,excerpt'],
  ]) {
    let expectedCount;
    for (let i = 0; pending.size; i++) {
      const result = await db.from(table).select(fields, { count: 'exact' }).order(key).range(i, i);
      const rows = take(result);
      if (expectedCount === undefined) expectedCount = result.count;
      if (result.count !== expectedCount || result.count == null || (!rows.length && i < result.count))
        throw Error('内容读取不完整，停止清理');
      if (!rows.length) break;
      for (const field of Object.values(rows[0])) {
        if (!field) continue;
        const text = typeof field === 'string' ? field : JSON.stringify(field);
        retainReferences(pending, text);
      }
      if (i + 1 >= result.count) break;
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
  for (const item of await candidates(db)) {
    if (!approved.has(JSON.stringify([item.bucket, item.path, item.id]))) continue;
    take(await db.storage.from(item.bucket).remove([item.path]));
    console.log('Removed', item.bucket, item.path);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();

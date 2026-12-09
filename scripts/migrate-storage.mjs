import { createClient } from '@supabase/supabase-js';

const [phase, ...extra] = process.argv.slice(2);
if (!['copy', 'rewrite'].includes(phase) || extra.length) {
 throw new Error('用法：node --env-file=.env.local scripts/migrate-storage.mjs copy|rewrite');
}
const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;
if (!url || !key) throw new Error('请设置目标项目的 Supabase URL 和服务端密钥。');
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const legacy = 'siji-blog-media';
const destination = 'zhishi-blog-media';
const oldAssets = db.storage.from(legacy);
const newAssets = db.storage.from(destination);
const pageSize = 100;

async function prepare() {
 const buckets = take(await db.storage.listBuckets());
 for (const [id, isPublic, fileSizeLimit] of [[destination, true, 20971520], ['zhishi-markdown-staging', false, 33554432]]) {
  const existing = buckets.find(bucket => bucket.id === id);
  if (!existing) take(await db.storage.createBucket(id, { public: isPublic, fileSizeLimit }));
  else if (existing.public !== isPublic) throw new Error(`目标 bucket ${id} 的公开状态不符合预期。`);
 }
 if (!buckets.some(bucket => bucket.id === legacy)) return 0;
 let copied = 0;
 for await (const path of objects('')) {
  // Never remove legacy objects. Copying preserves all externally shared URLs.
  const existing = await newAssets.exists(path);
  if (existing.error && existing.data !== false) throw existing.error;
  if (!existing.data) {
   take(await oldAssets.copy(path, path, { destinationBucket: destination }));
   copied++;
  } else {
   const [source, target] = (await Promise.all([oldAssets.info(path), newAssets.info(path)])).map(take);
   if (!source.etag || source.etag !== target.etag || source.size !== target.size) {
    throw new Error(`目标对象与源对象不一致：${path}`);
   }
  }
 }
 return copied;
}

async function* objects(folder) {
 for (let offset = 0; ; offset += pageSize) {
  const page = take(await oldAssets.list(folder, { limit: pageSize, offset, sortBy: { column: 'name', order: 'asc' } }));
  for (const entry of page) {
   const path = folder ? `${folder}/${entry.name}` : entry.name;
   if (entry.id == null) yield* objects(path);
   else yield path;
  }
  if (page.length < pageSize) return;
 }
}

function take({ data, error }) {
 if (error) throw error;
 return data;
}

async function rewrite() {
 // Verify/copy all objects again before changing any references.
 await prepare();
 const oldRoot = oldAssets.getPublicUrl('').data.publicUrl.replace(/\/?$/, '/');
 const newRoot = newAssets.getPublicUrl('').data.publicUrl.replace(/\/?$/, '/');
 let changed = 0;
 for (const [table, key] of [['zhishi_posts', 'slug'], ['zhishi_profile', 'id']]) {
  for (let offset = 0; ; offset += pageSize) {
   const fields = ['title', 'excerpt', 'markdown', 'html', ...(table === 'zhishi_posts' ? ['sections'] : [])];
   const rows = take(await db.from(table).select([key, 'updated_at', ...fields].join(',')).order(key).range(offset, offset + pageSize - 1));
   for (const row of rows) {
    const values = {};
    for (const field of fields) {
     if (row[field] == null) continue;
     const replace = (value) => value.replaceAll(oldRoot, newRoot).replaceAll('思迹', '知世');
     const value = typeof row[field] === 'string' ? replace(row[field]) : JSON.parse(replace(JSON.stringify(row[field])));
     if (JSON.stringify(value) !== JSON.stringify(row[field])) values[field] = value;
    }
    if (!Object.keys(values).length) continue;
    const touched = take(await db.from(table).update({ ...values, updated_at: new Date(Math.max(Date.now(), Date.parse(row.updated_at) + 1)).toISOString() }).eq(key, row[key]).eq('updated_at', row.updated_at).select(key));
    if (touched.length !== 1) throw new Error(`${table}/${row[key]} 同时被更新，请暂停写入后重试。`);
    changed++;
   }
   if (rows.length < pageSize) break;
  }
 }
 return changed;
}

const count = await (phase === 'copy' ? prepare() : rewrite());
console.log(phase === 'copy' ? `复制 ${count} 个历史媒体对象；保留原 bucket。` : `更新 ${count} 条内容中的历史引用。`);

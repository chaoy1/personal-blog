import { maxMarkdownBytes } from '../lib/validation.mjs';
import { mediaRewriter } from './media-references.mjs';
import { createClient } from '@supabase/supabase-js';

const [phase, ...extra] = process.argv.slice(2);
if (!['copy', 'preview', 'rewrite'].includes(phase) || extra.length) {
  throw new Error('用法：node --env-file=.env.local scripts/migrate-storage.mjs copy|preview|rewrite');
}
const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error('请设置目标项目的 Supabase URL 和服务端密钥。');
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const legacy = 'siji-blog-media';
const destination = 'zhishi-blog-media';
const oldAssets = db.storage.from(legacy);
const newAssets = db.storage.from(destination);
const pageSize = 100;

const eligible = new Set();
async function prepare() {
  const buckets = take(await db.storage.listBuckets());
  if (phase !== 'preview')
    for (const [id, isPublic, fileSizeLimit] of [
      [destination, true, 20971520],
      ['zhishi-markdown-staging', false, 52428800],
    ]) {
      const existing = buckets.find((bucket) => bucket.id === id);
      if (!existing) take(await db.storage.createBucket(id, { public: isPublic, fileSizeLimit }));
      else if (existing.public !== isPublic) throw new Error(`目标 bucket ${id} 的公开状态不符合预期。`);
    }
  if (!buckets.some((bucket) => bucket.id === legacy)) return 0;
  let copied = 0;
  for await (const path of objects('')) {
    // Never remove legacy objects. Copying preserves all externally shared URLs.
    if (phase === 'preview') {
      eligible.add(path);
      continue;
    }
    const existing = await newAssets.exists(path);
    if (existing.error && existing.data !== false) throw existing.error;
    if (!existing.data) {
      take(await oldAssets.copy(path, path, { destinationBucket: destination }));
      copied++;
    }
    const [source, target] = (await Promise.all([oldAssets.info(path), newAssets.info(path)])).map(take);
    if (!source.etag || source.etag !== target.etag || source.size !== target.size) {
      throw new Error(`目标对象与源对象不一致：${path}`);
    }
    eligible.add(path);
  }
  return copied;
}

async function* objects(folder) {
  for (let offset = 0; ;) {
    const page = take(
      await oldAssets.list(folder, { limit: pageSize, offset, sortBy: { column: 'name', order: 'asc' } }),
    );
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
  const rewriteField = mediaRewriter(oldRoot, newRoot, eligible);
  let changed = 0;
  for (const [table, key] of [
    ['zhishi_posts', 'slug'],
    ['zhishi_profile', 'id'],
  ]) {
    let total;
    // A single article may contain 50 MiB of source plus its rendered HTML.
    for (let offset = 0; total === undefined || offset < total;) {
      const fields = ['markdown', 'html', ...(table === 'zhishi_posts' ? ['sections'] : [])];
      const result = await db
        .from(table)
        .select([key, 'updated_at', ...fields].join(','), { count: 'exact' })
        .order(key)
        .range(offset, offset);
      const rows = take(result);
      total ??= result.count;
      if (
        total == null ||
        total !== result.count ||
        (!rows.length && offset < total) ||
        offset + rows.length > total
      )
        throw new Error(table + ' 读取不完整或行数变化，请暂停写入后重试');
      offset += rows.length;
      for (const row of rows) {
        const values = {};
        for (const field of fields) {
          if (row[field] == null) continue;
          const value = rewriteField(field, row[field]);
          if (field === 'markdown' && value !== row[field] && Buffer.byteLength(value) > maxMarkdownBytes)
            throw new Error(table + '/' + row[key] + ' 迁移后原稿超过 50 MiB，请先缩减原稿');
          if (
            field === 'sections' ? JSON.stringify(value) !== JSON.stringify(row[field]) : value !== row[field]
          ) {
            // An additional pass must be a no-op before we commit a row.
            const check = rewriteField(field, value);
            if (field === 'sections' ? JSON.stringify(check) !== JSON.stringify(value) : check !== value)
              throw new Error('存在尚未迁移的图片引用');
            values[field] = value;
          }
        }
        if (!Object.keys(values).length) continue;
        if (phase === 'preview') {
          console.log(table, row[key], Object.keys(values));
          changed++;
          continue;
        }
        const touched = take(
          await db
            .from(table)
            .update({
              ...values,
              updated_at: new Date(Math.max(Date.now(), Date.parse(row.updated_at) + 1)).toISOString(),
            })
            .eq(key, row[key])
            .eq('updated_at', row.updated_at)
            .select(key),
        );
        if (touched.length !== 1) throw new Error(`${table}/${row[key]} 同时被更新，请暂停写入后重试。`);
        changed++;
      }
    }
  }
  return changed;
}

const count = await (phase === 'copy' ? prepare() : rewrite());
console.log(
  phase === 'copy'
    ? `复制 ${count} 个历史媒体对象；保留原 bucket。`
    : `${phase === 'preview' ? '预计更新' : '更新'} ${count} 条内容中的历史引用。`,
);

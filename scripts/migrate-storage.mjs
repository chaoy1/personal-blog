import { maxMarkdownBytes, validVersion, sameVersion } from '../lib/validation.mjs';
import { validSections } from '../lib/revision.mjs';
import { storageObjects } from './storage-list.mjs';
import { mediaRewriter } from './media-references.mjs';
import { createClient } from '@supabase/supabase-js';

const [phase, ...extra] = process.argv.slice(2);
if (!['copy', 'preview', 'rewrite'].includes(phase) || extra.length) {
  throw new Error('用法：node --env-file=.env.local scripts/migrate-storage.mjs copy|preview|rewrite');
}
const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error('请设置目标项目的 Supabase URL 和服务端密钥。');
import { createHash } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { maintenance } from './maintenance.mjs';
const token = crypto.randomUUID();
const db = createClient(url, key, {
  global: { headers: { 'x-zhishi-maintenance': token } },
  auth: { persistSession: false, autoRefreshToken: false },
});
const legacy = 'siji-blog-media';
const destination = 'zhishi-blog-media';
const oldAssets = db.storage.from(legacy);
const newAssets = db.storage.from(destination);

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
  for await (const { path } of storageObjects(oldAssets)) {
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
    if (
      typeof source?.etag !== 'string' ||
      !source.etag.trim() ||
      source.etag !== target?.etag ||
      !Number.isSafeInteger(source.size) ||
      source.size < 0 ||
      source.size !== target.size
    ) {
      throw new Error(`目标对象与源对象不一致：${path}`);
    }
    eligible.add(path);
  }
  return copied;
}

function take({ data, error }) {
  if (error) throw error;
  return data;
}

const checkpoint = phase === 'rewrite' ? process.env.ZHISHI_MIGRATION_LOG : null;
const completed = new Map();
const planned = new Map();
let manifest;
async function rewrite() {
  if (checkpoint) {
    const lines = await readFile(checkpoint, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    for (const line of lines.split('\n').filter(Boolean)) {
      const entry = JSON.parse(line);
      if (entry.url !== url) throw Error('迁移进度与项目不符');
      completed.set(entry.table + '/' + entry.id, entry);
    }
  }
  // Verify/copy all objects again before changing any references.
  await prepare();
  manifest = createHash('sha256')
    .update(JSON.stringify([...eligible].sort()))
    .digest('hex');
  const oldRoot = oldAssets.getPublicUrl('').data.publicUrl.replace(/\/?$/, '/');
  const newRoot = newAssets.getPublicUrl('').data.publicUrl.replace(/\/?$/, '/');
  const rewriteField = mediaRewriter(oldRoot, newRoot, eligible);
  if (phase === 'rewrite') await scan(rewriteField, true);
  return scan(rewriteField, false);
}
async function scan(rewriteField, preflight) {
  let changed = 0;
  for (const [table, key] of [
    ['zhishi_posts', 'slug'],
    ['zhishi_profile', 'id'],
  ]) {
    let total;
    const seen = new Set();
    const selected = planned.get(table) ?? [];
    planned.set(table, selected);
    let cursor = 0;
    // A single article may contain 50 MiB of source plus its rendered HTML.
    for (let offset = 0; total === undefined || offset < total;) {
      let expected;
      if (phase === 'rewrite' && !preflight) {
        if (cursor === selected.length) break;
        expected = selected[cursor++];
        offset = expected.offset;
        total ??= expected.total;
      }
      const fields = ['markdown', 'html', ...(table === 'zhishi_posts' ? ['sections'] : [])];
      const result = await db
        .from(table)
        .select([key, 'updated_at', ...fields].join(','), { count: 'exact' })
        .order(key)
        .range(offset, offset);
      const rows = take(result);
      total ??= result.count;
      if (
        !Number.isSafeInteger(total) ||
        total < 0 ||
        total !== result.count ||
        !Array.isArray(rows) ||
        rows.length !== Math.min(1, total - offset)
      )
        throw new Error(table + ' 读取不完整或行数变化，请暂停写入后重试');
      offset += rows.length;
      for (const row of rows) {
        const post = table === 'zhishi_posts';
        if (
          !row ||
          (post ? typeof row.slug !== 'string' || !row.slug : row.id !== 1) ||
          seen.has(row[key]) ||
          !validVersion(row.updated_at) ||
          typeof row.markdown !== 'string' ||
          (typeof row.html !== 'string' && !(post && row.html === null)) ||
          (post && !validSections(row.sections)) ||
          (expected && (row[key] !== expected.id || !sameVersion(row.updated_at, expected.version)))
        )
          throw Error(table + ' 读取不完整或版本变化，请暂停写入后重试');
        seen.add(row[key]);
        const record = table + '/' + row[key];
        const done = completed.get(record);
        if (preflight && row.updated_at && done?.version === row.updated_at && done.manifest === manifest)
          continue;
        const values = {};
        for (const field of fields) {
          if (row[field] == null) continue;
          let value;
          try {
            value = rewriteField(field, row[field]);
          } catch (error) {
            throw new Error(table + '/' + row[key] + ' ' + field + ' ' + error.message, { cause: error });
          }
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
        const changedFields = Object.keys(values).join(',');
        if (expected && changedFields !== expected.fields) throw Error(table + ' 待迁移字段变化，请重新预检');
        if (!changedFields) continue;
        if (preflight) {
          selected.push({
            offset: offset - 1,
            total,
            id: row[key],
            version: row.updated_at,
            fields: changedFields,
          });
          continue;
        }
        if (phase === 'preview') {
          console.log(table, row[key], Object.keys(values));
          changed++;
          continue;
        }
        const updatedAt = new Date(Math.max(Date.now(), Date.parse(row.updated_at) + 1)).toISOString();
        const touched = take(
          await db
            .from(table)
            .update({
              ...values,
              updated_at: updatedAt,
            })
            .eq(key, row[key])
            .eq('updated_at', row.updated_at)
            .select(key + ',updated_at'),
        );
        if (
          !Array.isArray(touched) ||
          touched.length !== 1 ||
          touched[0]?.[key] !== row[key] ||
          !sameVersion(touched[0].updated_at, updatedAt)
        )
          throw new Error(table + '/' + row[key] + ' 写入回执不匹配，请暂停写入后核对。');
        if (checkpoint)
          await appendFile(
            checkpoint,
            JSON.stringify({ url, table, manifest, id: row[key], version: touched[0].updated_at }) + '\n',
            { mode: 0o600 },
          );
        changed++;
      }
      if (offset % 100 === 0 || offset === total || (!preflight && phase === 'rewrite'))
        console.error(table, preflight ? '预检' : phase, offset + '/' + total);
    }
  }
  return changed;
}

const count = await (phase === 'copy'
  ? prepare()
  : phase === 'rewrite'
    ? maintenance(db, 'rewrite', token, rewrite)
    : rewrite());
console.log(
  phase === 'copy'
    ? `复制 ${count} 个历史媒体对象；保留原 bucket。`
    : `${phase === 'preview' ? '预计更新' : '更新'} ${count} 条内容中的历史引用。`,
);

import { createClient } from '@supabase/supabase-js';
import { pathToFileURL } from 'node:url';
// Never fall back to the application's credentials.
export async function verifyStaging(db) {
  for (const [table, fields] of [
    ['zhishi_posts', 'slug,archived_at,created_at,write_id,reading_index'],
    ['zhishi_profile', 'id,write_id'],
    ['zhishi_revisions', 'id,html,reading_time,excerpt,saved_at'],
    ['zhishi_revision_metadata', 'id,target,updated_at,title,published_on'],
  ]) {
    const { error } = await db.from(table).select(fields, { head: true }).limit(1);
    if (error) throw Error(table + ' 读取失败');
  }
  const reader = await db.rpc('zhishi_read_post', { p_slug: '', p_page: 1 });
  if (reader.error || !Array.isArray(reader.data) || reader.data.length) throw Error('正文分页 RPC 不可用');
  const capacity = await db.rpc('zhishi_revision_capacity');
  if (capacity.error || !Number.isSafeInteger(capacity.data) || capacity.data < 0)
    throw Error('容量 RPC 不可用');
  for (const [name, visible, size] of [
    ['zhishi-markdown-staging', false, 52428800],
    ['zhishi-blog-media', true, 20971520],
  ]) {
    const { data, error } = await db.storage.getBucket(name);
    if (error || data?.public !== visible || Number(data.file_size_limit) !== size)
      throw Error(name + ' 存储配置异常');
  }
  return capacity.data;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { STAGING_SUPABASE_URL: url, STAGING_SERVICE_ROLE_KEY: key } = process.env;
  if (
    !url ||
    !key ||
    new URL(url).protocol !== 'https:' ||
    [process.env.SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_URL].some(
      (v) => v && new URL(v).origin === new URL(url).origin,
    )
  )
    throw Error('请单独配置预发布项目地址和密钥');
  const bytes = await verifyStaging(createClient(url, key, { auth: { persistSession: false } }));
  console.log('预发布表和存储配置通过，历史版本占用字节数', bytes);
}

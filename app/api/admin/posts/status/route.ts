import { authorizeWrite, readSmallJson, respond } from '@/lib/admin-server';
import { database } from '@/lib/content';

export async function POST(request: Request) {
  const denied = await authorizeWrite(request);
  if (denied) return denied;
  const input = await readSmallJson(request).catch(() => null);
  if (
    typeof input?.id !== 'string' ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.id) ||
    typeof input.archived !== 'boolean' ||
    typeof input.updatedAt !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(input.updatedAt) ||
    !Number.isFinite(Date.parse(input.updatedAt))
  ) {
    return respond({ error: '文章状态请求无效。' }, 400);
  }

  try {
    const db = database();
    if (!db) return respond({ error: '请先配置内容数据库。' }, 503);
    const updatedAt = new Date(Math.max(Date.now(), Date.parse(input.updatedAt) + 1)).toISOString();
    const archivedAt = input.archived ? updatedAt : null;
    const update = db
      .from('zhishi_posts')
      .update({ archived_at: archivedAt, updated_at: updatedAt })
      .eq('slug', input.id)
      .eq('updated_at', input.updatedAt);
    const { data, error } = await (
      input.archived ? update.is('archived_at', null) : update.not('archived_at', 'is', null)
    ).select('slug');
    if (error) throw error;
    if (!data.length) return respond({ error: '文章状态已变化，请刷新列表后重试。' }, 409);
    return respond({ id: input.id, updatedAt, archivedAt });
  } catch (error) {
    console.error('Update article visibility');
    return respond({ error: '文章状态更新失败，请稍后重试。' }, 503);
  }
}

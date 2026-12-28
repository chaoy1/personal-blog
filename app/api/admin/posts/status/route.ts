import { requestContext, diagnose } from '@/lib/workload.mjs';
import { randomUUID } from 'node:crypto';
import { authorizeWrite, readSmallJson, respond } from '@/lib/admin-server';
import { confirmWrite, writeFailed } from '@/lib/write-receipt';
import { database } from '@/lib/content';
import { validVersion } from '@/lib/validation.mjs';

export async function POST(request: Request) {
  return requestContext('status.POST', () => handlePOST(request));
}
async function handlePOST(request: Request) {
  const denied = await authorizeWrite(request);
  if (denied) return denied;
  const input = await readSmallJson(request).catch(() => null);
  if (
    typeof input?.id !== 'string' ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.id) ||
    typeof input.archived !== 'boolean' ||
    !validVersion(input.updatedAt)
  ) {
    return respond({ error: '文章状态请求无效。' }, 400);
  }

  try {
    const db = database();
    if (!db) return respond({ error: '请先配置内容数据库。' }, 503);
    const writeId = randomUUID();
    const updatedAt = new Date(Math.max(Date.now(), Date.parse(input.updatedAt) + 1)).toISOString();
    const archivedAt = input.archived ? updatedAt : null;
    const update = db
      .from('zhishi_posts')
      .update({ write_id: writeId, archived_at: archivedAt, updated_at: updatedAt })
      .eq('slug', input.id)
      .eq('updated_at', input.updatedAt);
    const result = await (
      input.archived ? update.is('archived_at', null) : update.not('archived_at', 'is', null)
    ).select('slug,updated_at,archived_at,write_id');
    if (writeFailed(result)) throw result.error;
    const outcome = await confirmWrite(result.data, { writeId, id: input.id, updatedAt, archivedAt });
    if (outcome === 'conflict') return respond({ error: '文章状态已变化，请刷新列表后重试。' }, 409);
    if (outcome !== 'confirmed') return respond({ error: '无法确认文章状态，请刷新清单核对。' }, 503);
    return respond({ id: input.id, updatedAt, archivedAt });
  } catch (error) {
    diagnose('visibility', error);
    return respond({ error: '文章状态更新失败，请稍后重试。' }, 503);
  }
}

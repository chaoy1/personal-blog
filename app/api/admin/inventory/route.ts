import { requestContext, diagnose } from '@/lib/workload.mjs';
import { authorizeRead, respond } from '@/lib/admin-server';
import { searchLimit, searchTooLong } from '@/lib/validation.mjs';
import { inventory, editSnapshot } from '@/lib/content';
export async function GET(request: Request) {
  return requestContext('inventory.GET', () => handleGET(request));
}
async function handleGET(request: Request) {
  const denied = await authorizeRead();
  if (denied) return denied;
  try {
    const params = new URL(request.url).searchParams;
    if (searchTooLong(params.get('q') ?? ''))
      return respond({ error: '搜索关键词最多 ' + searchLimit + ' 个字符。' }, 400);
    const snapshot = await inventory(params);
    const id = params.get('verify');
    if (!id) return respond(snapshot);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) return respond({ error: '无效的文章标识' }, 400);
    const row =
      snapshot.posts.find((p: { id: string }) => p.id === id) ?? (await editSnapshot('articles', id));
    return respond({
      ...snapshot,
      verified: row ? { id, updatedAt: row.updatedAt, archivedAt: row.archivedAt, title: row.title } : null,
    });
  } catch (error) {
    diagnose('inventory', error);
    return respond({ error: '暂时无法读取内容清单，请稍后重试。' }, 503);
  }
}

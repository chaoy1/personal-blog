import { authorizeWrite, readSmallJson, respond } from '@/lib/admin-server';
import { database } from '@/lib/content';
import { importMarkdown } from '@/lib/markdown-import.mjs';

export async function POST(request: Request) {
  const denied = await authorizeWrite(request);
  if (denied) return denied;
  const input = await readSmallJson(request).catch(() => null);
  if (
    !input ||
    typeof input.target !== 'string' ||
    !/^(about|articles\/[a-z0-9]+(?:-[a-z0-9]+)*)$/.test(input.target) ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 1 ||
    typeof input.expectedVersion !== 'string' ||
    !Number.isFinite(Date.parse(input.expectedVersion))
  )
    return respond({ error: '请选择有效的历史版本。' }, 400);
  const about = input.target === 'about';
  const slug = input.target.slice(9);
  try {
    const db = database(25000);
    if (!db) return respond({ error: '请先配置数据库。' }, 503);
    const { data: old, error } = await db
      .from('zhishi_revisions')
      .select('title,excerpt,markdown,html,sections,published_on,reading_time')
      .eq('target', input.target)
      .eq('id', input.revision)
      .maybeSingle();
    if (error) throw error;
    if (!old) return respond({ error: '未找到该内容的历史版本。' }, 404);
    // Older snapshots did not store rendered fields. Rebuild without downloading external files.
    const rebuilt =
      old.html == null && old.sections == null
        ? (
            await importMarkdown(old.markdown, {
              filename: old.title + '.md',
              id: slug || 'about',
              isStoredMedia: () => true,
              resolveMedia: undefined,
              mediaPorts: undefined,
              previous: undefined,
              restoring: true,
              storeMedia: async () => {
                throw new Error('历史图片不可用');
              },
            })
          ).article
        : null;
    const updatedAt = new Date(Math.max(Date.now(), Date.parse(input.expectedVersion) + 1)).toISOString();
    const values = {
      title: old.title,
      markdown: old.markdown,
      excerpt: old.excerpt ?? rebuilt?.excerpt ?? '',
      html: old.html ?? rebuilt?.html ?? null,
      updated_at: updatedAt,
      ...(about
        ? {}
        : { published_on: old.published_on, sections: old.sections, reading_time: old.reading_time }),
    };
    // The update trigger archives the replaced row in this same transaction.
    const result = await db
      .from(about ? 'zhishi_profile' : 'zhishi_posts')
      .update(values)
      .eq(about ? 'id' : 'slug', about ? 1 : slug)
      .eq('updated_at', input.expectedVersion)
      .select('updated_at');
    if (result.error) throw result.error;
    if (!result.data.length) return respond({ error: '当前内容已变化，请刷新核对后再恢复。' }, 409);
    return respond({ updatedAt, title: old.title });
  } catch {
    return respond({ error: '未能确认恢复结果，请刷新核对并检查历史版本迁移。' }, 503);
  }
}

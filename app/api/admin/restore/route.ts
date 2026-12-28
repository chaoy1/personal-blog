export const maxDuration = 120;
import { requestContext, diagnose, enterHeavy } from '@/lib/workload.mjs';
import { randomUUID } from 'node:crypto';
import { authorizeWrite, readSmallJson, respond } from '@/lib/admin-server';
import { confirmWrite, writeFailed } from '@/lib/write-receipt';
import { database, optionalRow } from '@/lib/content';
import { importMarkdown } from '@/lib/markdown-import.mjs';
import { validVersion } from '@/lib/validation.mjs';
import { hasSectionContent, validRevision } from '@/lib/revision.mjs';
import { readingIndex } from '@/lib/reading-page.mjs';

export async function POST(request: Request) {
  return requestContext('restore.POST', () => handlePOST(request));
}
async function handlePOST(request: Request) {
  const denied = await authorizeWrite(request);
  if (denied) return denied;
  const input = await readSmallJson(request).catch(() => null);
  if (
    !input ||
    typeof input.target !== 'string' ||
    !/^(about|articles\/[a-z0-9]+(?:-[a-z0-9]+)*)$/.test(input.target) ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 1 ||
    !validVersion(input.expectedVersion)
  )
    return respond({ error: '请选择有效的历史版本。' }, 400);
  const release = enterHeavy();
  if (!release) return respond({ error: '正在处理大文件，请稍后重试。' }, 429);
  const about = input.target === 'about';
  const slug = input.target.slice(9);
  try {
    const db = database(25000);
    if (!db) return respond({ error: '请先配置数据库。' }, 503);
    const old = optionalRow(
      await db
        .from('zhishi_revisions')
        .select('id,target,title,excerpt,markdown,html,sections,published_on,reading_time,updated_at', {
          count: 'exact',
        })
        .eq('target', input.target)
        .eq('id', input.revision),
    );
    if (!old) return respond({ error: '未找到该内容的历史版本。' }, 404);
    if (!validRevision(old, input.target, input.revision)) throw new Error('历史记录不完整或不匹配');
    // Older snapshots did not store rendered fields. Rebuild without downloading external files.
    const sections = hasSectionContent(old.sections) ? old.sections : null;
    const rebuilt =
      !old.html?.trim() && !sections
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
    const writeId = randomUUID();
    const updatedAt = new Date(Math.max(Date.now(), Date.parse(input.expectedVersion) + 1)).toISOString();
    const html = rebuilt?.html ?? old.html;
    const values = {
      write_id: writeId,
      title: old.title,
      markdown: old.markdown,
      excerpt: old.excerpt ?? rebuilt?.excerpt ?? '',
      html,
      updated_at: updatedAt,
      ...(about
        ? {}
        : {
            published_on: old.published_on,
            sections,
            reading_time: old.reading_time,
            reading_index: readingIndex(html),
          }),
    };
    // The update trigger archives the replaced row in this same transaction.
    const result = await db
      .from(about ? 'zhishi_profile' : 'zhishi_posts')
      .update(values)
      .eq(about ? 'id' : 'slug', about ? 1 : slug)
      .eq('updated_at', input.expectedVersion)
      .select(about ? 'id,title,updated_at,write_id' : 'slug,title,updated_at,write_id');
    if (writeFailed(result)) throw result.error;
    const outcome = await confirmWrite(result.data, {
      writeId,
      id: about ? null : slug,
      title: old.title,
      updatedAt,
    });
    if (outcome === 'conflict') return respond({ error: '当前内容已变化，请刷新核对后再恢复。' }, 409);
    if (outcome !== 'confirmed') throw new Error('恢复回执不完整');
    return respond({ target: old.target, revision: old.id, updatedAt, title: old.title });
  } catch (error) {
    diagnose('restore', error);
    return respond({ error: '未能确认恢复结果，请刷新核对并检查历史版本迁移。' }, 503);
  } finally {
    release();
  }
}

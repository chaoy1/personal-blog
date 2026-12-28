import { requestContext, diagnose } from '@/lib/workload.mjs';
import { randomUUID } from 'node:crypto';
import { authorizeRead, respond } from '@/lib/admin-server';
import { database, exportPost, getDownloadPost, getProfile, optionalRow } from '@/lib/content';
import { safeFilename, truncateText, validVersion } from '@/lib/validation.mjs';
import { validRevisionSource } from '@/lib/revision.mjs';

export const dynamic = 'force-dynamic';

function streamSource(source: string, trailer: string) {
  let cursor = 0;
  // TextEncoderStream preserves Unicode pairs that straddle chunk boundaries.
  return new ReadableStream<string>({
    pull(controller) {
      if (cursor < source.length) {
        controller.enqueue(source.slice(cursor, cursor + 32768));
        cursor += 32768;
      } else {
        if (trailer) controller.enqueue(trailer);
        controller.close();
      }
    },
  }).pipeThrough(new TextEncoderStream());
}

export async function GET(request: Request) {
  return requestContext('markdown.GET', () => handleGET(request));
}
async function handleGET(request: Request) {
  const denied = await authorizeRead();
  if (denied) return denied;
  const query = new URL(request.url).searchParams;
  const about = query.get('target') === 'about';
  const id = query.get('id') ?? '';
  if (!about && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) return respond({ error: '文章不存在' }, 404);
  const target = about ? 'about' : 'articles/' + id;
  const revision = query.get('revision');
  let title: string, markdown: string, version: string | undefined;
  try {
    if (query.has('history') || revision !== null) {
      const db = database(25000);
      if (!db) return respond({ error: '历史记录需要数据库' }, 503);
      if (query.has('history')) {
        const before = query.get('before');
        if (before !== null && (!/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before))))
          return respond({ error: '历史游标无效' }, 400);
        // PostgREST may cap a response below one UI page. Continue from the last
        // validated ID so newer snapshots cannot shift the remaining rows.
        const items = [];
        let cursor = before ? Number(before) : Infinity;
        let remaining: number | undefined;
        for (;;) {
          const history = db
            .from('zhishi_revisions')
            .select('id,target,title,updated_at', { count: 'exact' })
            .eq('target', target)
            .order('id', { ascending: false })
            .limit(20 - items.length);
          const { data, error, count } = await (Number.isFinite(cursor) ? history.lt('id', cursor) : history);
          if (error) throw error;
          if (
            !Array.isArray(data) ||
            count === null ||
            !Number.isSafeInteger(count) ||
            (remaining !== undefined && count !== remaining) ||
            count < data.length ||
            (!data.length && count) ||
            items.length + data.length > 20
          )
            throw Error('历史记录分页不完整');
          for (const row of data) {
            if (
              row?.target !== target ||
              !Number.isSafeInteger(row.id) ||
              row.id < 1 ||
              row.id >= cursor ||
              typeof row.title !== 'string' ||
              !row.title.trim() ||
              !validVersion(row.updated_at)
            )
              throw Error('历史记录不完整或不匹配');
            cursor = row.id;
            items.push({ id: row.id, title: row.title, updated_at: row.updated_at });
          }
          // Newer inserts cannot change the count below the previous cursor.
          remaining = count - data.length;
          const more = remaining > 0;
          if (!more || items.length === 20) return respond({ items, more });
        }
      }
      if (!revision || !/^[1-9]\d*$/.test(revision) || !Number.isSafeInteger(Number(revision)))
        return respond({ error: '版本无效' }, 400);
      const data = optionalRow(
        await db
          .from('zhishi_revisions')
          .select('id,target,title,markdown,sections,published_on,updated_at,excerpt,reading_time', {
            count: 'exact',
          })
          .eq('target', target)
          .eq('id', revision),
      );
      if (!data) return respond({ error: '版本不存在' }, 404);
      if (!validRevisionSource(data, target, Number(revision))) throw new Error('历史版本不完整或不匹配');
      title = data.title;
      version = data.updated_at;
      markdown = about
        ? data.markdown
        : exportPost({
            id,
            title,
            date: data.published_on.slice(0, 10),
            updatedAt: data.updated_at,
            excerpt: data.excerpt ?? '',
            readingTime: data.reading_time,
            sections: data.sections,
            markdown: data.markdown,
          });
    } else if (about) {
      const profile = await getProfile('download');
      title = profile.title;
      markdown = profile.markdown;
      version = profile.updatedAt;
    } else {
      const post = await getDownloadPost(id);
      if (!post) return respond({ error: '文章不存在' }, 404);
      title = post.title;
      markdown = exportPost(post);
      version = post.updatedAt;
    }
    const trailer = version
      ? '\n\n<!-- zhishi-version: ' + target + ' ' + version + ' export-v3:' + randomUUID() + ' -->\n'
      : '';
    const name = encodeURIComponent(truncateText(safeFilename(title), 60) + '.md').replace(
      /['()*]/g,
      (x) => '%' + x.charCodeAt(0).toString(16),
    );
    return new Response(streamSource(markdown, trailer), {
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Cache-Control': 'private, no-store, no-transform',
        'Content-Disposition': "attachment; filename=content.md; filename*=UTF-8''" + name,
      },
    });
  } catch (error) {
    diagnose('markdown', error);
    return respond({ error: '无法读取原稿或历史记录，请检查数据库迁移。' }, 503);
  }
}

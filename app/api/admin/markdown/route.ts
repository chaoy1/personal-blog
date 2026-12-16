import { isAdmin, respond } from '@/lib/admin-server';
import { database, exportPost, getPost, getProfile } from '@/lib/content';
import { safeFilename, truncateText } from '@/lib/validation.mjs';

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
  if (!(await isAdmin())) return respond({ error: '请登录后台' }, 401);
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
        const { data, error } = await db
          .from('zhishi_revisions')
          .select('id,title,updated_at')
          .eq('target', target)
          .order('id', { ascending: false })
          .limit(20);
        if (error) throw error;
        return respond({ items: data });
      }
      if (!revision || !/^[1-9]\d*$/.test(revision)) return respond({ error: '版本无效' }, 400);
      const { data, error } = await db
        .from('zhishi_revisions')
        .select('title,markdown,sections,published_on,updated_at,excerpt,reading_time')
        .eq('target', target)
        .eq('id', revision)
        .maybeSingle();
      if (error) throw error;
      if (!data) return respond({ error: '版本不存在' }, 404);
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
      const post = await getPost(id, true);
      if (!post) return respond({ error: '文章不存在' }, 404);
      title = post.title;
      markdown = exportPost(post);
      version = post.updatedAt;
    }
    const trailer = version ? '\n\n<!-- zhishi-version: ' + target + ' ' + version + ' export-v2 -->\n' : '';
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
  } catch {
    return respond({ error: '无法读取原稿或历史记录，请检查数据库迁移。' }, 503);
  }
}

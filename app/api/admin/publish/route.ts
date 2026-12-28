import { requestContext, diagnose, enterHeavy } from '@/lib/workload.mjs';
import { randomUUID } from 'node:crypto';
import { confirmWrite, writeFailed } from '@/lib/write-receipt';
import { readingIndex } from '@/lib/reading-page.mjs';
import { sameVersion, validDay } from '@/lib/validation.mjs';
import { isBucketMedia } from '@/lib/media.mjs';
import { authorizeRead, authorizeWrite, readSmallJson, readUpload, respond } from '@/lib/admin-server';
import { database, draftsBucket, mediaBucket, legacyMediaBucket, editSnapshot } from '@/lib/content';
import { InvalidDraft, publishMarkdown, isUncertainCommit } from '@/lib/publish-markdown.mjs';
export const runtime = 'nodejs';
export const maxDuration = 120;
class Conflict extends Error {}
// A limited query may only prove absence if the database also reports zero matches.
function validHistoryLookup(data: unknown, count: number | null, target: string) {
  return (
    count !== null &&
    Number.isSafeInteger(count) &&
    count >= 0 &&
    Array.isArray(data) &&
    data.length === Math.min(count, 1) &&
    (!count || (data[0]?.target === target && Number.isSafeInteger(data[0].id) && data[0].id > 0))
  );
}
async function replay(
  db: NonNullable<ReturnType<typeof database>>,
  id: string,
  existing: { updatedAt: string; title: string; archivedAt?: string | null },
) {
  // A retry is a read of current state. Never publish or overwrite the row again.
  const target = 'articles/' + id;
  const { data, error, count } = await db
    .from('zhishi_revisions')
    .select('id,target', { count: 'exact' })
    .eq('target', target)
    .limit(1);
  if (error || !validHistoryLookup(data, count, target))
    return respond({ error: '无法核对历史发布结果，请刷新清单。' }, 503);
  return respond({
    href: '/articles/' + id,
    title: existing.title,
    updatedAt: existing.updatedAt,
    mediaCount: 0,
    replayed: true,
    archived: !!existing.archivedAt,
    edited: !!data?.length,
  });
}

// Explicit verification must never allocate a ticket or create an article.
export async function GET(request: Request) {
  return requestContext('publish.GET', () => handleGET(request));
}
async function handleGET(request: Request) {
  const denied = await authorizeRead();
  if (denied) return denied;
  const id = new URL(request.url).searchParams.get('verify');
  if (!id || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) return respond({ error: '无效的文章标识' }, 400);
  const db = database(25_000);
  if (!db) return respond({ error: '请先配置 Supabase' }, 503);
  try {
    const existing = await editSnapshot('articles', id);
    if (!existing) return respond({ error: '未找到原发布记录，请核对清单后再决定是否新建。' }, 404);
    return await replay(db, id, existing);
  } catch (error) {
    diagnose('verify', error);
    return respond({ error: '无法核对原发布结果，请刷新清单。' }, 503);
  }
}
export async function POST(request: Request) {
  return requestContext('publish.POST', () => handlePOST(request));
}
async function handlePOST(request: Request) {
  const denied = await authorizeWrite(request);
  if (denied) return denied;
  let upload;
  try {
    upload = readUpload((await readSmallJson(request)).ticket);
  } catch {
    return respond({ error: '上传凭证无效或过期，请再次提交以重新上传', code: 'INVALID_TICKET' }, 400);
  }
  const release = upload.size >= 8 * 1024 * 1024 ? enterHeavy() : () => {};
  if (!release) return respond({ error: '正在处理大文件，请稍后重试。' }, 429);
  try {
    const db = database(25_000);
    if (!db) return respond({ error: '请先配置 Supabase' }, 503);
    const bucket = db.storage.from(mediaBucket);
    const drafts = db.storage.from(draftsBucket);
    try {
      const expected = await editSnapshot(upload.target, upload.id);
      if ((expected?.updatedAt ?? null) !== upload.expectedVersion)
        throw new Conflict('内容已在其他窗口更新，请刷新后再上传');
      const id = upload.id ?? upload.operation ?? upload.path.split('/')[0];
      // A new post's primary key doubles as its durable publication receipt.
      if (upload.target === 'articles' && !upload.id) {
        const existing = await editSnapshot('articles', id);
        if (existing) {
          await drafts.remove([upload.path]).catch(() => {});
          return replay(db, id, existing);
        }
      }
      const publicMedia = new URL(bucket.getPublicUrl('').data.publicUrl);
      const historicalMedia = db.storage.from(legacyMediaBucket).getPublicUrl('').data.publicUrl;
      // Missing title/date metadata belongs to the source draft, not to the download filename.
      let previous = expected;
      if (expected && upload.sourceVersion && !sameVersion(upload.sourceVersion, expected.updatedAt)) {
        const target = upload.target === 'about' ? 'about' : 'articles/' + id;
        const { data, error, count } = await db
          .from('zhishi_revision_metadata')
          .select('id,target,title,published_on', { count: 'exact' })
          .eq('target', target)
          // Visibility changes advance updated_at without replacing content.
          // The first snapshot at or after export closes that content interval.
          .gte('updated_at', upload.sourceVersion)
          .order('updated_at', { ascending: true })
          .order('id', { ascending: true })
          .limit(1);
        if (
          error ||
          !data ||
          !validHistoryLookup(data, count, target) ||
          (data.length &&
            (typeof data[0].title !== 'string' ||
              !data[0].title.trim() ||
              (upload.target === 'articles'
                ? !validDay(data[0].published_on)
                : data[0].published_on !== null)))
        )
          return respond({ error: '内容历史读取失败，请重试或检查数据库迁移。' }, 503);
        if (data.length)
          previous = { ...expected, title: data[0].title, date: data[0].published_on?.slice(0, 10) };
      }
      const article = await publishMarkdown(upload, {
        id,
        expected: previous,
        resolveMedia: undefined,
        mediaPorts: undefined,
        readDraft: async (path: string) => {
          const { data, error } = await drafts.download(path);
          if (error?.status === 404 || error?.statusCode === '404' || error?.statusCode === 'NoSuchKey')
            throw new InvalidDraft('未找到上传文件，请再次提交以重新上传');
          if (error) throw new Error('上传文件暂时无法读取，请稍后重试');
          return data;
        },
        isStoredMedia: (url: URL) =>
          isBucketMedia(url, publicMedia.href) || isBucketMedia(url, historicalMedia),
        uploadMedia: async (key: string, bytes: Buffer, type: string, signal: AbortSignal) => {
          const media = database(25000, signal)!.storage.from(mediaBucket);
          const { error } = await media.upload(key, bytes, {
            contentType: type,
            cacheControl: '31536000',
            upsert: false,
          });
          if (error) throw new Error('图片保存失败，请重试');
          return bucket.getPublicUrl(key).data.publicUrl;
        },
        removeMedia: (keys: string[]) => bucket.remove(keys),
        removeDraft: (key: string) => drafts.remove([key]),
        save: async (
          post: {
            title: string;
            readingTime?: string;
            date: string;
            excerpt: string;
            html: string;
            updatedAt: string;
          },
          markdown: string,
        ) => {
          const isAbout = upload.target === 'about';
          const table = isAbout ? 'zhishi_profile' : 'zhishi_posts';
          const row: Record<string, unknown> = isAbout
            ? {
                id: 1,
                title: post.title,
                excerpt: post.excerpt,
                html: post.html,
                markdown,
                updated_at: post.updatedAt,
              }
            : {
                slug: id,
                reading_index: readingIndex(post.html),
                title: post.title,
                published_on: post.date,
                excerpt: post.excerpt,
                html: post.html,
                markdown,
                sections: null,
                reading_time: post.readingTime ?? Math.max(1, Math.round(markdown.length / 400)) + ' 分钟',
                updated_at: post.updatedAt,
              };
          const writeId = randomUUID();
          row.write_id = writeId;
          let result;
          try {
            if (upload.expectedVersion) {
              result = await db
                .from(table)
                .update(row)
                .eq(isAbout ? 'id' : 'slug', isAbout ? 1 : id)
                .eq('updated_at', upload.expectedVersion)
                .select(isAbout ? 'id,title,updated_at,write_id' : 'slug,title,updated_at,write_id');
            } else
              result = await db
                .from(table)
                .insert(row)
                .select(isAbout ? 'id,title,updated_at,write_id' : 'slug,title,updated_at,write_id');
          } catch (error) {
            throw Object.assign(new Error('内容保存状态暂无法确认，请刷新后台后检查'), {
              commitUncertain: true,
              cause: error,
            });
          }
          if (writeFailed(result)) {
            const commitUncertain = isUncertainCommit(result);
            if (!commitUncertain && result.error?.code === '55P03')
              throw Object.assign(new Error('内容正在维护，请稍后重试'), { code: '55P03', commitUncertain });
            if (!commitUncertain && result.error?.code === '23505')
              throw Object.assign(new Conflict('内容已在其他窗口更新，请刷新后再上传'), { commitUncertain });
            diagnose('save', result.error, { status: result.status });
            const message = commitUncertain
              ? '内容保存状态暂无法确认，请刷新后台后检查'
              : '内容保存失败，请检查数据库并重试';
            throw Object.assign(new Error(message), { commitUncertain });
          }
          const outcome = await confirmWrite(result.data, {
            writeId,
            id: isAbout ? null : id,
            updatedAt: post.updatedAt,
            title: post.title,
          });
          if (outcome === 'conflict' && upload.expectedVersion)
            throw new Conflict('内容已在其他窗口更新，请刷新后再上传');
          if (outcome !== 'confirmed') throw new Error('内容保存状态暂无法确认，请刷新后台后检查');
        },
      });
      return respond({
        href: upload.target === 'about' ? '/about' : '/articles/' + encodeURIComponent(id),
        title: article.title,
        updatedAt: article.updatedAt,
        mediaCount: article.mediaCount,
        replayed: false,
      });
    } catch (error) {
      diagnose('publish', error);
      if (error instanceof InvalidDraft)
        return respond({ error: error.message, code: 'INVALID_TICKET' }, 400);
      if (error instanceof Error && 'code' in error && error.code === '55P03')
        return respond({ error: '内容正在维护，请稍后重试' }, 503);
      if (error instanceof Conflict && upload.target === 'articles' && !upload.id) {
        const id = upload.operation ?? upload.path.split('/')[0];
        const existing = await editSnapshot('articles', id).catch(() => null);
        if (existing) return replay(db, id, existing);
      }
      if (error instanceof Conflict) return respond({ error: error.message }, 409);
      const message =
        error instanceof Error &&
        /^(原稿|上传|未找到|图片|内容|Markdown|无法保存|每个文件|正文|文档)/.test(error.message)
          ? error.message
          : '发布失败，请检查 UTF-8 文件或稍后重试';
      return respond({ error: message }, 422);
    }
  } finally {
    release();
  }
}

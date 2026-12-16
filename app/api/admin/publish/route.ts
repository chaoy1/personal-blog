import { sameVersion } from '@/lib/validation.mjs';
import { isBucketMedia } from '@/lib/media.mjs';
import { authorizeWrite, readSmallJson, readUpload, respond } from '@/lib/admin-server';
import { database, draftsBucket, mediaBucket, legacyMediaBucket, editSnapshot } from '@/lib/content';
import { publishMarkdown, isUncertainCommit } from '@/lib/publish-markdown.mjs';
export const runtime = 'nodejs';
export const maxDuration = 120;
class Conflict extends Error {}
export async function POST(request: Request) {
  const denied = await authorizeWrite(request);
  if (denied) return denied;
  let upload;
  try {
    upload = readUpload((await readSmallJson(request)).ticket);
  } catch {
    return respond({ error: '上传凭证无效或过期，请再次提交以重新上传', code: 'INVALID_TICKET' }, 400);
  }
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
        return respond({ href: '/articles/' + id, title: existing.title, mediaCount: 0, replayed: true });
      }
    }
    const publicMedia = new URL(bucket.getPublicUrl('').data.publicUrl);
    const historicalMedia = db.storage.from(legacyMediaBucket).getPublicUrl('').data.publicUrl;
    // Missing title/date metadata belongs to the source draft, not to the download filename.
    let previous = expected;
    if (expected && upload.sourceVersion && !sameVersion(upload.sourceVersion, expected.updatedAt)) {
      const target = upload.target === 'about' ? 'about' : 'articles/' + id;
      const { data, error } = await db
        .from('zhishi_revisions')
        .select('title,published_on')
        .eq('target', target)
        .eq('updated_at', upload.sourceVersion)
        .order('id', { ascending: false })
        .limit(1);
      if (error) throw new Error('内容历史读取失败，请检查数据库迁移。');
      if (data?.length)
        previous = { ...expected, title: data[0].title, date: data[0].published_on?.slice(0, 10) };
    }
    const article = await publishMarkdown(upload, {
      id,
      expected: previous,
      resolveMedia: undefined,
      mediaPorts: undefined,
      readDraft: async (path: string) => {
        const { data, error } = await drafts.download(path);
        if (error) throw new Error('未找到上传文件，请重新上传');
        return data;
      },
      isStoredMedia: (url: URL) =>
        isBucketMedia(url, publicMedia.href) || isBucketMedia(url, historicalMedia),
      uploadMedia: async (key: string, bytes: Buffer, type: string) => {
        const { error } = await bucket.upload(key, bytes, {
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
        const row: Record<string, string | number | null> = isAbout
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
              title: post.title,
              published_on: post.date,
              excerpt: post.excerpt,
              html: post.html,
              markdown,
              sections: null,
              reading_time: post.readingTime ?? Math.max(1, Math.round(markdown.length / 400)) + ' 分钟',
              updated_at: post.updatedAt,
            };
        let result;
        try {
          if (upload.expectedVersion) {
            result = await db
              .from(table)
              .update(row)
              .eq(isAbout ? 'id' : 'slug', isAbout ? 1 : id)
              .eq('updated_at', upload.expectedVersion)
              .select(isAbout ? 'id' : 'slug');
          } else
            result = await db
              .from(table)
              .insert(row)
              .select(isAbout ? 'id' : 'slug');
        } catch (error) {
          throw Object.assign(new Error('内容保存状态暂无法确认，请刷新后台后检查'), {
            commitUncertain: true,
            cause: error,
          });
        }
        if (result.error?.code === '23505' || (!result.error && !result.data?.length))
          throw new Conflict('内容已在其他窗口更新，请刷新后再上传');
        if (result.error) {
          console.error('publish', result.status);
          throw Object.assign(new Error('内容保存失败，请检查数据库并重试'), {
            commitUncertain: isUncertainCommit(result),
          });
        }
      },
    });
    return respond({
      href: upload.target === 'about' ? '/about' : '/articles/' + encodeURIComponent(id),
      title: article.title,
      mediaCount: article.mediaCount,
    });
  } catch (error) {
    if (error instanceof Conflict && upload.target === 'articles' && !upload.id) {
      const id = upload.operation ?? upload.path.split('/')[0];
      const existing = await editSnapshot('articles', id).catch(() => null);
      if (existing)
        return respond({ href: '/articles/' + id, title: existing.title, mediaCount: 0, replayed: true });
    }
    if (error instanceof Conflict) return respond({ error: error.message }, 409);
    const message =
      error instanceof Error &&
      /^(原稿|上传|未找到|图片|内容|Markdown|无法保存|每个文件|正文|文档)/.test(error.message)
        ? error.message
        : '发布失败，请检查 UTF-8 文件或稍后重试';
    return respond({ error: message }, 422);
  }
}

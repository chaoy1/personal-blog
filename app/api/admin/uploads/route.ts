import { requestContext, diagnose } from '@/lib/workload.mjs';
import { randomUUID } from 'node:crypto';
import { authorizeWrite, readSmallJson, respond, signUpload, type Upload } from '@/lib/admin-server';
import { database, draftsBucket, editSnapshot } from '@/lib/content';
import { validateUpload, sameVersion } from '@/lib/validation.mjs';
export async function POST(request: Request) {
  return requestContext('uploads.POST', () => handlePOST(request));
}
async function handlePOST(request: Request) {
  const denied = await authorizeWrite(request);
  if (denied) return denied;
  try {
    let input, body;
    try {
      body = await readSmallJson(request);
      input = validateUpload(body);
    } catch (error) {
      return respond(
        {
          error:
            error instanceof Error && /^(上传|请|文章|缺少|Markdown|编辑)/.test(error.message)
              ? error.message
              : '上传信息有误',
        },
        400,
      );
    }
    const db = database();
    if (!db) return respond({ error: '请先配置 Supabase 并运行建表脚本' }, 503);
    const previous = await editSnapshot(input.target, input.id);
    if (input.id && !previous) return respond({ error: '文章不存在，请刷新列表' }, 404);
    if (!sameVersion(previous?.updatedAt ?? null, input.expectedVersion))
      return respond({ error: '内容已在其他窗口更新，请刷新并核对最新原稿' }, 409);
    const target = input.target === 'about' ? 'about' : 'articles/' + input.id;
    if (body.sourceTarget && body.sourceTarget !== target && (input.id || input.target === 'about'))
      return respond({ error: '该原稿属于其他文章或页面，请核对更新目标。' }, 409);
    if (
      previous &&
      body.confirmOverwrite !== true &&
      (body.sourceTarget !== target ||
        typeof body.sourceVersion !== 'string' ||
        !sameVersion(previous.updatedAt, body.sourceVersion))
    ) {
      return respond(
        {
          code: 'CONFIRM_OVERWRITE',
          error: body.sourceVersion
            ? '原稿版本已过期。继续会覆盖较新的内容。'
            : '文件没有版本信息，无法判断是否为最新原稿。',
        },
        409,
      );
    }
    const path = randomUUID() + '/content.md';
    const { data, error } = await db.storage.from(draftsBucket).createSignedUploadUrl(path);
    if (error) {
      diagnose('sign', error);
      return respond({ error: '无法准备上传，请检查 Storage bucket 是否已创建' }, 503);
    }
    const upload: Upload = {
      ...input,
      target: input.target as 'articles' | 'about',
      path,
      expectedVersion: previous?.updatedAt ?? null,
    };
    return respond({ signedUrl: data.signedUrl, ticket: signUpload(upload) });
  } catch (error) {
    diagnose('prepare', error);
    return respond({ error: '无法准备上传，请检查 Supabase 配置' }, 503);
  }
}

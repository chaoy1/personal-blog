import { randomUUID } from 'node:crypto';
import { importMarkdown } from './markdown-import.mjs';
import { maxMarkdownBytes, readDraftSource, sameVersion } from './validation.mjs';

export function isUncertainCommit(result) {
  return !result.status || result.status >= 500 || !result.error?.code || result.error.code.startsWith('5');
}

async function cleanup(action, operation) {
  try {
    const result = await operation();
    if (result?.error) throw result.error;
  } catch (error) {
    console.error('Storage cleanup failed: ' + action);
  }
}

export async function publishMarkdown(
  upload,
  {
    id,
    expected,
    readDraft,
    uploadMedia,
    removeMedia,
    removeDraft,
    save,
    resolveMedia,
    mediaPorts,
    isStoredMedia,
  },
) {
  const blob = await readDraft(upload.path);
  if (blob.size !== upload.size || blob.size > maxMarkdownBytes || !blob.size)
    throw new Error('上传文件大小不匹配，请重新选择文件');
  const draft = readDraftSource(new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer()));
  const target = upload.target === 'about' ? 'about' : 'articles/' + upload.id;
  if (draft.target && (upload.id || upload.target === 'about') && draft.target !== target)
    throw new Error('原稿属于其他文章或页面，请核对更新目标。');
  if (draft.version && !sameVersion(draft.version, upload.sourceVersion))
    throw new Error('原稿版本与上传凭证不符，请重新选择文件。');
  const source = draft.source;
  const prefix = randomUUID();
  const keys = [];
  let article;
  try {
    const storeMedia = async (name, bytes, type) => {
      const key = prefix + '/' + name;
      const url = await uploadMedia(key, bytes, type);
      keys.push(key);
      return url;
    };
    const result = await importMarkdown(source, {
      filename: upload.sourceVersion && expected?.title ? expected.title + '.md' : upload.filename,
      id,
      storeMedia,
      previous: expected,
      resolveMedia,
      mediaPorts,
      isStoredMedia,
    });
    const excess = Buffer.byteLength(result.markdown, 'utf8') - maxMarkdownBytes;
    if (excess > 0) throw new Error('图片地址替换后原稿超过 50 MiB，请至少缩减 ' + excess + ' 字节再发布');
    article = result.article;
    await save(article, result.markdown);
  } catch (error) {
    if (keys.length && !error?.commitUncertain) await cleanup('media rollback', () => removeMedia(keys));
    throw error;
  }
  // A cleanup failure must never roll back committed media.
  await cleanup('staged Markdown', () => removeDraft(upload.path));
  return article;
}

import { deadline, diagnose } from './workload.mjs';
import { randomUUID } from 'node:crypto';
import { importMarkdown } from './markdown-import.mjs';
import { maxMarkdownBytes, readDraftSource, sameVersion } from './validation.mjs';

export class InvalidDraft extends Error {}

export function isUncertainCommit(result) {
  // The project's BEFORE STATEMENT trigger explicitly rejected this write.
  // Other lock errors and transport failures do not establish that outcome.
  if (
    result.status >= 400 &&
    result.error?.code === '55P03' &&
    result.error.message === 'Content maintenance in progress'
  )
    return false;
  return (
    !result.status ||
    result.status >= 500 ||
    typeof result.error?.code !== 'string' ||
    !/^\w{5}$/.test(result.error.code) ||
    result.error.code.startsWith('5')
  );
}

async function cleanup(action, operation) {
  try {
    const result = await operation();
    if (result?.error) throw result.error;
  } catch (error) {
    diagnose('cleanup failed: ' + action, error);
  }
}

async function decodeSource(blob) {
  // Keep the BOM as source data. Markdown ignores it while parsing.
  const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });
  const chunks = [];
  for await (const part of blob.stream()) {
    deadline()?.throwIfAborted();
    chunks.push(decoder.decode(part, { stream: true }));
  }
  chunks.push(decoder.decode());
  return chunks.join('');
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
  let blob = await readDraft(upload.path);
  if (blob.size !== upload.size || blob.size > maxMarkdownBytes || !blob.size)
    throw new InvalidDraft('上传文件大小不匹配，请再次提交以重新上传');
  const draft = readDraftSource(await decodeSource(blob));
  blob = null;
  deadline()?.throwIfAborted();
  const target = upload.target === 'about' ? 'about' : 'articles/' + upload.id;
  if (draft.target && (upload.id || upload.target === 'about') && draft.target !== target)
    throw new Error('原稿属于其他文章或页面，请核对更新目标。');
  if (draft.version && !sameVersion(draft.version, upload.sourceVersion))
    throw new Error('原稿版本与上传凭证不符，请重新选择文件。');
  const source = draft.source;
  const prefix = randomUUID();
  const keys = [];
  let article,
    writing = false;
  try {
    const storeMedia = async (name, bytes, type, signal) => {
      const key = prefix + '/' + name;
      const url = await uploadMedia(key, bytes, type, signal);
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
    deadline()?.throwIfAborted();
    writing = true;
    await save(article, result.markdown);
  } catch (error) {
    // Once a write begins, an unexpected exception cannot prove a rollback is safe.
    if (keys.length && (!writing || error?.commitUncertain === false))
      await cleanup('media rollback', () => removeMedia(keys));
    else if (keys.length) diagnose('media-review', error, { prefix, count: keys.length });
    throw error;
  }
  // A cleanup failure must never roll back committed media.
  await cleanup('staged Markdown', () => removeDraft(upload.path));
  return article;
}

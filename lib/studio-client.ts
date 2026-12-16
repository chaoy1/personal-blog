import { readDraftSource, maxMarkdownBytes } from './validation.mjs';
export async function request<T>(url: string, body?: object, method = 'POST'): Promise<T> {
  const response = await fetch(
    url,
    body
      ? {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : { method },
  );
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw Object.assign(new Error(data?.error ?? '请求失败，请稍后重试。'), { code: data?.code });
  return data;
}

// Retain only a digest and a random operation id, never the draft or signed URL.
const pending = new Map<string, string>();
export async function publicationOperation(file: File) {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const key =
    'zhishi:pending:' + Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
  let id = pending.get(key);
  try {
    id = localStorage.getItem(key) ?? id;
  } catch {}
  id ??= crypto.randomUUID();
  pending.set(key, id);
  try {
    localStorage.setItem(key, id);
  } catch {}
  return {
    id,
    complete() {
      pending.delete(key);
      try {
        if (localStorage.getItem(key) === id) localStorage.removeItem(key);
      } catch {}
    },
  };
}

export async function uploadDraft(
  file: File,
  target: 'articles' | 'about',
  id: string | undefined,
  expectedVersion: string | null,
  operation?: string,
) {
  const draft = readDraftSource(await file.text());
  // Keep the metadata on the staged file for the server to verify unless the bucket
  // size limit requires sending it separately in the signed upload request.
  const content = file.size > maxMarkdownBytes && draft.target ? new Blob([draft.source]) : file;
  if (!content.size || content.size > maxMarkdownBytes) throw new Error('原稿内容须为 1 字节至 50 MiB。');
  const prepare = (confirmOverwrite = false) =>
    request<{ signedUrl: string; ticket: string }>('/api/admin/uploads', {
      filename: file.name,
      size: content.size,
      target,
      id,
      expectedVersion,
      operation,
      sourceTarget: draft.target,
      sourceVersion: draft.version,
      confirmOverwrite,
    });
  const upload = await prepare().catch((error) => {
    if (error?.code !== 'CONFIRM_OVERWRITE') throw error;
    if (!window.confirm(error.message + '\n确认用所选文件覆盖当前内容？取消后可下载最新原稿核对。'))
      throw new Error('已取消覆盖，当前内容未更改。');
    return prepare(true);
  });
  const response = await fetch(upload.signedUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/markdown', 'Cache-Control': 'max-age=0' },
    body: content,
  });
  if (!response.ok) throw new Error('Markdown 文件上传失败，请检查存储容量并重试。');
  return upload.ticket;
}

import { readDraftSource, maxMarkdownBytes, validVersion, validInventory } from './validation.mjs';
export type PublishResult = { updatedAt: string; href: string; title: string; mediaCount: number } & (
  { replayed: false } | { replayed: true; archived: boolean; edited: boolean }
);
function validResponse(url: string, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
  const stamp = validVersion;
  const text = (v: unknown) => typeof v === 'string' && !!v.trim();
  switch (url.split('?')[0]) {
    case '/api/admin/publish':
      return (
        text(data.title) &&
        stamp(data.updatedAt) &&
        typeof data.href === 'string' &&
        /^\/(?:about|articles\/[a-z0-9-]+)$/.test(data.href) &&
        count(data.mediaCount) &&
        (data.replayed === false ||
          (data.replayed === true && typeof data.archived === 'boolean' && typeof data.edited === 'boolean'))
      );
    case '/api/admin/uploads':
      return text(data.ticket) && text(data.signedUrl);
    case '/api/admin/inventory':
      return validInventory(data, new URLSearchParams(url.split('?')[1]));
    case '/api/admin/restore':
      return stamp(data.updatedAt) && text(data.title) && text(data.target) && count(data.revision);
    case '/api/admin/posts/status':
      return text(data.id) && stamp(data.updatedAt) && (data.archivedAt === null || stamp(data.archivedAt));
    case '/api/admin/markdown':
      return (
        Array.isArray(data.items) &&
        typeof data.more === 'boolean' &&
        (!data.more || data.items.length > 0) &&
        data.items.every(
          (item) => item && count(item.id) && item.id > 0 && text(item.title) && stamp(item.updated_at),
        )
      );
    case '/api/admin/session':
      return data.ok === true;
    default:
      return false;
  }
}
export async function request<T>(url: string, body?: object, method = 'POST'): Promise<T> {
  const signal = AbortSignal.timeout(
    ['/api/admin/publish', '/api/admin/restore'].includes(url) ? 150000 : method === 'GET' ? 45000 : 90000,
  );
  const timeout = () =>
    new Error(method === 'GET' ? '读取超时，请重试。' : '操作超时，结果尚未确认，请刷新核对后再操作。');
  const response = await fetch(
    url,
    body
      ? {
          method,
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : { method, signal },
  ).catch((error) => {
    if (signal.aborted) throw timeout();
    throw error;
  });
  const data = await response.json().catch(() => {
    if (signal.aborted) throw timeout();
    return null;
  });
  if (!response.ok)
    throw Object.assign(new Error(data?.error ?? '请求失败，请稍后重试。'), { code: data?.code });
  if (!response.headers.get('content-type')?.includes('application/json') || !validResponse(url, data)) {
    throw new Error(
      method === 'GET'
        ? '返回的数据不完整，请重新读取。'
        : '返回数据不完整，操作结果尚未确认，请先核对清单。',
    );
  }
  return data;
}

// Retain only a digest and a random operation id, never the draft or signed URL.
const pending = new Map<string, string>();
const completedPrefix = 'zhishi:completed:';
const receiptLifetime = 86400000;
const receiptLimit = 500;
// A confirmed publication still needs a receipt if the browser refuses storage writes.
const volatileReceipts = new Map<string, Receipt>();
type Receipt = { id: string; until: number };
function readReceipt(key: string): Receipt | null {
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw);
    if (typeof value?.id === 'string' && value.id && Number.isFinite(value.until) && value.until > Date.now())
      return value;
  } catch {
    /* Discard unreadable completion records only. */
  }
  if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
  return null;
}

export function pruneReceipts() {
  for (const [key, record] of volatileReceipts) {
    if (record.until <= Date.now() || volatileReceipts.size > receiptLimit) volatileReceipts.delete(key);
  }
  try {
    const live = [];
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(completedPrefix)) continue;
      const record = readReceipt(key);
      if (record) live.push({ key, until: record.until, id: record.id });
    }
    // Pending operations never participate in eviction.
    for (const item of live.sort((a, b) => b.until - a.until).slice(receiptLimit)) {
      const current = readReceipt(item.key);
      if (current?.id === item.id && current.until === item.until) localStorage.removeItem(item.key);
    }
  } catch {
    /* Storage may be unavailable in private browsing. */
  }
}
export class PublicationPrompt extends Error {
  constructor(
    message: string,
    readonly key: string,
    readonly id: string,
    readonly until?: number,
  ) {
    super(message);
  }
}
export type PublicationOperation = { id: string; verifyOnly: boolean; complete: () => void };
export async function publicationOperation(
  file: File,
  prompt: PublicationPrompt | null,
  choice?: 'resume' | 'new',
): Promise<PublicationOperation> {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const hex = (buffer: ArrayBuffer) =>
    Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
  // A filename may supply the article title. Never silently replay a differently named file.
  const legacyKey = 'zhishi:pending:' + hex(bytes);
  const key =
    legacyKey + ':' + hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(file.name)));
  const completedKey = key.replace('zhishi:pending:', completedPrefix);
  const acquire = () => {
    let id: string | null = null,
      old: string | null = null,
      completed: Receipt | null = null;
    try {
      id = localStorage.getItem(key) ?? pending.get(key) ?? null;
      old = localStorage.getItem(legacyKey);
      completed = readReceipt(completedKey);
    } catch {
      id = pending.get(key) ?? null;
    }
    const fallback = volatileReceipts.get(completedKey);
    if (fallback && fallback.until > Date.now() && (!completed || fallback.until >= completed.until)) {
      completed = fallback;
      // Only a locally failed receipt write leaves a marker we can ignore.
      // An independent tab's pending retry still needs to read the latest state.
      if (id === fallback.id) id = null;
    }
    const prior = old || completed?.id;
    const until = old ? undefined : completed?.until;
    if (choice || prompt) {
      if (
        !choice ||
        !prompt ||
        prompt.key !== key ||
        id ||
        !prior ||
        prompt.id !== prior ||
        prompt.until !== until
      )
        throw new Error('原发布记录已变化或过期，请取消并重新选择文件，核对清单后再操作。');
    } else if (!id && prior) {
      throw new PublicationPrompt(
        old
          ? '旧版后台有一份内容相同的待确认稿件。请核对清单后选择操作。'
          : '最近 24 小时已发布同名同内容的文件。请核对原记录或明确选择新建。',
        key,
        prior,
        until,
      );
    }
    const verifyOnly = choice === 'resume';
    const operationId = verifyOnly ? prompt!.id : id || crypto.randomUUID();
    if (!verifyOnly) {
      try {
        // Explicitly abandoning a confirmed operation must also retire its leftover
        // pending marker, even when quota prevents writing the replacement.
        if (choice === 'new') {
          const source = old ? legacyKey : key;
          if (localStorage.getItem(source) === prior) localStorage.removeItem(source);
        }
        localStorage.setItem(key, operationId);
        pending.delete(key);
      } catch {
        // Reads can still work when the storage quota prevents writes.
        pending.set(key, operationId);
      }
    }
    return {
      id: operationId,
      verifyOnly,
      complete() {
        const memoryOnly = pending.get(key) === operationId;
        if (memoryOnly) pending.delete(key);
        const receipt = { id: operationId, until: Date.now() + receiptLifetime };
        try {
          // A stale tab must never overwrite a later operation's receipt.
          if (verifyOnly) {
            if (!old || localStorage.getItem(legacyKey) !== old || localStorage.getItem(key)) return;
          } else if (localStorage.getItem(key) !== operationId) {
            if (memoryOnly) volatileReceipts.set(completedKey, receipt);
            return;
          }
          localStorage.setItem(completedKey, JSON.stringify(receipt));
          volatileReceipts.delete(completedKey);
          const source = verifyOnly ? legacyKey : key;
          if (localStorage.getItem(source) === operationId) localStorage.removeItem(source);
        } catch {
          volatileReceipts.delete(completedKey);
          volatileReceipts.set(completedKey, receipt);
        } finally {
          pruneReceipts();
        }
      },
    };
  };
  return navigator.locks ? navigator.locks.request(key, acquire) : acquire();
}

export async function uploadDraft(
  file: File,
  target: 'articles' | 'about',
  id: string | undefined,
  expectedVersion: string | null,
  operation?: string,
) {
  const bytes = await file.arrayBuffer();
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error('请将原稿另存为 UTF-8 后重试。');
  }
  const draft = readDraftSource(text);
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
  const signal = AbortSignal.timeout(600000);
  const response = await fetch(upload.signedUrl, {
    signal,
    method: 'PUT',
    headers: { 'Content-Type': 'text/markdown', 'Cache-Control': 'max-age=0' },
    body: content,
  }).catch((error) => {
    if (signal.aborted) throw new Error('原稿上传超时，请检查网络后重试。');
    throw error;
  });
  if (!response.ok) throw new Error('Markdown 文件上传失败，请检查存储容量并重试。');
  return upload.ticket;
}

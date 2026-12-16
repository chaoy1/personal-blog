import 'server-only';
import { cookies } from 'next/headers';
import { database } from './content';
import { createHash, createHmac } from 'node:crypto';
import { validatePublish } from './validation.mjs';
import { cookieName, isSameOrigin, verifyPassword, verifySession } from './auth.mjs';

const localRevocations = new Map<string, number>();
export async function checkSession(revoke = false, issued?: string) {
  const token = issued ?? (await cookies()).get(cookieName)?.value ?? '';
  if (!verifySession(token, process.env.ADMIN_PASSWORD ?? '')) return false;
  const hash = createHash('sha256').update(token).digest('hex');
  const db = database();
  if (!db) {
    for (const [key, expiry] of localRevocations) if (expiry <= Date.now()) localRevocations.delete(key);
    if (revoke) localRevocations.set(hash, Date.now() + 28800000);
    return !localRevocations.has(hash);
  }
  const { data, error } = await db.rpc('zhishi_session', { p_hash: hash, p_revoke: revoke });
  if (error || typeof data !== 'boolean') throw new Error('会话服务暂不可用，请检查迁移');
  return data;
}
export async function isAdmin() {
  try {
    return await checkSession();
  } catch {
    console.error('Session check unavailable');
    return false;
  }
}
export function respond(body: object, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
export async function authorizeWrite(request: Request) {
  if (!isSameOrigin(request)) return respond({ error: '请求来源不正确' }, 403);
  if (!(await isAdmin())) return respond({ error: '请重新登录后台' }, 401);
  return null;
}
export async function readSmallJson(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('缺少请求内容');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '',
    bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 8192) throw new Error('请求过大');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export type Upload = {
  filename: string;
  size: number;
  target: 'articles' | 'about';
  id: string | null;
  path: string;
  operation?: string | null;
  expectedVersion: string | null;
  sourceVersion?: string | null;
};
function mac(payload: string) {
  return createHmac('sha256', process.env.ADMIN_PASSWORD!)
    .update('zhishi-upload-v1.' + payload)
    .digest('base64url');
}
export function signUpload(upload: Upload) {
  const payload = Buffer.from(JSON.stringify({ upload, exp: Date.now() + 30 * 60_000 })).toString(
    'base64url',
  );
  return payload + '.' + mac(payload);
}
export function readUpload(ticket: unknown): Upload {
  if (typeof ticket !== 'string' || ticket.length > 4096) throw new Error('无效的上传凭证');
  const [payload, signature, extra] = ticket.split('.');
  if (!payload || !signature || extra !== undefined || !verifyPassword(signature, mac(payload)))
    throw new Error('无效的上传凭证');
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (!Number.isFinite(data.exp) || data.exp <= Date.now()) throw new Error('上传凭证已过期，请重新上传');
  return validatePublish(data.upload) as Upload;
}

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
export const cookieName = 'zhishi_admin';
const lifetime = 8 * 3600;
const digest = (value) => createHmac('sha256', 'zhishi-password-check').update(String(value)).digest();
export function verifyPassword(actual, expected) {
  return (
    typeof actual === 'string' &&
    typeof expected === 'string' &&
    expected.length > 0 &&
    timingSafeEqual(digest(actual), digest(expected))
  );
}
function signature(payload, password) {
  return createHmac('sha256', password)
    .update('zhishi-session-v1.' + payload)
    .digest('base64url');
}
export function createSession(password, now = Math.floor(Date.now() / 1000)) {
  if (!password) throw new Error('未配置管理员密码');
  const payload = Buffer.from(
    JSON.stringify({ exp: now + lifetime, nonce: randomBytes(24).toString('hex') }),
  ).toString('base64url');
  return payload + '.' + signature(payload, password);
}
export function verifySession(token, password, now = Math.floor(Date.now() / 1000)) {
  if (!token || !password || token.length > 1024) return false;
  try {
    const [payload, mac, ...extra] = token.split('.');
    if (extra.length || !payload || !mac || !verifyPassword(mac, signature(payload, password))) return false;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return Number.isFinite(data.exp) && data.exp > now && data.exp <= now + lifetime;
  } catch {
    return false;
  }
}
export function isSameOrigin(request) {
  try {
    const origin = new URL(request.headers.get('origin'));
    const url = new URL(request.url);
    const host = request.headers.get('host') || url.host;
    const protocol = request.headers.get('x-forwarded-proto') || url.protocol.slice(0, -1);
    return ['http', 'https'].includes(protocol) && origin.protocol === protocol + ':' && origin.host === host;
  } catch {
    return false;
  }
}

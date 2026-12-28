import { createHmac } from 'node:crypto';
import { verifyPassword } from './auth.mjs';

// Bind existing sessions and upload tickets to the current login configuration.
export function adminKey(purpose, env = process.env) {
  const root = env.ADMIN_SIGNING_KEY;
  if (
    !env.ADMIN_PASSWORD ||
    !root ||
    !/^[a-f0-9]{64}$/i.test(root) ||
    [env.ADMIN_PASSWORD, env.ARCHIVE_KEY, env.SUPABASE_SERVICE_ROLE_KEY].some(
      (value) => value?.toLowerCase() === root.toLowerCase(),
    )
  )
    throw Error('请单独配置 ADMIN_SIGNING_KEY');
  const context =
    purpose === 'limit' ? [purpose] : [purpose, env.ADMIN_PASSWORD, env.ADMIN_TOTP_SECRET ?? ''];
  return createHmac('sha256', Buffer.from(root, 'hex'))
    .update('zhishi-v2:' + JSON.stringify(context))
    .digest('hex');
}

// 160-bit Base32 authenticator secret, SHA-1, six digits, 30-second steps.
export function otpStep(secret, code, now = Date.now()) {
  const key = secret.toUpperCase();
  if (!/^[A-Z2-7]{32}$/.test(key)) throw Error('ADMIN_TOTP_SECRET 配置无效');
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = Array.from(key, (c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const bytes = Buffer.from(bits.match(/.{8}/g).map((s) => parseInt(s, 2)));
  const current = Math.floor(now / 30000);
  let matched = null;
  for (const step of [current - 1, current, current + 1]) {
    if (step < 0) continue;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const mac = createHmac('sha1', bytes).update(counter).digest();
    const value = (mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000;
    if (verifyPassword(code, String(value).padStart(6, '0'))) matched = step;
  }
  return matched;
}

import 'server-only';
import { createHmac } from 'node:crypto';
import { database } from './content';
const localAttempts = new Map<string, { start: number; count: number }>();
export async function allowLogin(request: Request) {
  const ip =
    process.env.VERCEL === '1'
      ? (request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-forwarded-for') || 'unknown')
          .split(',')[0]
          .trim()
      : 'local';
  const key = createHmac('sha256', process.env.ADMIN_PASSWORD!)
    .update('login:' + ip)
    .digest('hex');
  const db = database();
  if (db) {
    const { data, error } = await db.rpc('zhishi_check_login_limit', { p_key: key });
    if (error || typeof data !== 'boolean') throw new Error('登录次数校验暂不可用');
    return data;
  }
  const now = Date.now();
  for (const [key, value] of localAttempts) if (now - value.start >= 600_000) localAttempts.delete(key);
  const entry = localAttempts.get(key) ?? { start: now, count: 0 };
  entry.count++;
  localAttempts.set(key, entry);
  return entry.count <= 10;
}

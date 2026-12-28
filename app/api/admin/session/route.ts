import { requestContext, diagnose } from '@/lib/workload.mjs';
import { adminKey, otpStep } from '@/lib/admin-keys.mjs';
import { database } from '@/lib/content';
import { allowLogin } from '@/lib/login-rate-limit';
import { cookies } from 'next/headers';
import { cookieName, createSession, isSameOrigin, verifyPassword } from '@/lib/auth.mjs';
import { checkSession, readSmallJson, respond } from '@/lib/admin-server';
function options(request: Request) {
  return {
    httpOnly: true,
    secure:
      process.env.VERCEL === '1' ||
      new URL(request.url).protocol === 'https:' ||
      request.headers.get('x-forwarded-proto') === 'https',
    sameSite: 'strict' as const,
    path: '/',
  };
}
export async function POST(request: Request) {
  return requestContext('session.POST', () => handlePOST(request));
}
async function handlePOST(request: Request) {
  if (!isSameOrigin(request)) return respond({ error: '请求来源不正确' }, 403);
  const expected = process.env.ADMIN_PASSWORD;
  if (expected && !process.env.ADMIN_SIGNING_KEY)
    return respond({ error: '请先配置后台签名密钥 ADMIN_SIGNING_KEY' }, 503);
  if (!expected) return respond({ error: '请先配置后台密码 ADMIN_PASSWORD' }, 503);
  try {
    if (!(await allowLogin(request)))
      return Response.json(
        { error: '登录尝试过多，请在 10 分钟后重试' },
        { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': '600' } },
      );
  } catch (error) {
    diagnose('limiter', error);
    return respond({ error: '登录暂不可用，请稍后重试' }, 503);
  }
  const data = await readSmallJson(request).catch(() => null);
  const secret = process.env.ADMIN_TOTP_SECRET;
  const invalid = () => respond({ error: secret ? '密码或动态验证码不正确' : '密码不正确' }, 401);
  if (!verifyPassword(data?.password, expected)) return invalid();
  let token;
  try {
    if (secret) {
      const step = otpStep(secret, data?.otp);
      if (step === null) return invalid();
      const db = database();
      if (!db) throw Error('需要持久化动态验证码状态');
      const result = await db.rpc('zhishi_consume_totp', { p_step: step });
      if (result.error) throw result.error;
      if (typeof result.data !== 'boolean') throw Error('验证码确认失败');
      if (!result.data) return invalid();
    }
    token = createSession(adminKey('session'));
    if (!(await checkSession(false, token))) throw new Error();
  } catch (error) {
    diagnose('session', error);
    return respond({ error: '会话服务暂不可用，请检查管理功能迁移' }, 503);
  }
  (await cookies()).set(cookieName, token, { ...options(request), maxAge: 8 * 3600 });
  return respond({ ok: true });
}
export async function DELETE(request: Request) {
  return requestContext('session.DELETE', () => handleDELETE(request));
}
async function handleDELETE(request: Request) {
  if (!isSameOrigin(request)) return respond({ error: '请求来源不正确' }, 403);
  try {
    await checkSession(true);
  } catch (error) {
    diagnose('session', error);
    return respond({ error: '会话撤销失败，请稍后重试' }, 503);
  }
  (await cookies()).set(cookieName, '', { ...options(request), maxAge: 0 });
  return respond({ ok: true });
}

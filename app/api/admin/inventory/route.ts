import { isAdmin, respond } from '@/lib/admin-server';
import { inventory } from '@/lib/content';
export async function GET(request: Request) {
  if (!(await isAdmin())) return respond({ error: '请登录后台' }, 401);
  try {
    return respond(await inventory(new URL(request.url).searchParams));
  } catch (error) {
    console.error('Read admin inventory');
    return respond({ error: '暂时无法读取内容清单，请稍后重试。' }, 503);
  }
}

import { allowLogin } from '@/lib/login-rate-limit';
import { cookies } from 'next/headers';
import { cookieName, createSession, isSameOrigin, verifyPassword } from '@/lib/auth.mjs';
import { readSmallJson, respond } from '@/lib/admin-server';
function options(request:Request){
 return {httpOnly:true,secure:process.env.VERCEL==='1'||new URL(request.url).protocol==='https:'||request.headers.get('x-forwarded-proto')==='https',sameSite:'strict' as const,path:'/'};
}
export async function POST(request:Request) {
 if(!isSameOrigin(request)) return respond({error:'请求来源不正确'},403);
 const expected=process.env.ADMIN_PASSWORD;
 if(!expected) return respond({error:'请先配置后台密码 ADMIN_PASSWORD'},503);
 try {
  if(!(await allowLogin(request)))return Response.json({error:'登录尝试过多，请在 10 分钟后重试'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':'600'}});
 } catch(error) {console.error('login limiter',error);return respond({error:'登录暂不可用，请稍后重试'},503);}
 const data=await readSmallJson(request).catch(()=>null);
 if(!verifyPassword(data?.password,expected)) return respond({error:'密码不正确'},401);
 (await cookies()).set(cookieName,createSession(expected),{...options(request),maxAge:8*3600});
 return respond({ok:true});
}
export async function DELETE(request:Request) {
 if(!isSameOrigin(request)) return respond({error:'请求来源不正确'},403);
 (await cookies()).set(cookieName,'',{...options(request),maxAge:0});
 return respond({ok:true});
}

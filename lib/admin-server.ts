import 'server-only';
import { cookies } from 'next/headers';
import { createHmac } from 'node:crypto';
import { validatePublish } from './validation.mjs';
import { cookieName, isSameOrigin, verifyPassword, verifySession } from './auth.mjs';

export async function isAdmin() {
 return verifySession((await cookies()).get(cookieName)?.value ?? '',process.env.ADMIN_PASSWORD ?? '');
}
export function respond(body:object,status=200) {
 return Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
}
export async function authorizeWrite(request:Request) {
 if (!isSameOrigin(request)) return respond({error:'请求来源不正确'},403);
 if (!(await isAdmin())) return respond({error:'请重新登录后台'},401);
 return null;
}
export async function readSmallJson(request:Request) {
 const reader=request.body?.getReader();
 if (!reader) throw new Error('缺少请求内容');
 const decoder=new TextDecoder('utf-8',{fatal:true});
 let text='',bytes=0;
 try {
  for(;;) {
   const {done,value}=await reader.read();
   if(done) break;
   bytes+=value.byteLength;
   if(bytes>8192) throw new Error('请求过大');
   text+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(text+decoder.decode());
 } finally { await reader.cancel().catch(()=>{}); }
}
export type Upload={filename:string;size:number;target:'articles'|'about';id:string|null;path:string;expectedVersion:string|null};
function mac(payload:string) {
 return createHmac('sha256',process.env.ADMIN_PASSWORD!).update('zhishi-upload-v1.'+payload).digest('base64url');
}
export function signUpload(upload:Upload) {
 const payload=Buffer.from(JSON.stringify({upload,exp:Date.now()+30*60_000})).toString('base64url');
 return payload+'.'+mac(payload);
}
export function readUpload(ticket:unknown):Upload {
 if (typeof ticket!=='string'||ticket.length>4096) throw new Error('无效的上传凭证');
 const [payload,signature,extra]=ticket.split('.');
 if(!payload||!signature||extra!==undefined||!verifyPassword(signature,mac(payload))) throw new Error('无效的上传凭证');
 const data=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
 if(!Number.isFinite(data.exp)||data.exp<=Date.now()) throw new Error('上传凭证已过期，请重新上传');
 return validatePublish(data.upload) as Upload;
}

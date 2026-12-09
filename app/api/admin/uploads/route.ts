import { randomUUID } from 'node:crypto';
import { authorizeWrite, readSmallJson, respond, signUpload, type Upload } from '@/lib/admin-server';
import { database, draftsBucket, getPost, getProfile } from '@/lib/content';
import { validateUpload } from '@/lib/validation.mjs';
export async function POST(request:Request) {
 const denied=await authorizeWrite(request);if(denied)return denied;
 try {
  let input;
  try { input=validateUpload(await readSmallJson(request)); }
  catch(error) { return respond({error:error instanceof Error?error.message:'上传信息有误'},400); }
  const db=database();if(!db)return respond({error:'请先配置 Supabase 并运行建表脚本'},503);
  const previous=input.target==='about'?await getProfile():input.id?await getPost(input.id,true):null;
  if(input.id&&!previous)return respond({error:'文章不存在，请刷新列表'},404);
  const path=randomUUID()+'/content.md';
  const {data,error}=await db.storage.from(draftsBucket).createSignedUploadUrl(path);
  if(error) { console.error('create upload URL',error);return respond({error:'无法准备上传，请检查 Storage bucket 是否已创建'},503); }
  const upload:Upload={...input,target:input.target as 'articles'|'about',path,expectedVersion:previous?.updatedAt ?? null};
  return respond({signedUrl:data.signedUrl,ticket:signUpload(upload)});
 }catch(error){console.error('Prepare Markdown upload',error);return respond({error:'无法准备上传，请检查 Supabase 配置'},503);}
}

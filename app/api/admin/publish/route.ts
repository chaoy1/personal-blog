import { isBucketMedia } from '@/lib/media.mjs';
import { authorizeWrite, readSmallJson, readUpload, respond } from '@/lib/admin-server';
import { database, draftsBucket, mediaBucket, legacyMediaBucket, getPost, getProfile } from '@/lib/content';
import { publishMarkdown, isUncertainCommit } from '@/lib/publish-markdown.mjs';
export const runtime='nodejs';
export const maxDuration=120;
class Conflict extends Error {}
export async function POST(request:Request) {
 const denied=await authorizeWrite(request);if(denied)return denied;
 let upload;
 try { upload=readUpload((await readSmallJson(request)).ticket); }
 catch(error){return respond({error:error instanceof Error?error.message:'无效上传'},400);}
 const db=database();if(!db)return respond({error:'请先配置 Supabase'},503);
 const bucket=db.storage.from(mediaBucket);
 const drafts=db.storage.from(draftsBucket);
 try {
  const expected=upload.target==='about'?await getProfile():upload.id?await getPost(upload.id,true):null;
  if((expected?.updatedAt??null)!==upload.expectedVersion) throw new Conflict('内容已在其他窗口更新，请刷新后再上传');
  const id=upload.id ?? upload.path.split('/')[0];
  const publicMedia=new URL(bucket.getPublicUrl('').data.publicUrl);
  const historicalMedia=db.storage.from(legacyMediaBucket).getPublicUrl('').data.publicUrl;
  const article=await publishMarkdown(upload,{
   id,expected,resolveMedia:undefined,mediaPorts:undefined,
   readDraft:async(path:string)=>{const {data,error}=await drafts.download(path);if(error)throw new Error('未找到上传文件，请重新上传');return data;},
   isStoredMedia:(url:URL)=>isBucketMedia(url,publicMedia.href)||isBucketMedia(url,historicalMedia),
   uploadMedia:async(key:string,bytes:Buffer,type:string)=>{
    const {error}=await bucket.upload(key,bytes,{contentType:type,cacheControl:'31536000',upsert:false});
    if(error)throw new Error('图片保存失败，请重试');
    return bucket.getPublicUrl(key).data.publicUrl;
   },
   removeMedia:(keys:string[])=>bucket.remove(keys),
   removeDraft:(key:string)=>drafts.remove([key]),
   save:async(post:{title:string;date:string;excerpt:string;html:string;updatedAt:string},markdown:string)=>{
    const isAbout=upload.target==='about';
    const table=isAbout?'zhishi_profile':'zhishi_posts';
    const row: Record<string, string | number | null> = isAbout?{id:1,title:post.title,excerpt:post.excerpt,html:post.html,markdown,updated_at:post.updatedAt}:
     {slug:id,title:post.title,published_on:post.date,excerpt:post.excerpt,html:post.html,markdown,sections:null,reading_time:null,updated_at:post.updatedAt};
    let result;
    try {
    if(upload.expectedVersion){
     result=await db.from(table).update(row).eq(isAbout?'id':'slug',isAbout?1:id).eq('updated_at',upload.expectedVersion).select(isAbout?'id':'slug');
    }else result=await db.from(table).insert(row).select(isAbout?'id':'slug');
    } catch(error) {throw Object.assign(new Error('内容保存状态暂无法确认，请刷新后台后检查'),{commitUncertain:true,cause:error});}
    if(result.error?.code==='23505'||(!result.error&&!result.data?.length))throw new Conflict('内容已在其他窗口更新，请刷新后再上传');
    if(result.error){console.error('publish',result.error);throw Object.assign(new Error('内容保存失败，请检查数据库并重试'),{commitUncertain:isUncertainCommit(result)});}
   },
  });
  return respond({href:upload.target==='about'?'/about':'/articles/'+encodeURIComponent(id),title:article.title,mediaCount:article.mediaCount});
 }catch(error){
  if(error instanceof Conflict)return respond({error:error.message},409);
  console.error('Markdown publish',error);
  return respond({error:error instanceof Error?error.message:'发布失败，请重试'},422);
 }
}

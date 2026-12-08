import { randomUUID } from 'node:crypto';
import { importMarkdown } from './markdown-import.mjs';
import { maxMarkdownBytes } from './validation.mjs';

export function isUncertainCommit(result) {
 return !result.status || result.status>=500 || !result.error?.code || result.error.code.startsWith('5');
}

async function cleanup(action,operation) {
 try { const result=await operation();if(result?.error)throw result.error; }
 catch(error) {console.error('Storage cleanup failed: '+action,error);}
}

export async function publishMarkdown(upload, {id,expected,readDraft,uploadMedia,removeMedia,removeDraft,save,resolveMedia,mediaPorts,isStoredMedia}) {
 const blob=await readDraft(upload.path);
 if(blob.size!==upload.size || blob.size>maxMarkdownBytes || !blob.size) throw new Error('上传文件大小不匹配，请重新选择文件');
 const source=new TextDecoder('utf-8',{fatal:true}).decode(await blob.arrayBuffer());
 const prefix=randomUUID();
 const keys=[];
 let article;
 try {
  const storeMedia=async (name, bytes, type)=>{
   const key=prefix+'/'+name;
   const url=await uploadMedia(key,bytes,type);
   keys.push(key);
   return url;
  };
  const result=await importMarkdown(source,{filename:upload.filename,id,storeMedia,previous:expected,resolveMedia,mediaPorts,isStoredMedia});
  article=result.article;
  await save(article,result.markdown);
 } catch(error) {
  if(keys.length && !error?.commitUncertain) await cleanup('media rollback',()=>removeMedia(keys));
  throw error;
 }
 // A cleanup failure must never roll back committed media.
 await cleanup('staged Markdown',()=>removeDraft(upload.path));
 return article;
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publishMarkdown } from '../lib/publish-markdown.mjs';
const source='---\ntitle: 「新文章」\ndate: 2026-12-08\n---\n\n# 「新文章」\n\n## 小节\n\n**正文**\n\n<script>bad()</script>';
const upload={filename:'文章.md',size:Buffer.byteLength(source),target:'articles',path:'unique/content.md',id:null};
function ports(options={}) {
 const calls=[];
 return {calls,readDraft:async()=>new Blob([options.source??source]), uploadMedia:async()=>{throw new Error('No external images expected');}, removeMedia:async()=>{},removeDraft:async()=>{calls.push('cleanup');}, save:async (post, markdown)=>{calls.push({post,markdown});if(options.fail) throw new Error('database unavailable');}};
}
test('Markdown is sanitized, title heading deduplicated and the source is available for download', async()=>{
 const io=ports(); const post=await publishMarkdown(upload,{...io,id:'new-post',expected:null});
 assert.equal(post.title,'「新文章」');assert.match(post.html,/<h2>小节<\/h2>/);assert.doesNotMatch(post.html,/<h1|<script|bad\(\)/);assert.match(io.calls[0].markdown,/date: 2026-12-08/);assert.equal(io.calls[1],'cleanup');
});
test('failed content write retains the staged Markdown for a retry', async()=>{
 const io=ports({fail:true});await assert.rejects(publishMarkdown(upload,{...io,id:'new-post',expected:null}),/database unavailable/);assert.equal(io.calls.length,1);
});
test('upload size is verified against the stored file',async()=>{
 const io=ports({source:'x'});await assert.rejects(publishMarkdown(upload,{...io,id:'new-post',expected:null}),/大小/);assert.equal(io.calls.length,0);
});

test('remote images are archived once and newly created media is removed on a later image failure',async()=>{
 const {createServer}=await import('node:http');
 const server=createServer((req,res)=>{if(req.url==='/missing'){res.writeHead(404).end();return;}res.writeHead(200,{'Content-Type':'image/png'}).end(Buffer.from('png-content'));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
 const remote='http://public.example:'+port+'/image';const stored=[];const removed=[];
 const io={...ports(),id:'image-post',expected:null,resolveMedia:async()=>({address:'127.0.0.1',family:4}),mediaPorts:[port],uploadMedia:async(key,bytes,type)=>{stored.push({key,bytes,type});return 'https://media.example/'+key;},removeMedia:async keys=>removed.push(...keys)};
 try{
  const text='# 图片\n\n![一]('+remote+'#one)\n\n![二]('+remote+'#two)';
  let saved;const article=await publishMarkdown({...upload,size:Buffer.byteLength(text)},{...io,readDraft:async()=>new Blob([text]),save:async(post,md)=>{saved=md;}});
  assert.equal(stored.length,1);assert.equal(article.mediaCount,1);assert.match(article.html,/media.example/);assert.match(saved,/#one/);assert.match(saved,/#two/);
  stored.length=0;
  const broken=text+'\n\n![失败](http://public.example:'+port+'/missing)';
  await assert.rejects(publishMarkdown({...upload,size:Buffer.byteLength(broken)},{...io,readDraft:async()=>new Blob([broken])}),/404/);
  assert.equal(stored.length,1);assert.deepEqual(removed,[stored[0].key]);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
test('private network images are rejected before a request is made',async()=>{
 const text='# 拒绝私网\n\n![私网](http://127.0.0.1/image.png)';
 await assert.rejects(publishMarkdown({...upload,size:Buffer.byteLength(text)},{...ports(),id:'private',readDraft:async()=>new Blob([text])}),/公网/);
});

test('stored image recognition requires the exact bucket boundary',async()=>{
 const {isBucketMedia}=await import('../lib/media.mjs');
 const prefix='https://project.example/storage/v1/object/public/zhishi-blog-media';
 assert.equal(isBucketMedia(new URL(prefix+'/image.png'),prefix),true);
 assert.equal(isBucketMedia(new URL(prefix+'-other/image.png'),prefix),false);
 assert.equal(isBucketMedia(new URL(prefix.replace('project.example','other.example')+'/image.png'),prefix),false);
});
test('cleanup errors are recorded without rolling back committed content',async()=>{
 const messages=[];const previous=console.error;console.error=(...args)=>messages.push(args);
 try{
  const io=ports();const article=await publishMarkdown(upload,{...io,id:'saved',removeDraft:async()=>({error:new Error('storage unavailable')})});
  assert.equal(article.id,'saved');assert.equal(messages.length,1);assert.match(messages[0][0],/cleanup failed/);
 }finally{console.error=previous;}
});

test('an uncertain database commit retains archived media and the Markdown draft',async()=>{
 const {createServer}=await import('node:http');const server=createServer((req,res)=>res.writeHead(200,{'Content-Type':'image/png'}).end('image'));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
 const text='# 内容\n\n![配图](http://public.example:'+port+'/image)';const io=ports();let removed=false;
 try{await assert.rejects(publishMarkdown({...upload,size:Buffer.byteLength(text)},{...io,id:'uncertain',readDraft:async()=>new Blob([text]),resolveMedia:async()=>({address:'127.0.0.1',family:4}),mediaPorts:[port],uploadMedia:async key=>'https://media.example/'+key,removeMedia:async()=>{removed=true;},save:async()=>{throw Object.assign(new Error('connection interrupted'),{commitUncertain:true});}}),/connection interrupted/);assert.equal(removed,false);assert.equal(io.calls.length,0);}finally{await new Promise(resolve=>server.close(resolve));}
});

test('database HTTP failures are uncertain even when their PostgREST code does not begin with 5',async()=>{
 const {isUncertainCommit}=await import('../lib/publish-markdown.mjs');
 assert.equal(isUncertainCommit({status:503,error:{code:'PGRST001'}}),true);
 assert.equal(isUncertainCommit({status:0,error:{code:''}}),true);
 assert.equal(isUncertainCommit({status:400,error:{code:'23514'}}),false);
 assert.equal(isUncertainCommit({status:409,error:{code:'23505'}}),false);
});

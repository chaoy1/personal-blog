import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';

test('storage migration copies before rewriting, preserves legacy files and is repeatable',async()=>{
 const old='siji-blog-media', current='zhishi-blog-media';
 const objects=new Map([[old+'/folder/image.webp','image']]);
 const buckets=[{id:old,public:true}];
 const copies=[]; let writes=0, base;
 let row={slug:'existing',title:'思迹介绍',excerpt:'',markdown:'',html:null,sections:null,updated_at:'2026-12-01T00:00:00Z'};
 const server=createServer(async(req,res)=>{
  const url=new URL(req.url,base),route=decodeURIComponent(url.pathname);
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const body=chunks.length?JSON.parse(Buffer.concat(chunks)):null;
  const send=(status,data)=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));
  if(route==='/storage/v1/bucket'){
   if(req.method==='GET')return send(200,buckets);
   buckets.push({id:body.id,public:body.public});return send(200,{name:body.id});
  }
  if(route==='/storage/v1/object/list/'+old){
   if(body.offset)return send(200,[]);
   return send(200,body.prefix==='folder'?[{id:'image',name:'image.webp'}]:[{id:null,name:'folder'}]);
  }
  const info='/storage/v1/object/info/';
  if(route.startsWith(info)){
   return objects.has(route.slice(info.length))?send(200,{size:5,etag:'test-etag'}):send(404,{statusCode:'404',error:'not found',message:'missing object'});
  }
  if(route==='/storage/v1/object/copy'){
   assert.equal(objects.has(body.bucketId+'/'+body.sourceKey),true);
   objects.set(body.destinationBucket+'/'+body.destinationKey,'image');copies.push(body);return send(200,{Key:body.destinationKey});
  }
  if(route==='/rest/v1/zhishi_profile')return send(200,[]);
  if(route==='/rest/v1/zhishi_posts'){
   if(req.method==='GET')return send(200,[row]);
   assert.equal(objects.has(current+'/folder/image.webp'),true);
   assert.equal(url.searchParams.get('updated_at'),'eq.'+row.updated_at);
   row={...row,...body};writes++;return send(200,[{slug:row.slug}]);
  }
  return send(500,{message:'Unexpected '+req.method+' '+route});
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 base='http://127.0.0.1:'+server.address().port;
 row.markdown='![图片]('+base+'/storage/v1/object/public/'+old+'/folder/image.webp)';
 const run=phase=>new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['scripts/migrate-storage.mjs',phase],{env:{...process.env,NEXT_PUBLIC_SUPABASE_URL:base,SUPABASE_SERVICE_ROLE_KEY:'fixture-key'},stdio:['ignore','pipe','pipe']});
  let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',bytes=>output+=bytes);
  child.on('error',reject);child.on('exit',code=>code===0?resolve(output):reject(new Error(output)));
 });
 try{
  await run('copy');assert.equal(copies.length,1);assert.equal(writes,0);
  await run('rewrite');assert.equal(writes,1);assert.equal(row.title,'知世介绍');
  assert.ok(row.markdown.includes('/'+current+'/'));
  assert.ok(objects.has(old+'/folder/image.webp'));
  await run('rewrite');assert.equal(writes,1);assert.equal(copies.length,1);
 }finally{await new Promise(resolve=>server.close(resolve));}
});

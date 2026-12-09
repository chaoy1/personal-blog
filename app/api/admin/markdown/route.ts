import { isAdmin, respond } from '@/lib/admin-server';
import { exportPost, getPost, getProfile } from '@/lib/content';
export async function GET(request:Request) {
 if(!await isAdmin())return respond({error:'请登录后台'},401);
 const query=new URL(request.url).searchParams;
 let title,markdown;
 if(query.get('target')==='about'){
  const profile=await getProfile();title=profile.title;markdown=profile.markdown;
 }else{
  const id=query.get('id')??'';
  if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))return respond({error:'文章不存在'},404);
  const post=await getPost(id,true);if(!post)return respond({error:'文章不存在'},404);
  title=post.title;markdown=exportPost(post);
 }
 return new Response(markdown,{headers:{
  'Content-Type':'text/markdown; charset=utf-8','Cache-Control':'no-store',
  'Content-Disposition':"attachment; filename=content.md; filename*=UTF-8''"+encodeURIComponent(title+'.md'),
 }});
}

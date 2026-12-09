import { isAdmin, respond } from '@/lib/admin-server';
import { getProfile, listManagedPosts } from '@/lib/content';
export async function GET(){
 if(!await isAdmin())return respond({error:'请登录后台'},401);
 try{
  const [posts,profile]=await Promise.all([listManagedPosts(),getProfile()]);
  return respond({posts,profile:{title:profile.title,excerpt:profile.excerpt,updatedAt:profile.updatedAt}});
 }catch(error){
  console.error('Read admin inventory',error);
  return respond({error:'暂时无法读取内容清单，请稍后重试。'},503);
 }
}

import { isAdmin, respond } from '@/lib/admin-server';
import { getProfile, listPosts } from '@/lib/content';
export async function GET(){
 if(!await isAdmin())return respond({error:'请登录后台'},401);
 const [{posts},profile]=await Promise.all([listPosts(),getProfile()]);
 return respond({posts,profile:{title:profile.title,excerpt:profile.excerpt,updatedAt:profile.updatedAt}});
}

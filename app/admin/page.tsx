import { AdminStudio } from '@/components/admin-studio';
import { LoginForm } from '@/components/admin-login';
import { isAdmin } from '@/lib/admin-server';
import { database, getProfile, listManagedPosts, profileTitle, profileIntro } from '@/lib/content';
export const dynamic='force-dynamic';
export const metadata={title:'内容管理',robots:{index:false,follow:false}};
export default async function Admin() {
 if(!await isAdmin()) return <><link rel="stylesheet" href="/styles/about.css"/><main className="admin-modal active"><div className="admin-modal-content"><LoginForm /></div></main></>;
 let warning='',posts:Awaited<ReturnType<typeof listManagedPosts>>=[],profile={title:profileTitle,excerpt:profileIntro,updatedAt:undefined as string|undefined};
 try {
  if(!database()) warning='请先配置 Supabase，完成后可上传并发布内容。';
  const [list,about]=await Promise.all([listManagedPosts(),getProfile()]);
  posts=list;profile={title:about.title,excerpt:about.excerpt,updatedAt:about.updatedAt};
 }catch{warning='暂时无法读取 Supabase 内容，请检查环境变量和建表脚本。';}
 return <><link rel="stylesheet" href="/styles/admin-studio.css"/><AdminStudio posts={posts} profile={profile} warning={warning}/></>;
}

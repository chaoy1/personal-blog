import 'server-only';
import { createClient } from '@supabase/supabase-js';
import seeds from '@/data/seed-posts.json';
import type { ManagedPost, Post, PostSummary, Profile } from './content-types';

export const draftsBucket = 'zhishi-markdown-staging';
export const mediaBucket = 'zhishi-blog-media';
export const legacyMediaBucket = 'siji-blog-media';
export const profileTitle = '关于 Zhouc';
export const profileIntro = '你好，我是 Zhouc。一个设计师，也是开发者。';
export const profileCopy = [
 '我在这里记录对设计、技术、阅读和日常的观察。我喜欢追问一件事为什么会变成现在这样，再动手试试能不能让它用起来更顺手。',
 '「知世」是我留给自己的写作笔记。写下来，是为了过一段时间还能回头看看，自己当时是怎么想的。',
];
const fallbackPosts: Post[] = seeds;
const defaultProfile: Profile = {
 title: profileTitle, excerpt: profileIntro,
 markdown: ['# '+profileTitle,profileIntro,'![江畔风景](/assets/riverside.jpg)',...profileCopy].join('\n\n'),
};
export function database() {
 const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
 const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
 if (!url && !key && process.env.VERCEL !== '1') return null;
 if (!url || !key) throw new Error('Supabase 配置不完整');
 return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:(input,init)=>fetch(input,{...init,cache:'no-store',signal:AbortSignal.any([...(init?.signal?[init.signal]:[]),AbortSignal.timeout(10_000)])})}});
}
function mapPost(row: { slug:string; title:string; published_on:string; updated_at:string; excerpt?:string; markdown?:string; html?:string; sections?:Post['sections']; reading_time?:string }): Post {
 return {id:row.slug,title:row.title,date:row.published_on,updatedAt:row.updated_at,excerpt:row.excerpt??'',markdown:row.markdown,html:row.html,sections:row.sections,readingTime:row.reading_time,imported:Boolean(row.html)};
}
export async function listPosts(limit?:number,offset=0):Promise<{posts:PostSummary[];total:number}> {
 const {posts,total}=await readPosts(false,limit,offset);
 return {posts,total};
}
export async function listManagedPosts():Promise<ManagedPost[]> {
 return (await readPosts(true)).posts;
}
async function readPosts(includeArchived:boolean,limit?:number,offset=0):Promise<{posts:ManagedPost[];total:number}> {
 const db=database();
 if (!db) {
  const posts=fallbackPosts.slice(offset,limit===undefined?undefined:offset+limit)
   .map(({id,title,date,updatedAt})=>({id,title,date,updatedAt,archivedAt:null}));
  return {posts,total:fallbackPosts.length};
 }
 const chunk = Math.min(limit ?? 500,500);
 const query = () => {
  const ordered=db.from('zhishi_posts').select('slug,title,published_on,updated_at,archived_at',{count:'exact'}).order('published_on',{ascending:false}).order('slug');
  return includeArchived ? ordered : ordered.is('archived_at',null);
 };
 const result = await query().range(offset,offset+chunk-1);
 if (result.error) throw result.error;
 const total = result.count ?? 0;
 const rows = result.data;
 const end = limit===undefined ? total : Math.min(total,offset+limit);
 for(let cursor=offset+rows.length;cursor<end;) {
  const next = await query().range(cursor,Math.min(cursor+499,end-1));
  if (next.error) throw next.error;
  if (!next.data.length) break;
  rows.push(...next.data);
  cursor+=next.data.length;
 }
 return {posts:rows.map(row=>({id:row.slug,title:row.title,date:row.published_on,updatedAt:row.updated_at,archivedAt:row.archived_at})),total};
}
export async function getPost(id:string, includeArchived=false) {
 const db=database();
 if (!db) return fallbackPosts.find(post=>post.id===id) ?? null;
 const query=db.from('zhishi_posts').select('*').eq('slug',id);
 const {data,error}=await (includeArchived ? query : query.is('archived_at',null)).maybeSingle();
 if (error) throw error;
 return data ? mapPost(data) : null;
}
export async function getProfile():Promise<Profile> {
 const db=database();
 if (!db) return defaultProfile;
 const {data,error}=await db.from('zhishi_profile').select('title,excerpt,html,markdown,updated_at').eq('id',1).maybeSingle();
 if (error) throw error;
 return data ? {title:data.title,excerpt:data.excerpt,html:data.html,markdown:data.markdown,updatedAt:data.updated_at} : defaultProfile;
}
export function exportPost(post:Post) {
 if (post.imported) return post.markdown ?? '';
 const sections=(post.sections??[]).map(section=>[
  '## '+section.heading,
  ...section.blocks.map(block=>typeof block==='string'?block:('!['+(block.alt??'')+'](<'+ (block.src.startsWith('/')?'':'/')+block.src+'>)'+(block.caption?'\n\n'+block.caption:''))),
 ].join('\n\n'));
 return ['---','title: '+JSON.stringify(post.title),'date: '+JSON.stringify(post.date),'---','',sections.join('\n\n') || post.markdown || '',''].join('\n');
}

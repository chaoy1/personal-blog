import { cache } from 'react';
import { notFound } from 'next/navigation';
import { PublicShell } from '@/components/public-shell';
import { ReadingTools } from '@/components/reading-tools';
import { getPost } from '@/lib/content';
import { displayDate, sectionId } from '@/lib/content-types';
export const dynamic='force-dynamic';
const load=cache((slug:string)=>/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)?getPost(slug):Promise.resolve(null));
type Args={params:Promise<{slug:string}>};
export async function generateMetadata({params}:Args) {
 const post=await load((await params).slug);
 return post?{title:post.title,description:post.excerpt}:{title:'未能找到文章'};
}
export default async function Article({params}:Args) {
 const post=await load((await params).slug);
 if(!post) notFound();
 const minutes=parseInt(post.readingTime??'',10)||Math.max(1,Math.round((post.markdown||post.excerpt).replace(/\s+/g,'').length/400));
 return <PublicShell><main className="reading-column" id="main-content" tabIndex={-1}><article>
  <h1>{post.title}</h1><span className="title-mark" aria-hidden="true" />
  <div className="article-meta"><time dateTime={post.date}>{displayDate(post.date)}</time><span className="reading-time"><span className="reading-time-dot" aria-hidden="true" /><span className="reading-time-text">约 {minutes} 分钟读完</span></span></div>
  <p className="article-lede" hidden={post.imported}>{post.excerpt}</p>
  <ReadingTools />
  {post.html?<div className="article-content markdown-content" dangerouslySetInnerHTML={{__html:post.html}} />:
   <div className="article-content">{post.sections?.map((section,index)=><section key={index}>
    <h2 id={sectionId(section.heading,index)}>{section.heading}</h2>
    {section.blocks.map((block,i)=>typeof block==='string'?<p key={i}>{block}</p>:<figure className="article-figure" key={i}>
     <img src={'/'+block.src.replace(/^\/+/, '')} alt={block.alt??''} loading="lazy" decoding="async" width={block.width} height={block.height} />
     {block.caption&&<figcaption>{block.caption}</figcaption>}
    </figure>)}
   </section>)}</div>}
  <footer className="article-end"><span>写于思迹，留存每一次思考的印迹。</span><a href="/articles">← 返回全部文章</a></footer>
 </article></main></PublicShell>;
}

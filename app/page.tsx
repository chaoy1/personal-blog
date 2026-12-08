import { HomeMotion, PublicShell } from '@/components/public-shell';
import { listPosts } from '@/lib/content';
import { articlePath, displayDate } from '@/lib/content-types';
export const dynamic='force-dynamic';
export default async function Home() {
 const {posts}=await listPosts(5);
 return <PublicShell stylesheet="/styles/home.css" current="/" main="recent-posts">
  <div className="painting" aria-hidden="true"><img className="mast-art" src="/assets/siji-riverside.jpg" width="1440" height="900" alt="" /></div>
  <main className="column" id="recent-posts" tabIndex={-1}>
   <h2>最近文章</h2>
   <ol className="posts" role="list">{posts.map((post,index)=><li className="post" key={post.id} style={{animationDelay:(0.6+index*0.05)+'s'}}>
    <a className="post-link" href={articlePath(post.id)}><span className="post-title">{post.title}</span><time dateTime={post.date}>{displayDate(post.date)}</time></a>
   </li>)}</ol>
  </main><HomeMotion />
 </PublicShell>;
}

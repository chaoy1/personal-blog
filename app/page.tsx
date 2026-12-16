import { HomeMotion, PublicShell } from '@/components/public-shell';
import { listPosts } from '@/lib/content';
import { articlePath, displayDate } from '@/lib/content-types';
export const metadata = { alternates: { canonical: '/', types: { 'application/rss+xml': '/feed.xml' } } };
export const dynamic = 'force-dynamic';
export default async function Home() {
  const { posts, total } = await listPosts(5);
  return (
    <PublicShell stylesheet="/styles/home.css" current="/" main="recent-posts">
      <div className="painting" aria-hidden="true">
        <img
          className="mast-art"
          src="/assets/riverside.jpg"
          width="1440"
          height="900"
          alt=""
          fetchPriority="high"
          decoding="async"
        />
      </div>
      <main className="column" id="recent-posts" tabIndex={-1}>
        <div className="section-head">
          <h1>最近文章</h1>
          {total > 0 && (
            <a className="view-all-link" href="/articles">
              <span>更多</span>
              <span className="view-all-arrow" aria-hidden="true">
                →
              </span>
            </a>
          )}
        </div>
        {!total && <p>暂时还没有公开文章。</p>}
        <ol className="posts" role="list">
          {posts.map((post, index) => (
            <li className="post" key={post.id} style={{ animationDelay: 0.14 + index * 0.045 + 's' }}>
              <a className="post-link" href={articlePath(post.id)}>
                <span className="post-title">{post.title}</span>
                <time dateTime={post.date}>{displayDate(post.date)}</time>
              </a>
            </li>
          ))}
        </ol>
      </main>
      <HomeMotion />
    </PublicShell>
  );
}

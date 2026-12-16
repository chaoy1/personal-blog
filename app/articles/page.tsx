import { redirect } from 'next/navigation';
import { PublicShell, ScrollTop } from '@/components/public-shell';
import { listPosts } from '@/lib/content';
import { articlePath, displayDate, type PostSummary } from '@/lib/content-types';

export const dynamic = 'force-dynamic';
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const page = Number((await searchParams).page);
  return {
    alternates: {
      canonical: pageHref(Number.isSafeInteger(page) && page > 1 && page <= 1000000 ? page : 1),
      types: { 'application/rss+xml': '/feed.xml' },
    },
    title: '全部文章',
    description: '知世的全部文章，按日期浏览设计、技术、阅读与生活随笔。',
  };
}
const pageSize = 15;
const pageHref = (n: number) => (n === 1 ? '/articles' : '/articles?page=' + n);
export default async function Articles({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const raw = Number((await searchParams).page);
  const page = Number.isSafeInteger(raw) && raw > 0 && raw <= 1000000 ? raw : 1;
  const { posts, total } = await listPosts(pageSize, (page - 1) * pageSize);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (page > pages) redirect(pageHref(pages));
  const grouped = new Map<string, PostSummary[]>();
  for (const post of posts) {
    const year = post.date.slice(0, 4);
    if (!grouped.has(year)) grouped.set(year, []);
    grouped.get(year)!.push(post);
  }
  const links = [...new Set([1, page - 1, page, page + 1, pages])]
    .filter((n) => n >= 1 && n <= pages)
    .sort((a, b) => a - b);
  return (
    <PublicShell current="/articles" stylesheet="/styles/archive.css">
      <ScrollTop />
      <main className="page-column" id="main-content" tabIndex={-1}>
        <div className="page-header">
          <h1>全部文章</h1>
          <div className="stat-card">
            <span className="stat-label">共有</span>
            <span className="stat-number">
              <span id="article-total">{total}</span>
            </span>
            <span className="stat-unit">篇文章</span>
          </div>
        </div>
        <div className="timeline" id="timeline">
          {[...grouped].map(([year, items]) => (
            <div className="year-section" key={year}>
              <div className="year-label">{year}</div>
              <div className="year-items">
                {items.map((post) => (
                  <div className="archive-item" key={post.id}>
                    <a className="archive-card" href={articlePath(post.id)}>
                      <span className="archive-title">{post.title}</span>
                      <time className="archive-date" dateTime={post.date}>
                        {displayDate(post.date)}
                      </time>
                    </a>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {!total && <p>没有找到文章</p>}
        </div>
        <div className="pagination" id="pagination">
          {pages > 1 && (
            <>
              {page > 1 && <a href={pageHref(page - 1)}>上一页</a>}
              {links.map((n, i) => (
                <span key={n}>
                  {i > 0 && n - links[i - 1] > 1 && <span aria-hidden="true">…</span>}
                  {n === page ? (
                    <button disabled aria-current="page">
                      {n}
                    </button>
                  ) : (
                    <a href={pageHref(n)}>{n}</a>
                  )}
                </span>
              ))}
              {page < pages && <a href={pageHref(page + 1)}>下一页</a>}
              <span className="pagination-info">
                第 {page} / {pages} 页
              </span>
            </>
          )}
        </div>
      </main>
    </PublicShell>
  );
}

import { requestedPage } from '@/lib/reading-page.mjs';
import { hasVisibleText } from '@/lib/validation.mjs';
import { cache } from 'react';
import { notFound } from 'next/navigation';
import { PublicShell, ScrollTop } from '@/components/public-shell';
import { ReadingTools } from '@/components/reading-tools';
import { legacyTitle, getPublicPost } from '@/lib/content';
import { articlePath, displayDate, sectionId, figureSource } from '@/lib/content-types';
export const dynamic = 'force-dynamic';
const load = cache((slug: string, page: number) =>
  /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ? getPublicPost(slug, page) : Promise.resolve(null),
);
import { siteUrl } from '@/lib/site';
import { prepareHeadings } from '@/lib/headings';
type Args = { searchParams: Promise<{ part?: string | string[] }>; params: Promise<{ slug: string }> };
function readingPath(id: string, page = 1) {
  return articlePath(id) + (page > 1 ? '?part=' + page : '');
}
export async function generateMetadata({ params, searchParams }: Args) {
  const post = await load((await params).slug, requestedPage((await searchParams).part));
  if (!post) return { title: '未能找到文章' };
  const url = readingPath(post.id, post.part?.page);
  return {
    title: post.title,
    description: post.excerpt,
    alternates: { canonical: url, types: { 'application/rss+xml': '/feed.xml' } },
    openGraph: {
      url,
      siteName: '知世',
      locale: 'zh_CN',
      images: ['/assets/riverside.jpg'],
      type: 'article' as const,
      title: post.title,
      description: post.excerpt,
      publishedTime: post.date,
      modifiedTime: post.updatedAt,
    },
  };
}
export default async function Article({ params, searchParams }: Args) {
  const post = await load((await params).slug, requestedPage((await searchParams).part));
  if (!post) notFound();
  const minutes =
    parseInt(post.readingTime ?? '', 10) ||
    Math.max(1, Math.round((post.fullLength ?? (post.html || post.excerpt).length) / 400));
  const { part } = post;
  const prepared = part
    ? await prepareHeadings(part.html, post.title, () => legacyTitle(post.id, post.title, post.updatedAt))
    : null;
  const structured = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    description: post.excerpt,
    datePublished: post.date,
    dateModified: post.updatedAt,
    author: { '@type': 'Person', name: 'Zhouc' },
    image: siteUrl() + '/assets/riverside.jpg',
    url: siteUrl() + readingPath(post.id, part?.page),
  };
  const tocItems =
    prepared?.items ??
    (post.sections ?? [])
      .map((section, index) => ({
        id: sectionId(section.heading, index),
        label: section.heading,
      }))
      .filter(({ label }) => hasVisibleText(label));
  return (
    <PublicShell>
      <ScrollTop />
      <main className="reading-column" id="main-content" tabIndex={-1}>
        <article>
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: JSON.stringify(structured).replaceAll('<', '\\u003c') }}
          />
          <h1 id="page-title">{post.title}</h1>
          <span className="title-mark" aria-hidden="true" />
          <div className="article-meta">
            <time dateTime={post.date}>{displayDate(post.date)}</time>
            <span className="reading-time">
              <span className="reading-time-dot" aria-hidden="true" />
              <span className="reading-time-text">约 {minutes} 分钟读完</span>
            </span>
          </div>
          <p className="article-lede" hidden={post.imported}>
            {post.excerpt}
          </p>
          <ReadingTools initialItems={tocItems} />
          {prepared ? (
            <div
              className="article-content markdown-content"
              dangerouslySetInnerHTML={{ __html: prepared.html }}
            />
          ) : (
            <div className="article-content">
              {post.sections?.map((section, index) => (
                <section key={index}>
                  <h2 id={sectionId(section.heading, index)}>{section.heading}</h2>
                  {section.blocks.map((block, i) =>
                    typeof block === 'string' ? (
                      <p key={i}>{block}</p>
                    ) : (
                      <figure className="article-figure" key={i}>
                        <img
                          src={figureSource(block.src)}
                          alt={block.alt ?? ''}
                          loading="lazy"
                          decoding="async"
                          width={block.width}
                          height={block.height}
                        />
                        {block.caption && <figcaption>{block.caption}</figcaption>}
                      </figure>
                    ),
                  )}
                </section>
              ))}
            </div>
          )}
          {part && part.pages > 1 && (
            <nav className="article-end" aria-label="正文分页">
              {part.page > 1 && (
                <a href={part.page === 2 ? articlePath(post.id) : '?part=' + (part.page - 1)}>上一页</a>
              )}
              <span>
                第 {part.page} / {part.pages} 页
              </span>
              {part.page < part.pages && <a href={'?part=' + (part.page + 1)}>下一页</a>}
            </nav>
          )}
          <footer className="article-end">
            <span>写于知世</span>
            <a href="/articles">← 返回全部文章</a>
          </footer>
        </article>
      </main>
    </PublicShell>
  );
}

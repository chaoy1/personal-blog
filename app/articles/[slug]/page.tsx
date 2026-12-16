import { cache } from 'react';
import { notFound } from 'next/navigation';
import { PublicShell, ScrollTop } from '@/components/public-shell';
import { ReadingTools } from '@/components/reading-tools';
import { getPost } from '@/lib/content';
import { articlePath, displayDate, sectionId, figureSource } from '@/lib/content-types';
export const dynamic = 'force-dynamic';
const load = cache((slug: string) =>
  /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ? getPost(slug) : Promise.resolve(null),
);
import { siteUrl } from '@/lib/site';
import { prepareHeadings } from '@/lib/headings';
type Args = { params: Promise<{ slug: string }> };
export async function generateMetadata({ params }: Args) {
  const post = await load((await params).slug);
  if (!post) return { title: '未能找到文章' };
  return {
    title: post.title,
    description: post.excerpt,
    alternates: { canonical: articlePath(post.id), types: { 'application/rss+xml': '/feed.xml' } },
    openGraph: {
      url: articlePath(post.id),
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
export default async function Article({ params }: Args) {
  const post = await load((await params).slug);
  if (!post) notFound();
  const minutes =
    parseInt(post.readingTime ?? '', 10) || Math.max(1, Math.round((post.html || post.excerpt).length / 400));
  const prepared = post.html ? prepareHeadings(post.html) : null;
  const structured = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    description: post.excerpt,
    datePublished: post.date,
    dateModified: post.updatedAt,
    author: { '@type': 'Person', name: 'Zhouc' },
    image: siteUrl() + '/assets/riverside.jpg',
    url: siteUrl() + articlePath(post.id),
  };
  const tocItems =
    prepared?.items ??
    (post.sections ?? []).map((section, index) => ({
      id: sectionId(section.heading, index),
      label: section.heading,
    }));
  return (
    <PublicShell>
      <ScrollTop />
      <main className="reading-column" id="main-content" tabIndex={-1}>
        <article>
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: JSON.stringify(structured).replaceAll('<', '\\u003c') }}
          />
          <h1>{post.title}</h1>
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
          <footer className="article-end">
            <span>写于知世</span>
            <a href="/articles">← 返回全部文章</a>
          </footer>
        </article>
      </main>
    </PublicShell>
  );
}

import { listPosts } from '@/lib/content';
import { articlePath } from '@/lib/content-types';
import { siteUrl } from '@/lib/site';
import { diagnose } from '@/lib/workload.mjs';

export const dynamic = 'force-dynamic';

function escapeXml(value: string) {
  return value
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export async function GET() {
  const base = siteUrl();
  const result = await listPosts(30).catch((error) => diagnose('feed', error));
  if (!result) return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  const { posts } = result;
  const items = posts
    .map((post) => {
      const link = base + articlePath(post.id);
      const pubDate = new Date(post.date.slice(0, 10) + 'T00:00:00Z').toUTCString();
      return [
        '  <item>',
        `   <title>${escapeXml(post.title)}</title>`,
        `   <link>${escapeXml(link)}</link>`,
        `   <guid isPermaLink="true">${escapeXml(link)}</guid>`,
        `   <pubDate>${pubDate}</pubDate>`,
        '  </item>',
      ].join('\n');
    })
    .join('\n');

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    ' <channel>',
    '  <title>知世</title>',
    `  <link>${escapeXml(base)}</link>`,
    '  <description>知世，Zhouc 的个人随笔。</description>',
    '  <language>zh-CN</language>',
    `  <atom:link href="${escapeXml(base + '/feed.xml')}" rel="self" type="application/rss+xml" />`,
    items,
    ' </channel>',
    '</rss>',
  ].join('\n');

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'no-cache, must-revalidate',
    },
  });
}

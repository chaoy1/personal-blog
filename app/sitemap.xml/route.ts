import { listPosts } from '@/lib/content';
import { articlePath } from '@/lib/content-types';
import { siteUrl } from '@/lib/site';
import { diagnose } from '@/lib/workload.mjs';
export const dynamic = 'force-dynamic';
const size = 500;
function xml(root: string, body: string) {
  return new Response(
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<' +
      root +
      ' xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      body +
      '</' +
      root +
      '>',
    {
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'no-cache, must-revalidate',
      },
    },
  );
}
export async function GET(request: Request) {
  const base = siteUrl().replaceAll('&', '&amp;');
  const raw = new URL(request.url).searchParams.get('page');
  const page = raw === null ? 1 : Number(raw);
  if (!Number.isSafeInteger(page) || page < 1 || page > 50000) return new Response(null, { status: 404 });
  const result = await listPosts(size, (page - 1) * size).catch((error) => diagnose('sitemap', error));
  if (!result) return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  const { posts, total } = result;
  const pages = Math.max(1, Math.ceil(total / size));
  if (page > pages) return new Response(null, { status: 404 });
  if (raw === null && pages > 1)
    return xml(
      'sitemapindex',
      Array.from(
        { length: pages },
        (_, i) => '<sitemap><loc>' + base + '/sitemap.xml?page=' + (i + 1) + '</loc></sitemap>',
      ).join(''),
    );
  const fixed =
    page === 1
      ? ['/', '/articles', '/about'].map((path) => '<url><loc>' + base + path + '</loc></url>').join('')
      : '';
  return xml(
    'urlset',
    fixed +
      posts
        .map(
          (post) =>
            '<url><loc>' +
            base +
            articlePath(post.id) +
            '</loc><lastmod>' +
            new Date(post.updatedAt).toISOString() +
            '</lastmod></url>',
        )
        .join(''),
  );
}

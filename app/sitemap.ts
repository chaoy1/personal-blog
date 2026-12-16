import type { MetadataRoute } from 'next';
import { listPosts } from '@/lib/content';
import { siteUrl } from '@/lib/site';
export const dynamic = 'force-dynamic';
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { posts } = await listPosts();
  const base = siteUrl();
  return [
    ...['/', '/articles', '/about'].map((path) => ({ url: base + path })),
    ...posts.map((post) => ({
      url: base + '/articles/' + encodeURIComponent(post.id),
      lastModified: post.updatedAt,
    })),
  ];
}

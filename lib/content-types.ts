export type Figure = { src: string; alt?: string; width?: number; height?: number; caption?: string };
export type Post = {
  id: string;
  title: string;
  date: string;
  excerpt: string;
  updatedAt: string;
  readingTime?: string;
  markdown?: string;
  html?: string;
  imported?: boolean;
  sections?: { heading: string; blocks: (string | Figure)[] }[];
};
export type Profile = { title: string; excerpt: string; html?: string; markdown: string; updatedAt?: string };
export type PostSummary = Pick<Post, 'id' | 'title' | 'date' | 'updatedAt'>;
export type ManagedPost = PostSummary & { createdAt?: string | null; archivedAt: string | null };
export const articlePath = (id: string) => '/articles/' + encodeURIComponent(id);
export const displayDate = (date: string) => date.replaceAll('-', '.');
export const sectionId = (text: string, index: number) => {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return 'section-' + (index + 1) + (slug ? '-' + slug : '');
};

export function figureSource(src: string) {
  return /^https?:\/\//i.test(src) ? src : '/' + src.replace(/^\/+/, '');
}

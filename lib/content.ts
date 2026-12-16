import 'server-only';
import { repairFragments } from './fragments.mjs';
import { createClient } from '@supabase/supabase-js';
import { truncateText } from './validation.mjs';
import seeds from '@/data/seed-posts.json';
import { figureSource, type ManagedPost, type Post, type PostSummary, type Profile } from './content-types';

export const draftsBucket = 'zhishi-markdown-staging';
export const mediaBucket = 'zhishi-blog-media';
export const legacyMediaBucket = 'siji-blog-media';
export const profileTitle = '关于 Zhouc';
export const profileIntro = '你好，我是 Zhouc。一个设计师，也是开发者。';
export const profileCopy = [
  '我在这里记录对设计、技术、阅读和日常的观察。我喜欢追问一件事为什么会变成现在这样，再动手试试能不能让它用起来更顺手。',
  '「知世」是我留给自己的写作笔记。写下来，是为了过一段时间还能回头看看，自己当时是怎么想的。',
];
const fallbackPosts: Post[] = seeds;
const defaultProfile: Profile = {
  title: profileTitle,
  excerpt: profileIntro,
  markdown: ['# ' + profileTitle, profileIntro, '![江畔风景](/assets/riverside.jpg)', ...profileCopy].join(
    '\n\n',
  ),
};
export function database(timeout = 10_000) {
  // Read the legacy name dynamically so a production build cannot pin a database.
  const url = process.env.SUPABASE_URL || Reflect.get(process.env, 'NEXT_PUBLIC_SUPABASE_URL');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url && !key && process.env.VERCEL !== '1') return null;
  if (!url || !key) throw new Error('Supabase 配置不完整');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          cache: 'no-store',
          signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), AbortSignal.timeout(timeout)]),
        }),
    },
  });
}
function mapPost(row: {
  slug: string;
  title: string;
  published_on: string;
  updated_at: string;
  excerpt?: string;
  markdown?: string;
  html?: string;
  sections?: Post['sections'];
  reading_time?: string;
}): Post {
  return {
    id: row.slug,
    title: row.title,
    date: row.published_on.slice(0, 10),
    updatedAt: row.updated_at,
    excerpt: row.excerpt ?? '',
    markdown: row.markdown,
    html: row.html ? repairFragments(row.html) : row.html,
    sections: row.sections,
    readingTime: row.reading_time,
    imported: row.html != null,
  };
}
export async function listPosts(
  limit?: number,
  offset = 0,
): Promise<{ posts: PostSummary[]; total: number }> {
  const { posts, total } = await readPosts(false, limit, offset);
  return { posts, total };
}
export async function inventory(params = new URLSearchParams()) {
  const db = database();
  const profile = await getProfile('summary');
  const summary = { title: profile.title, excerpt: profile.excerpt, updatedAt: profile.updatedAt };
  if (!db) {
    const { posts, total } = await readPosts(true);
    return {
      posts,
      profile: summary,
      matches: total,
      published: total,
      archived: 0,
      page: 1,
      latest: posts[0]?.updatedAt,
    };
  }
  const status = params.get('status') ?? '',
    order = params.get('order') ?? '';
  const { data, error } = await db.rpc('zhishi_inventory', {
    p_search: truncateText((params.get('q') ?? '').trim(), 180),
    p_status: ['published', 'archived'].includes(status) ? status : 'all',
    p_order: ['oldest', 'updated'].includes(order) ? order : 'recent',
    p_page: Math.max(1, Math.min(1000000, parseInt(params.get('page') ?? '1', 10) || 1)),
  });
  if (error) throw error;
  return { ...data, profile: summary };
}
async function readPosts(
  includeArchived: boolean,
  limit?: number,
  offset = 0,
): Promise<{ posts: ManagedPost[]; total: number }> {
  const db = database();
  if (!db) {
    const posts = fallbackPosts
      .slice(offset, limit === undefined ? undefined : offset + limit)
      .map(({ id, title, date, updatedAt }) => ({ id, title, date, updatedAt, archivedAt: null }));
    return { posts, total: fallbackPosts.length };
  }
  const chunk = Math.min(limit ?? 500, 500);
  const query = () => {
    const ordered = db
      .from('zhishi_posts')
      .select('slug,title,published_on,updated_at,archived_at', { count: 'exact' })
      .order('published_on', { ascending: false })
      .order('slug');
    return includeArchived ? ordered : ordered.is('archived_at', null);
  };
  const result = await query().range(offset, offset + chunk - 1);
  if (offset && result.error?.code === 'PGRST103') {
    const first = await query().range(0, 0);
    if (first.error) throw first.error;
    return { posts: [], total: first.count ?? 0 };
  }
  if (result.error) throw result.error;
  const total = result.count ?? 0;
  const rows = result.data;
  const end = limit === undefined ? total : Math.min(total, offset + limit);
  for (let cursor = offset + rows.length; cursor < end;) {
    const next = await query().range(cursor, Math.min(cursor + 499, end - 1));
    if (next.error) throw next.error;
    if (!next.data.length) break;
    rows.push(...next.data);
    cursor += next.data.length;
  }
  return {
    posts: rows.map((row) => ({
      id: row.slug,
      title: row.title,
      date: row.published_on.slice(0, 10),
      updatedAt: row.updated_at,
      archivedAt: row.archived_at,
    })),
    total,
  };
}
export async function getPost(id: string, includeArchived = false) {
  const db = database();
  if (!db) return fallbackPosts.find((post) => post.id === id) ?? null;
  const query = db
    .from('zhishi_posts')
    .select(
      includeArchived
        ? 'slug,title,published_on,updated_at,markdown,sections,excerpt,reading_time'
        : 'slug,title,published_on,updated_at,excerpt,html,sections,reading_time',
    )
    .eq('slug', id);
  const { data, error } = await (includeArchived ? query : query.is('archived_at', null)).maybeSingle<
    Parameters<typeof mapPost>[0]
  >();
  if (error) throw error;
  return data ? mapPost(data) : null;
}
export async function getProfile(mode: 'summary' | 'download' | 'public' = 'public'): Promise<Profile> {
  const db = database();
  if (!db) return defaultProfile;
  const fields =
    mode === 'summary'
      ? 'title,excerpt,updated_at'
      : mode === 'download'
        ? 'title,markdown,updated_at'
        : 'title,excerpt,html,updated_at';
  const { data, error } = await db
    .from('zhishi_profile')
    .select(fields)
    .eq('id', 1)
    .maybeSingle<{ title: string; excerpt?: string; html?: string; markdown?: string; updated_at: string }>();
  if (error) throw error;
  return data
    ? {
        title: data.title,
        excerpt: data.excerpt ?? '',
        html: data.html ? repairFragments(data.html) : data.html,
        markdown: data.markdown ?? '',
        updatedAt: data.updated_at,
      }
    : defaultProfile;
}
// Structured legacy fields are literal text, not author-written Markdown.
function literal(text: string) {
  return text.replace(/[!-/:-@\x5b-\x60{-~]/g, '\\$&').replace(/\r\n?|\n/g, '&#10;');
}
export function exportPost(post: Post) {
  if (post.sections == null) return post.markdown ?? '';
  const sections = post.sections.map((section) =>
    [
      '## ' + literal(section.heading),
      ...section.blocks.map((block) => {
        if (typeof block === 'string') return literal(block);
        const src = figureSource(block.src)
          .replace(/[<>\\\s]/g, encodeURIComponent)
          .replaceAll('&', '&amp;');
        return (
          '![' +
          literal(block.alt ?? '') +
          '](<' +
          src +
          '>)' +
          (block.caption ? '\n\n' + literal(block.caption) : '')
        );
      }),
    ].join('\n\n'),
  );
  return [
    '---',
    'title: ' + JSON.stringify(post.title),
    'date: ' + JSON.stringify(post.date),
    'description: ' + JSON.stringify(post.excerpt),
    ...(post.readingTime ? ['reading_time: ' + JSON.stringify(post.readingTime)] : []),
    '---',
    '',
    sections.join('\n\n') || post.markdown || '',
    '',
  ].join('\n');
}

export async function editSnapshot(target: string, id: string | null) {
  const db = database();
  if (!db) return null;
  if (target === 'about') {
    const { data, error } = await db
      .from('zhishi_profile')
      .select('title,updated_at')
      .eq('id', 1)
      .maybeSingle();
    if (error) throw error;
    return data ? { title: data.title, updatedAt: data.updated_at, date: undefined } : null;
  }
  if (!id) return null;
  const { data, error } = await db
    .from('zhishi_posts')
    .select('title,published_on,updated_at')
    .eq('slug', id)
    .maybeSingle();
  if (error) throw error;
  return data
    ? { title: data.title, updatedAt: data.updated_at, date: data.published_on.slice(0, 10) }
    : null;
}

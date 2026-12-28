import 'server-only';
import { deadline as requestDeadline, diagnose } from './workload.mjs';
import { repairFragments } from './fragments.mjs';
import { readingPage } from './reading-page.mjs';
import { filterInventory } from './inventory';
import { createClient } from '@supabase/supabase-js';
import { normalizeUri } from 'micromark-util-sanitize-uri';
import {
  compareVersions,
  inventoryPage,
  inventoryPageSize,
  searchTooLong,
  validDay,
  validVersion,
  validInventory,
  validPostSummary,
} from './validation.mjs';
import { hasSectionContent, validSections } from './revision.mjs';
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
export function database(timeout = 10_000, deadline?: AbortSignal) {
  // Read the legacy name dynamically so a production build cannot pin a database.
  const url = process.env.SUPABASE_URL || Reflect.get(process.env, 'NEXT_PUBLIC_SUPABASE_URL');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url && !key && process.env.VERCEL !== '1') return null;
  if (!url || !key) throw new Error('Supabase 配置不完整');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) => {
        const signal = requestDeadline();
        return fetch(input, {
          ...init,
          cache: 'no-store',
          signal: AbortSignal.any([
            ...(deadline ? [deadline] : []),
            ...(signal ? [signal] : []),
            ...(init?.signal ? [init.signal] : []),
            AbortSignal.timeout(timeout),
          ]),
        });
      },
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
  const status = params.get('status') ?? '',
    order = params.get('order') ?? '';
  const term = (params.get('q') ?? '').trim();
  if (searchTooLong(term)) throw new RangeError('搜索关键词过长');
  if (!db) {
    const { posts, total } = await readPosts(true);
    const filtered = filterInventory(posts, term, status, order);
    const page = Math.min(inventoryPage(params), Math.max(1, Math.ceil(filtered.length / inventoryPageSize)));
    return {
      posts: filtered.slice((page - 1) * inventoryPageSize, page * inventoryPageSize),
      profile: summary,
      matches: filtered.length,
      published: total,
      archived: 0,
      page,
      latest: posts
        .map((post) => post.updatedAt)
        .sort(compareVersions)
        .pop(),
    };
  }
  const { data, error } = await db.rpc('zhishi_inventory', {
    p_search: term,
    p_status: ['published', 'archived'].includes(status) ? status : 'all',
    p_order: ['oldest', 'updated'].includes(order) ? order : 'recent',
    p_page: inventoryPage(params),
  });
  if (error) throw error;
  let capacityWarning = '';
  if (!params.toString() || params.has('verify') || params.get('capacity') === '1') {
    const limit = Number(process.env.REVISION_WARN_MIB || 512);
    const usage = await db.rpc('zhishi_revision_capacity');
    if (
      usage.error ||
      !Number.isSafeInteger(usage.data) ||
      usage.data < 0 ||
      !Number.isFinite(limit) ||
      !(limit > 0)
    )
      capacityWarning = '暂时无法检测历史版本容量，请检查迁移与告警配置。';
    else if (usage.data >= limit * 1048576)
      capacityWarning = '历史版本已占用 ' + Math.ceil(usage.data / 1048576) + ' MiB，请检查容量并归档。';
  }
  const snapshot = { ...data, profile: summary, capacityWarning };
  if (!validInventory(snapshot, params)) throw Error('内容清单不完整');
  return snapshot;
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
      .order('created_at', { ascending: false, nullsFirst: false })
      .order('slug');
    return includeArchived ? ordered : ordered.is('archived_at', null);
  };
  const result = await query().range(offset, offset + chunk - 1);
  if (offset && result.error?.code === 'PGRST103') {
    const first = await query().range(0, 0);
    if (first.error) throw first.error;
    if (first.count === null || !Number.isSafeInteger(first.count) || first.count > offset || first.count < 0)
      throw Error('文章列表总数异常');
    return { posts: [], total: first.count };
  }
  if (result.error) throw result.error;
  const total = result.count;
  if (total === null || !Number.isSafeInteger(total) || total < 0) throw Error('文章列表总数异常');
  const rows = result.data;
  const end = limit === undefined ? total : Math.min(total, offset + limit);
  if (!Array.isArray(rows) || (!rows.length && offset < end)) throw Error('文章列表读取不完整');
  for (let cursor = offset + rows.length; cursor < end;) {
    const next = await query().range(cursor, Math.min(cursor + 499, end - 1));
    if (next.error) throw next.error;
    if (next.count !== total || !Array.isArray(next.data) || !next.data.length)
      throw Error('文章列表分页不完整或已变化');
    rows.push(...next.data);
    cursor += next.data.length;
  }
  if (
    rows.length !== Math.max(0, end - offset) ||
    rows.some(
      (row) =>
        !row ||
        !validPostSummary(row.slug, row.title, row.published_on, row.updated_at, row.archived_at) ||
        (!includeArchived && row.archived_at !== null),
    ) ||
    new Set(rows.map((row) => row.slug)).size !== rows.length
  )
    throw Error('文章列表记录不完整或重复');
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
// Keep the array until we know whether an empty response really means "not found".
export function optionalRow<T>({
  data,
  count,
  error,
}: {
  data: T[] | null;
  count: number | null;
  error: unknown;
}): T | null {
  if (error) throw error;
  if (
    !Array.isArray(data) ||
    data.length !== count ||
    count > 1 ||
    (count === 1 && (!data[0] || typeof data[0] !== 'object' || Array.isArray(data[0])))
  )
    throw Error('单条记录读取不完整');
  return data[0] ?? null;
}

export async function getPublicPost(id: string, page: number) {
  const db = database();
  const seed = fallbackPosts.find((post) => post.id === id);
  if (!db) return seed ? { ...seed, part: null, fullLength: null } : null;
  const data = optionalRow<
    Parameters<typeof mapPost>[0] & { page: number; pages: number; full_length: number | null }
  >(await db.rpc('zhishi_read_post', { p_slug: id, p_page: page }, { count: 'exact' }));
  if (!data) return null;
  if (
    data.slug !== id ||
    !validPostSummary(data.slug, data.title, data.published_on, data.updated_at, null) ||
    typeof data.excerpt !== 'string' ||
    (data.html !== null && typeof data.html !== 'string') ||
    (data.reading_time !== null && typeof data.reading_time !== 'string') ||
    !validSections(data.sections) ||
    !Number.isSafeInteger(data.pages) ||
    data.pages < 1 ||
    data.page !== Math.min(page, data.pages) ||
    (data.pages === 1
      ? data.full_length !== null
      : !data.html ||
        data.full_length === null ||
        !Number.isSafeInteger(data.full_length) ||
        data.full_length <= data.html.length)
  )
    throw Error('文章记录或分页信息不完整');
  if (!data.html?.trim()) {
    if (!hasSectionContent(data.sections)) throw Error('文章正文缺失');
    // Legacy posts render the structured sections instead of HTML.
    data.html = undefined;
  }
  const post = mapPost(data);
  const part = !post.html
    ? null
    : data.pages > 1
      ? { html: post.html, page: data.page, pages: data.pages }
      : readingPage(post.html, page);
  return { ...post, part, fullLength: data.full_length };
}
export async function getDownloadPost(id: string) {
  const db = database();
  if (!db) return fallbackPosts.find((post) => post.id === id) ?? null;
  const data = optionalRow<Parameters<typeof mapPost>[0]>(
    await db
      .from('zhishi_posts')
      .select('slug,title,published_on,updated_at,markdown,sections,excerpt,reading_time', { count: 'exact' })
      .eq('slug', id),
  );
  if (!data) return null;
  if (
    data.slug !== id ||
    !validVersion(data.updated_at) ||
    !validDay(data.published_on) ||
    typeof data.title !== 'string' ||
    !data.title.trim() ||
    typeof data.markdown !== 'string' ||
    typeof data.excerpt !== 'string' ||
    !validSections(data.sections) ||
    (data.reading_time !== null && typeof data.reading_time !== 'string')
  )
    throw Error('文章原稿不完整或不匹配');
  return mapPost(data);
}
export async function getProfile(mode: 'summary' | 'download' | 'public' = 'public'): Promise<Profile> {
  const db = database();
  if (!db) return defaultProfile;
  const fields =
    mode === 'summary'
      ? 'title,excerpt,updated_at'
      : mode === 'download'
        ? 'id,title,markdown,updated_at'
        : 'title,excerpt,html,updated_at';
  type ProfileRow = {
    id?: number;
    title: string;
    excerpt?: string;
    html?: string;
    markdown?: string;
    updated_at: string;
  };
  const data = optionalRow(
    await db
      .from('zhishi_profile')
      .select(fields, { count: 'exact' })
      .eq('id', 1)
      .overrideTypes<ProfileRow[], { merge: false }>(),
  );
  if (
    data &&
    (typeof data.title !== 'string' ||
      !data.title.trim() ||
      !validVersion(data.updated_at) ||
      (mode === 'download'
        ? data.id !== 1 || typeof data.markdown !== 'string'
        : typeof data.excerpt !== 'string' ||
          (mode === 'public' && (typeof data.html !== 'string' || !data.html.trim()))))
  )
    throw Error('介绍记录不完整或不匹配');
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
  // A literal leading tab or four spaces would turn a paragraph into code.
  return text
    .replace(/[!-/:-@\x5b-\x60{-~]/g, '\\$&')
    .replace(/\r\n?|\n/g, '&#10;')
    .replace(/^[ \t]/, (c) => (c === ' ' ? '&#32;' : '&#9;'));
}
function exportFigure(source: string, alt: string) {
  const src = figureSource(source);
  const destination = normalizeUri(src);
  // Legacy figures use HTML URL semantics. Markdown percent-encoding can
  // change the path or query. Compare resolved URLs without making a request.
  const base = 'https://example.invalid/';
  if (destination !== src && URL.parse(src, base)?.href !== URL.parse(destination, base)?.href) {
    const attribute = (value: string) => value.replace(/[&"<>\r\n\t]/g, (c) => '&#' + c.charCodeAt(0) + ';');
    return '<img src="' + attribute(src) + '" alt="' + attribute(alt) + '">';
  }
  return '![' + literal(alt) + '](<' + destination.replaceAll('&', '&amp;') + '>)';
}
export function exportPost(post: Post) {
  if (!post.sections || !hasSectionContent(post.sections)) return post.markdown ?? '';
  const sections = post.sections.map((section) =>
    [
      '## ' + literal(section.heading),
      ...section.blocks.map((block) => {
        if (typeof block === 'string') return literal(block);
        return (
          exportFigure(block.src, block.alt ?? '') + (block.caption ? '\n\n' + literal(block.caption) : '')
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
    // Structured articles used every section index and the entire label.
    ...(post.sections.some(({ heading }) => !heading.trim() || heading.trim().length > 100)
      ? ['zhishi_section_ids: true']
      : []),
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
    const data = optionalRow(
      await db.from('zhishi_profile').select('id,title,updated_at,write_id', { count: 'exact' }).eq('id', 1),
    );
    if (
      data &&
      (data.id !== 1 ||
        typeof data.title !== 'string' ||
        !data.title.trim() ||
        !validVersion(data.updated_at))
    )
      throw new Error('介绍记录不完整或不匹配');
    return data
      ? { title: data.title, writeId: data.write_id, updatedAt: data.updated_at, date: undefined }
      : null;
  }
  if (!id) return null;
  const data = optionalRow(
    await db
      .from('zhishi_posts')
      .select('slug,title,published_on,updated_at,archived_at,write_id', { count: 'exact' })
      .eq('slug', id),
  );
  if (
    data &&
    (data.slug !== id ||
      !validPostSummary(data.slug, data.title, data.published_on, data.updated_at, data.archived_at))
  )
    throw new Error('文章记录不完整或不匹配');
  return data
    ? {
        title: data.title,
        writeId: data.write_id,
        updatedAt: data.updated_at,
        archivedAt: data.archived_at,
        date: data.published_on.slice(0, 10),
      }
    : null;
}

// Fetch the source only for ambiguous unmarked HTML, pinned to the same public version.
export async function legacyTitle(id: string | null, title: string, version?: string) {
  const db = database();
  if (!db || !version) return null;
  const query = db
    .from(id ? 'zhishi_posts' : 'zhishi_profile')
    .select('markdown')
    .eq(id ? 'slug' : 'id', id ?? 1)
    .eq('updated_at', version);
  const { data, error } = await (id ? query.is('archived_at', null) : query).maybeSingle();
  if (error || !data?.markdown) return null;
  const { legacyPromotedTitle } = await import('./markdown-import.mjs');
  try {
    return legacyPromotedTitle(data.markdown, title);
  } catch (error) {
    // An older draft can exceed current parsing limits. Retain the stored HTML.
    diagnose('legacy-title', error);
    return null;
  }
}

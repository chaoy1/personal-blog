import { readFile } from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';
const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error('请先配置 .env.local 中的 Supabase 地址和服务端密钥');
const posts = JSON.parse(await readFile(new URL('../data/seed-posts.json', import.meta.url), 'utf8'));
const db = createClient(url, key, { auth: { persistSession: false } });
const result = await db.from('zhishi_posts').upsert(
  posts.map((post) => ({
    slug: post.id,
    title: post.title,
    excerpt: post.excerpt,
    published_on: post.date,
    updated_at: post.updatedAt,
    markdown: post.markdown,
    sections: post.sections,
    reading_time: post.readingTime,
  })),
  { onConflict: 'slug', ignoreDuplicates: true },
);
if (result.error) throw result.error;
console.log('初始文章已导入，已有文章保留。');

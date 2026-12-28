import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createSupabaseFixture } from './fixtures/supabase.cjs';

test('legacy migration preserves article, profile and rate limit rows on repeated runs', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
   create role anon; create role authenticated; create role service_role;
   create schema storage;
   create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint);
   create table public.siji_posts(slug text primary key, title text not null, excerpt text not null default '', published_on date not null, updated_at timestamptz not null default now(), markdown text not null, html text, sections jsonb, reading_time text);
   create table public.siji_profile(id int primary key, title text not null, excerpt text not null default '', markdown text not null, html text not null, updated_at timestamptz not null default now());
   create table public.siji_login_limits(key text primary key, window_start timestamptz, attempts int);
   create function public.siji_check_login_limit(text) returns boolean language sql as 'select true';
   grant select,insert,update on public.siji_posts, public.siji_profile to service_role;
   grant execute on function public.siji_check_login_limit(text) to service_role;
   insert into public.siji_posts(slug,title,published_on,markdown) values ('old','Old article',date '2025-01-01','original');
   insert into public.siji_profile(id,title,markdown,html) values (1,'Profile','profile','<p>profile</p>');
   insert into public.siji_login_limits values ('key',now(),4);
  `);
    const migration = await readFile(
      new URL('../supabase/migrations/20261209_rename_to_zhishi.sql', import.meta.url),
      'utf8',
    );
    await db.exec(migration);
    await db.exec(migration);
    const raise = await readFile(
      new URL('../supabase/migrations/20261211_raise_markdown_limit_to_50mb.sql', import.meta.url),
      'utf8',
    );
    await db.exec(raise);
    await db.exec(raise);
    assert.equal(
      Number(
        (await db.query("select file_size_limit from storage.buckets where id='zhishi-markdown-staging'"))
          .rows[0].file_size_limit,
      ),
      52428800,
    );
    assert.deepEqual((await db.query('select slug,markdown,archived_at from zhishi_posts')).rows, [
      { slug: 'old', markdown: 'original', archived_at: null },
    ]);
    assert.equal((await db.query('select markdown from zhishi_profile')).rows[0].markdown, 'profile');
    assert.equal((await db.query('select attempts from zhishi_login_limits')).rows[0].attempts, 4);
    const buckets = (await db.query('select id, public from storage.buckets order by id')).rows;
    assert.deepEqual(buckets, [
      { id: 'zhishi-blog-media', public: true },
      { id: 'zhishi-markdown-staging', public: false },
    ]);
    assert.equal(
      (await db.query("select relkind from pg_class where oid=to_regclass('public.siji_posts')")).rows[0]
        .relkind,
      'v',
    );
    await db.exec(
      "set role service_role; insert into public.siji_posts(slug,title,published_on,markdown) values ('legacy-write','Legacy write',date '2025-02-01','legacy'); reset role",
    );
    assert.equal(
      (await db.query("select markdown from public.zhishi_posts where slug='legacy-write'")).rows[0].markdown,
      'legacy',
    );
    await db.exec(
      "set role service_role; update public.siji_posts set title='Legacy updated' where slug='legacy-write'; reset role",
    );
    assert.equal(
      (await db.query("select title from public.zhishi_posts where slug='legacy-write'")).rows[0].title,
      'Legacy updated',
    );
    await db.query("update public.zhishi_posts set archived_at=now() where slug='old'");
    assert.equal(
      (await db.query("select count(*)::int as count from public.siji_posts where slug='old'")).rows[0].count,
      0,
    );
    await db.exec('set role anon');
    await assert.rejects(db.query('select * from public.siji_posts'), /permission denied/);
    await db.exec('reset role');
    await db.exec('set role service_role');
    assert.equal(
      (await db.query("select public.siji_check_login_limit('legacy-key') as allowed")).rows[0].allowed,
      true,
    );
    await db.exec('reset role');
    for (const name of [
      '20261214_admin',
      '20261214_revisions',
      '20261214_snapshot_fields',
      '20261218_write_receipts',
      '20261218_cleanup_sizes',
      '20261219_operations',
      '20261220_totp',
      '20261221_revision_metadata',
      '20261222_reading_pages',
    ]) {
      const upgrade = await readFile('supabase/migrations/' + name + '.sql', 'utf8');
      await db.exec(upgrade);
      await db.exec(upgrade);
    }
    assert.equal(
      (await db.query("select markdown,created_at,write_id from zhishi_posts where slug='old'")).rows[0]
        .markdown,
      'original',
    );
    const constraints = (
      await db.query("select conname from pg_constraint where conrelid='public.zhishi_posts'::regclass")
    ).rows;
    assert.ok(constraints.some(({ conname }) => conname === 'zhishi_posts_pkey'));
    assert.ok(constraints.every(({ conname }) => conname.startsWith('zhishi_posts_')));
  } finally {
    await db.close();
  }
});
test('schema runs on PostgreSQL, protects content from anonymous access and constrains data', async () => {
  const fixture = await createSupabaseFixture();
  const db = fixture.db;
  try {
    assert.equal((await db.query('select count(*)::int as count from zhishi_posts')).rows[0].count, 5);
    const rls = (
      await db.query(
        "select relname,relrowsecurity from pg_class where relname in ('zhishi_posts','zhishi_profile')",
      )
    ).rows;
    assert.equal(rls.length, 2);
    assert.ok(rls.every((row) => row.relrowsecurity));
    await db.exec('set role anon');
    await assert.rejects(db.query('select * from zhishi_posts'), /permission denied/);
    await db.exec('reset role; set role service_role');
    assert.equal((await db.query('select count(*)::int as count from zhishi_posts')).rows[0].count, 5);
    await db.exec('reset role');
    await assert.rejects(
      db.query(
        "insert into zhishi_posts(slug,title,published_on,markdown) values('../bad','title',current_date,'x')",
      ),
      /check constraint/,
    );
    await assert.rejects(
      db.query("insert into zhishi_profile(id,title,markdown,html) values(2,'title','x','x')"),
      /check constraint/,
    );
    const buckets = (await db.query('select id,public,file_size_limit from storage.buckets order by id'))
      .rows;
    assert.deepEqual(
      buckets.map((row) => [row.id, row.public, Number(row.file_size_limit)]),
      [
        ['zhishi-blog-media', true, 20971520],
        ['zhishi-markdown-staging', false, 52428800],
      ],
    );
  } finally {
    await fixture.close();
  }
});

test('cleanup batches follow numeric revision order on fresh and upgraded databases', async (t) => {
  const fixture = await createSupabaseFixture();
  t.after(() => fixture.close());
  const { db } = fixture;
  await db.exec(`
    insert into zhishi_revisions(target,title,markdown,updated_at)
    select 'about','title',n::text,now() from generate_series(1,103) n
  `);
  const check = async () => {
    for (const offset of [0, 100]) {
      const { rows } = await db.query("select record_key from zhishi_cleanup_sizes('zhishi_revisions',$1)", [
        offset,
      ]);
      assert.deepEqual(
        rows.map((row) => row.record_key),
        Array.from({ length: Math.min(100, 103 - offset) }, (_, i) => String(offset + i + 1)),
      );
    }
  };
  await check();
  await db.exec(await readFile('supabase/migrations/20261218_cleanup_sizes.sql', 'utf8'));
  await check();
});

test('login limiter is atomic, expires and is callable only by the service role', async () => {
  const fixture = await createSupabaseFixture();
  const db = fixture.db;
  try {
    const check = async (key) =>
      (await db.query('select public.zhishi_check_login_limit($1) as allowed', [key])).rows[0].allowed;
    await db.exec('set role anon');
    await assert.rejects(check('key'), /permission denied/);
    await db.exec('reset role;set role service_role');
    for (let i = 0; i < 10; i++) assert.equal(await check('key'), true);
    assert.equal(await check('key'), false);
    assert.equal(await check('another-key'), true);
    await db.exec('reset role');
    await db.query("update zhishi_login_limits set window_start=now()-interval '11 minutes' where key='key'");
    assert.equal(await check('key'), true);
  } finally {
    await fixture.close();
  }
});

test('admin migration is repeatable, paginates, audits changes and revokes sessions', async () => {
  const fixture = await createSupabaseFixture();
  const { db } = fixture;
  try {
    const sql = await readFile(new URL('../supabase/migrations/20261214_admin.sql', import.meta.url), 'utf8');
    await db.exec(sql);
    await db.exec(sql);
    await db.exec(
      "insert into zhishi_posts(slug,title,published_on,markdown) select 'entry-'||i,'TEST '||i,current_date,'body' from generate_series(1,16) as i",
    );
    await db.exec("update zhishi_posts set archived_at=now() where slug='entry-3'");
    await db.exec('set role anon');
    await assert.rejects(db.query("select zhishi_inventory('','all','recent',1)"), /permission denied/);
    await db.exec('reset role;set role service_role');
    const page = (await db.query("select zhishi_inventory('test','published','recent',100) as result"))
      .rows[0].result;
    assert.equal(page.page, 2);
    assert.equal(page.matches, 15);
    assert.equal(page.posts.length, 5);
    assert.equal(
      (await db.query("select count(*)::int n from zhishi_audit where action='archive'")).rows[0].n,
      1,
    );
    await db.query("select zhishi_session('test',true)");
    assert.equal((await db.query("select zhishi_session('test',false) ok")).rows[0].ok, false);
  } finally {
    await fixture.close();
  }
});

test('revision migration is repeatable and preserves only replaced drafts, including profile updates', async () => {
  const fixture = await createSupabaseFixture();
  const { db } = fixture;
  try {
    const sql = await readFile(
      new URL('../supabase/migrations/20261214_revisions.sql', import.meta.url),
      'utf8',
    );
    await db.exec(sql);
    await db.exec(sql);
    const fields = await readFile(
      new URL('../supabase/migrations/20261214_snapshot_fields.sql', import.meta.url),
      'utf8',
    );
    await db.exec(fields);
    await db.exec(fields);
    const receipts = await readFile(
      new URL('../supabase/migrations/20261218_write_receipts.sql', import.meta.url),
      'utf8',
    );
    await db.exec(receipts);
    await db.exec(receipts);
    const sizes = await readFile(
      new URL('../supabase/migrations/20261218_cleanup_sizes.sql', import.meta.url),
      'utf8',
    );
    await db.exec(sizes);
    await db.exec(sizes);
    await db.exec(
      "set role service_role;update zhishi_posts set archived_at=now() where slug='design-system'",
    );
    assert.equal((await db.query('select * from zhishi_revisions')).rows.length, 0);
    await db.exec(
      "update zhishi_posts set title='updated' where slug='design-system';insert into zhishi_profile(id,title,markdown,html) values(1,'title','old','old'); update zhishi_profile set markdown='new' where id=1",
    );
    const { rows } = await db.query(
      'select target,markdown,sections,html,excerpt from zhishi_revisions order by id',
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0].target, 'articles/design-system');
    assert.ok(rows[0].sections.length);
    assert.equal(rows[1].target, 'about');
    assert.equal(rows[1].markdown, 'old');
    assert.equal(rows[1].html, 'old');
    const usage = await readFile(new URL('../supabase/revision-usage.sql', import.meta.url), 'utf8');
    assert.equal((await db.query(usage)).rows.length, 2);
    assert.equal(
      (await db.query("select * from zhishi_cleanup_sizes('zhishi_revisions',1)")).rows[0].record_key,
      '2',
    );
    assert.ok((await db.query("select * from zhishi_cleanup_sizes('zhishi_posts',0)")).rows.length);
    await assert.rejects(db.query("select * from zhishi_cleanup_sizes('other',0)"), /Unexpected/);
    assert.equal(rows[1].excerpt, '');
    await assert.rejects(db.query('delete from zhishi_revisions'), /permission denied/);
    await db.exec('reset role;set role anon');
    await assert.rejects(
      db.query("select * from zhishi_cleanup_sizes('zhishi_posts',0)"),
      /permission denied/,
    );
    await assert.rejects(db.query('select * from zhishi_revisions'), /permission denied/);
  } finally {
    await fixture.close();
  }
});

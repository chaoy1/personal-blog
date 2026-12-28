import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSupabaseFixture } from './fixtures/supabase.cjs';
import { importMarkdown } from '../lib/markdown-import.mjs';

test('maintenance excludes writes, enforces ownership and preserves chronological ordering after upgrade', async (t) => {
  const fixture = await createSupabaseFixture();
  t.after(() => fixture.close());
  const db = fixture.db;
  const sql = await readFile('supabase/migrations/20261219_operations.sql', 'utf8');
  await db.exec(sql);
  await db.exec(sql);
  const token = crypto.randomUUID();
  const lock = async (action, id = token) =>
    (await db.query('select zhishi_maintenance($1,$2) ok', [action, id])).rows[0].ok;
  await db.exec('set role service_role');
  assert.equal(await lock('cleanup'), true);
  assert.equal(await lock('rewrite', crypto.randomUUID()), false);
  assert.equal(await lock('release', crypto.randomUUID()), false);
  await assert.rejects(db.query("update zhishi_posts set title='bad'"), /maintenance/);
  await assert.rejects(
    db.query("insert into zhishi_profile(id,title,markdown,html) values(1,'bad','','')"),
    /maintenance/,
  );
  assert.equal(await lock('release'), true);
  assert.equal(await lock('rewrite'), true);
  await assert.rejects(db.query("update zhishi_posts set title='bad'"), /maintenance/);
  await db.query("select set_config('request.headers',$1,false)", [
    JSON.stringify({ 'x-zhishi-maintenance': token }),
  ]);
  await db.query("update zhishi_posts set title='allowed' where slug='design-system'");
  assert.equal(await lock('release'), true);
  assert.ok(Number((await db.query('select zhishi_revision_capacity() bytes')).rows[0].bytes) > 0);
  await db.exec(
    "insert into zhishi_posts(slug,title,markdown,published_on,created_at) values('aa','sortcase','','2099-01-01','2024-01-01'),('zz','sortcase','','2099-01-01','2024-01-02')",
  );
  assert.equal(
    (await db.query("select zhishi_inventory('sortcase','all','recent',1) r")).rows[0].r.posts[0].id,
    'zz',
  );
  await db.exec('reset role; set role anon');
  await assert.rejects(lock('cleanup'), /permission denied/);
});

test('large publications use one slot and release it on failure', async () => {
  const { enterHeavy } = await import('../lib/workload.mjs');
  const release = enterHeavy();
  assert.equal(enterHeavy(), null);
  release();
  const next = enterHeavy();
  assert.ok(next);
  release();
  assert.equal(enterHeavy(), null);
  next();
});
test('a large table following a list retains GFM list context', async () => {
  const { article } = await importMarkdown('- item\n| H |\n|---|\n' + '| abc |\n'.repeat(4150), {
    filename: 'test.md',
  });
  assert.doesNotMatch(article.html, /<table>/);
  assert.match(article.html, /<li>item/);
});

test('large GFM tables need no blank line after YAML or before a list or quote', async () => {
  const table = '|a|b|\n|-|-|\n' + '|x|y|\n'.repeat(22500);
  for (const [start, end, tag] of [
    ['---\ntitle: Test\n---\n', '', ''],
    ['', '- item', '<ul>'],
    ['', '> quote', '<blockquote>'],
    ['', '2. item', '<ol start="2">'],
  ]) {
    const { article } = await importMarkdown(start + table + end, { filename: 'test.md' });
    assert.equal(article.html.match(/<td>/g).length, 45000);
    assert.ok(article.html.trim().split('</table>')[1].trim().startsWith(tag));
  }
});
test('self-hosted proxy identity requires explicit trust', async () => {
  const { loginClient } = await import('../lib/workload.mjs');
  const h = new Headers({ 'x-real-ip': '192.0.2.1' });
  assert.equal(loginClient(h, {}), 'local');
  assert.equal(loginClient(h, { TRUST_PROXY_IP: '1' }), '192.0.2.1');
  h.set('x-real-ip', 'fe80::1%eth0');
  assert.equal(loginClient(h, { TRUST_PROXY_IP: '1' }), 'local');
  h.set('x-real-ip', '2001:0db8::1');
  assert.equal(loginClient(h, { TRUST_PROXY_IP: '1' }), '[2001:db8::1]');
  h.set('x-real-ip', 'invalid');
  assert.equal(loginClient(h, { TRUST_PROXY_IP: '1' }), 'local');
});

test('request deadline includes earlier work and isolates other requests', async () => {
  const { requestContext, deadline } = await import('../lib/workload.mjs');
  await requestContext(
    'test',
    async () => {
      const signal = deadline();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(signal.aborted, true);
      assert.throws(deadline, /expired/);
    },
    10,
  );
  assert.equal(deadline(), undefined);
});

test('archive keeps recent and latest versions per target across limited pages', async () => {
  const { archiveCandidates } = await import('../scripts/archive-revisions.mjs');
  const rows = [5, 4, 3, 2, 1].map((id) => ({
    id,
    target: id % 2 ? 'a' : 'b',
    saved_at: id === 3 ? '2026-01-01T00:00:00Z' : '2020-01-01T00:00:00Z',
  }));
  const db = {
    from() {
      return this;
    },
    select() {
      return this;
    },
    order() {
      return this;
    },
    limit() {
      return {
        count: rows.length,
        data: rows.slice(0, 2),
        lt: (_, before) => ({ data: rows.filter((r) => r.id < before).slice(0, 2) }),
      };
    },
  };
  const result = [];
  for await (const row of archiveCandidates(db, 1, Date.parse('2025-01-01'))) result.push(row.id);
  assert.deepEqual(result, [2, 1]);
  for (const data of [
    {},
    { length: 0 },
    [null],
    [{ ...rows[0], saved_at: null }],
    [{ ...rows[0], saved_at: '2026-02-31T00:00:00Z' }],
  ]) {
    db.limit = () => ({ data, count: 1, lt: () => ({ data: [] }) });
    await assert.rejects(Array.fromAsync(archiveCandidates(db, 1, Date.now())), /历史记录不完整/);
  }
  db.limit = () => ({ data: rows.slice(0, 2), count: rows.length, lt: () => ({ data: [] }) });
  await assert.rejects(Array.fromAsync(archiveCandidates(db, 1, Date.now())), /历史记录不完整/);
});

test('maintenance releases on error and refuses unconfirmed acquisition', async () => {
  const { maintenance } = await import('../scripts/maintenance.mjs');
  const actions = [];
  const db = {
    rpc: async (_, args) => {
      actions.push(args.p_action);
      return { data: true };
    },
  };
  await assert.rejects(
    maintenance(db, 'cleanup', 'token', async () => {
      throw Error('stopped');
    }),
    /stopped/,
  );
  assert.deepEqual(actions, ['cleanup', 'release']);
  const timeout = Error('statement timeout');
  await assert.rejects(
    maintenance(
      { rpc: async (_, args) => (args.p_action === 'release' ? { data: false } : { error: timeout }) },
      'cleanup',
      'token',
      () => assert.fail(),
    ),
    (error) =>
      error instanceof AggregateError &&
      error.errors[0] === timeout &&
      /维护锁/.test(error.errors[1].message),
  );
  await assert.rejects(
    maintenance({ rpc: async () => ({ data: false }) }, 'cleanup', 'token', () => assert.fail()),
    /维护锁/,
  );
});

test('maintenance releases only its own lock when the acquisition response is lost', async () => {
  const { maintenance } = await import('../scripts/maintenance.mjs');
  for (const failure of ['error', 'throw', 'empty', 'busy']) {
    let owner = failure === 'busy' ? 'other' : null;
    const actions = [];
    const db = {
      async rpc(_, { p_action, p_token }) {
        actions.push(p_action);
        if (p_action === 'release') {
          assert.equal(p_token, owner);
          owner = null;
          return { data: true };
        }
        if (owner) return { data: false };
        owner = p_token;
        if (failure === 'throw') throw Error('lost');
        return { data: null, error: failure === 'error' ? Error('lost') : null };
      },
    };
    await assert.rejects(
      maintenance(db, 'rewrite', 'mine', () => assert.fail()),
      /lost|维护锁/,
    );
    assert.equal(owner, failure === 'busy' ? 'other' : null);
    assert.deepEqual(actions, failure === 'busy' ? ['rewrite'] : ['rewrite', 'release']);
  }
});

test('staging checks include bucket visibility, limits and schema reads', async () => {
  const { verifyStaging } = await import('../scripts/check-staging.mjs');
  const reads = [];
  let expose = false;
  const db = {
    from(table) {
      reads.push(table);
      return this;
    },
    select(_, options) {
      assert.equal(options.head, true);
      return this;
    },
    limit() {
      return { error: null };
    },
    rpc: async (name) => ({ data: name === 'zhishi_read_post' ? [] : 42 }),
    storage: {
      getBucket: async (name) => ({
        data: name.endsWith('staging')
          ? { public: expose, file_size_limit: 52428800 }
          : { public: true, file_size_limit: 20971520 },
      }),
    },
  };
  assert.equal(await verifyStaging(db), 42);
  assert.equal(reads.length, 4);
  expose = true;
  await assert.rejects(verifyStaging(db), /存储配置异常/);
});
test('structured error logs omit error messages and carry a request ID', async () => {
  const { requestContext, diagnose } = await import('../lib/workload.mjs');
  const previous = console.error;
  let message;
  try {
    console.error = (line) => {
      message = line;
    };
    requestContext('session', () => diagnose('read', { message: 'secret-token', code: '57000' }));
  } finally {
    console.error = previous;
  }
  assert.doesNotMatch(message, /secret-token/);
  const row = JSON.parse(message);
  assert.equal(row.code, '57000');
  assert.ok(row.requestId);
  assert.ok(row.elapsedMs >= 0);
});

test('offline archive retention protects changed, recent and latest rows, defaults to rollback', async (t) => {
  const fixture = await createSupabaseFixture();
  t.after(() => fixture.close());
  const { db } = fixture;
  await db.exec(`insert into zhishi_revisions(target,title,markdown,updated_at,saved_at)
 select 'about','saved','body',now(),case when n=2 then now() else now()-interval '2 years' end from generate_series(1,24)n;
 create temp table reviewed_archive(payload jsonb);
 insert into reviewed_archive select to_jsonb(r) from zhishi_revisions r;
 update zhishi_revisions set title='changed' where id=1;`);
  const sql = await readFile('supabase/retention.sql', 'utf8');
  await db.exec(sql);
  const count = async () => Number((await db.query('select count(*) n from zhishi_revisions')).rows[0].n);
  assert.equal(await count(), 24);
  assert.equal((await db.query('select * from zhishi_retired_revisions')).rows.length, 0);
  await db.exec(sql.replace(/rollback;\s*$/i, 'commit;'));
  assert.equal(await count(), 22);
  await db.exec('set role service_role');
  assert.equal((await db.query('select * from zhishi_revision_metadata')).rows.length, 24);
  await db.exec('reset role; set role anon');
  await assert.rejects(db.query('select * from zhishi_revision_metadata'), /permission denied/);
  await db.exec('reset role');
  assert.deepEqual(
    (await db.query('select id from zhishi_revisions where id<=5 order by id')).rows.map((r) => Number(r.id)),
    [1, 2, 5],
  );
});

test('long plain article pages preserve Unicode and never split rich HTML', async () => {
  const { readingPage } = await import('../lib/reading-page.mjs');
  const body = '汉'.repeat(131071) + '𠮷' + '文'.repeat(1200000);
  const html = '<p>' + body + '</p>';
  const pages = readingPage(html, '1').pages;
  assert.ok(pages > 1);
  assert.equal(
    Array.from({ length: pages }, (_, i) => readingPage(html, String(i + 1)).html.slice(3, -4)).join(''),
    body,
  );
  assert.ok(!readingPage(html, '1').html.includes('\ud842</p>'));
  assert.equal(readingPage(html, 'invalid').page, 1);
  assert.equal(readingPage(html, '999999').page, pages);
  for (const rich of [html + '<p>另一段</p>', '<p>&amp;' + body + '</p>'])
    assert.equal(readingPage(rich, '2').html, rich);
});

test('database delivers the requested public page at the same Unicode boundaries as the reader', async (t) => {
  const { readingPage, readingIndex } = await import('../lib/reading-page.mjs');
  const fixture = await createSupabaseFixture();
  t.after(() => fixture.close());
  const db = fixture.db;
  const html = '<p>' + '汉'.repeat(131071) + '𠮷' + '文'.repeat(1200000) + '</p>';
  assert.equal(readingIndex(html + '<p>next</p>'), null);
  const index = readingIndex(html);
  await db.exec('set role service_role');
  await db.query(
    "insert into zhishi_posts(slug,title,markdown,published_on,html,reading_index) values('parts','title','source',current_date,$1,$2)",
    [html, index],
  );
  const read = async (n) => (await db.query("select * from zhishi_read_post('parts',$1)", [n])).rows[0];
  for (const n of [1, 2, 3, 999]) {
    const row = await read(n);
    const part = readingPage(html, String(n));
    assert.ok(row.html === part.html);
    assert.equal(row.pages, part.pages);
    assert.equal(row.page, part.page);
    assert.equal(row.full_length, html.length);
    assert.ok(!('markdown' in row));
  }
  await db.exec("update zhishi_posts set html='<p>edited</p>' where slug='parts'");
  assert.equal((await read(2)).html, '<p>edited</p>');
  await db.exec("update zhishi_posts set archived_at=now() where slug='parts'");
  assert.equal(await read(1), undefined);
  await db.exec('reset role;set role anon');
  await assert.rejects(read(1), /permission denied/);
});

test('archive export round trips a full snapshot and refuses overwrite', async (t) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { unlink } = await import('node:fs/promises');
  const { gunzipSync } = await import('node:zlib');
  const fixture = await createSupabaseFixture();
  t.after(() => fixture.close());
  await fixture.db.exec(
    "insert into zhishi_revisions(target,title,markdown,updated_at,saved_at) values ('about','test','历史原稿',now(),now()-interval '2 years'),('about','new','new',now(),now())",
  );
  const path = join(tmpdir(), crypto.randomUUID() + '.jsonl.gz.enc');
  const key = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  const output = path + '.gz';
  t.after(() => unlink(output).catch(() => {}));
  t.after(() => unlink(path).catch(() => {}));
  const run = () =>
    promisify(execFile)(process.execPath, ['scripts/archive-revisions.mjs', 'export', path], {
      env: {
        ...process.env,
        SUPABASE_URL: fixture.url,
        SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
        ARCHIVE_KEY: key,
        REVISION_KEEP: '1',
        REVISION_DAYS: '180',
      },
    });
  fixture.omitNextField('zhishi_revisions', 'excerpt');
  await assert.rejects(run(), /历史版本/);
  await assert.rejects(readFile(path), /ENOENT/);
  await run();
  const decrypt = (k) =>
    promisify(execFile)(process.execPath, ['scripts/archive-revisions.mjs', 'decrypt', path, output], {
      env: { ...process.env, ARCHIVE_KEY: k },
    });
  await assert.rejects(decrypt('a'.repeat(64)));
  await assert.rejects(readFile(output), /ENOENT/);
  await decrypt(key);
  const record = JSON.parse(gunzipSync(await readFile(output)).toString());
  assert.equal(record.markdown, '历史原稿');
  await assert.rejects(run(), /EEXIST/);
  assert.equal((await fixture.db.query('select id from zhishi_revisions')).rows.length, 2);
});

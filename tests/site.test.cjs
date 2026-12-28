const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require('playwright');
const { createSupabaseFixture } = require('./fixtures/supabase.cjs');
let fixture,
  server,
  browser,
  base,
  logs = '';
const password = 'local-test-password-2026';
async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
async function startSite(totp = '', useSeeds = false) {
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const server = spawn(
    process.execPath,
    [
      path.resolve('node_modules/next/dist/bin/next'),
      'start',
      '--hostname',
      '127.0.0.1',
      '--port',
      String(port),
    ],
    {
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env,
        NEXT_TELEMETRY_DISABLED: '1',
        SUPABASE_URL: useSeeds ? '' : fixture.url,
        NEXT_PUBLIC_SUPABASE_URL: useSeeds ? '' : 'http://127.0.0.1:1',
        SUPABASE_SERVICE_ROLE_KEY: useSeeds ? '' : 'fixture-service-key',
        ADMIN_PASSWORD: password,
        ADMIN_SIGNING_KEY: require('node:crypto').randomBytes(32).toString('hex'),
        ADMIN_TOTP_SECRET: totp,
        REVISION_WARN_MIB: '512',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  for (const stream of [server.stdout, server.stderr])
    stream.on('data', (chunk) => {
      logs = (logs + chunk).slice(-20000);
    });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) throw new Error('Next.js stopped: ' + logs);
    try {
      if ((await fetch(base)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!ready) {
    server.kill();
    throw Error('Next.js did not become ready: ' + logs);
  }
  return { base, server };
}
before(
  async () => {
    fixture = await createSupabaseFixture();
    ({ base, server } = await startSite());
    browser = await chromium.launch();
  },
  { timeout: 90000 },
);
after(async () => {
  await browser?.close();
  if (server?.exitCode === null) {
    const exit = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exit;
  }
  await fixture?.close();
});
async function login(page) {
  await page.goto(base + '/admin');
  await page.getByLabel('后台密码').fill(password);
  await page.getByRole('button', { name: '进入', exact: true }).click();
  await page.getByRole('heading', { name: '内容管理', exact: true }).waitFor();
}
async function request(page, url, data) {
  return page.evaluate(
    async ({ url, data }) => {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return { status: r.status, body: await r.json() };
    },
    { url, data },
  );
}

test('microsecond order is stable when inventory switches from ten posts to remote paging', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec(`
      insert into zhishi_posts(slug,title,markdown,published_on,created_at) values
      ('micro-a','Earlier','','2099-01-01','2026-01-01T00:00:00.100001Z'),
      ('micro-z','Later','','2099-01-01','2026-01-01T00:00:00.100002Z');
      insert into zhishi_posts(slug,title,markdown,published_on)
      select 'micro-'||n,'Other','','2000-01-01' from generate_series(1,3)n;
    `);
    await login(page);
    const labels = page.locator('#post-records h3');
    const check = async () => {
      await labels.nth(9).waitFor();
      assert.deepEqual((await labels.allTextContents()).slice(0, 2), ['Later', 'Earlier']);
    };
    await check();
    await fixture.db.exec(
      "insert into zhishi_posts(slug,title,markdown,published_on) values('micro-extra','Other','','2000-01-01')",
    );
    const refreshed = page.waitForResponse((r) => r.url().includes('/api/admin/inventory?'));
    await page.reload();
    await refreshed;
    await page.getByRole('navigation', { name: '文章分页' }).waitFor();
    await check();
  } finally {
    await fixture.db.exec(
      "delete from zhishi_posts where slug like 'micro-%'; delete from zhishi_login_limits",
    );
    await page.close();
  }
});

test('public pages retain template navigation, imagery and responsive layout', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const url of ['/', '/articles', '/about', '/articles/design-system']) {
        const response = await page.goto(base + url);
        assert.equal(
          response.status(),
          200,
          url + ' ' + (await response.text().then((t) => t.slice(0, 100))),
        );
        assert.match(await page.title(), /知世/);
        await page.getByRole('link', { name: '知世首页' }).waitFor();
        await page.evaluate(() => document.fonts.ready);
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          url + ' fits ' + width + 'px',
        );
        await page.locator('a.skip-link').focus();
        await page.keyboard.press('Enter');
        assert.ok(await page.locator('main').evaluate((el) => el === document.activeElement));
        if (width < 520) {
          const toggle = page.getByRole('button', { name: '切换导航' });
          const navigation = page.locator('#site-nav');
          await toggle.focus();
          await page.keyboard.press('Tab');
          assert.equal(await page.evaluate(() => !!document.activeElement.closest('#site-nav')), false);
          assert.equal(
            await navigation.evaluate((el) => getComputedStyle(el).maxHeight),
            '0px',
            url + ' navigation starts closed',
          );
          await toggle.click();
          assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
          await page.waitForFunction(
            () => document.querySelector('#site-nav').getBoundingClientRect().height > 50,
          );
          assert.ok(
            await navigation.evaluate((el) => el.getBoundingClientRect().height > 50),
            url + ' menu expands',
          );
          assert.ok(
            await page
              .getByRole('navigation', { name: '站点导航' })
              .getByRole('link', { name: '关于', exact: true })
              .isVisible(),
          );
          await page.keyboard.press('Escape');
          assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        }
      }
    }
    await page.goto(base + '/');
    await page.evaluate(() => document.fonts.ready);
    assert.ok(
      await page.evaluate(() =>
        performance.getEntriesByType('resource').some((entry) => entry.name.includes('wenkai-core.woff2')),
      ),
    );
    assert.equal(await page.locator('h1').count(), 1);
    await page.goto(base + '/');
    assert.equal(await page.locator('.posts li').count(), 5);
    await page.waitForFunction(() => document.querySelector('.mast-art').naturalWidth > 0);
    assert.equal(await page.locator('.painting').evaluate((el) => getComputedStyle(el).opacity), '1');
    await page.locator('.post-link').first().click();
    await page.getByRole('heading', { name: '设计系统的真正意义', exact: true }).waitFor();
    assert.equal(await page.locator('.article-content img').count(), 1);
    assert.equal(await page.locator('.article-toc-list a').count(), 2);
    const toc = page.locator('.article-toc-list a').last();
    await toc.click();
    assert.match(page.url(), /#section-2-/);
    await page.goto(base + '/articles/missing-post');
    assert.equal((await page.request.get(base + '/articles/missing-post')).status(), 404);
    assert.ok(await page.getByRole('heading', { name: '未能找到文章' }).isVisible());
    const old = await page.request.get(base + '/article.html?post=design-system', { maxRedirects: 0 });
    assert.equal(old.status(), 308);
    assert.match(old.headers().location, /articles\/design-system/);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('admin authentication, direct upload, publish, download and update persist across page loads', async () => {
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    viewport: { width: 390, height: 900 },
  });
  const page = await context.newPage();
  try {
    assert.equal((await context.request.get(base + '/api/admin/inventory')).status(), 401);
    assert.equal(
      (
        await context.request.post(base + '/api/admin/uploads', {
          headers: { origin: base },
          data: { filename: 'x.md', size: 4, target: 'articles' },
        })
      ).status(),
      401,
    );
    assert.equal(
      (
        await context.request.post(base + '/api/admin/session', {
          headers: { origin: 'https://evil.example' },
          data: { password },
        })
      ).status(),
      403,
    );
    await page.goto(base + '/about');
    await page.getByRole('button', { name: 'Zhouc', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '后台入口' });
    await modal.waitFor();
    await page.getByLabel('后台密码').fill('wrong');
    await page.getByRole('button', { name: '进入', exact: true }).click();
    await page.getByRole('alert').waitFor();
    await page.getByLabel('后台密码').fill(password);
    await page.getByRole('button', { name: '进入', exact: true }).click();
    await page.getByRole('heading', { name: '内容管理', exact: true }).waitFor();
    assert.equal(await page.locator('#post-records li').count(), 5);
    const cookie = (await context.cookies()).find((item) => item.name === 'zhishi_admin');
    assert.ok(cookie.httpOnly);
    assert.equal(cookie.sameSite, 'Strict');
    await page.getByLabel('搜索文章').fill('设计');
    assert.equal(await page.locator('#post-records li').count(), 1);
    await page.getByLabel('搜索文章').fill('');
    await page.getByRole('button', { name: '上传新文章' }).click();
    const source =
      '---\ntitle: 测试上传笔记\ndate: 2026-12-08\n---\n\n# 测试上传笔记\n\n## 一段文字\n\n这是**新文章**。\n\n<script>window.bad=true</script>';
    await page
      .getByLabel('Markdown 文件')
      .setInputFiles({ name: '笔记.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
    await page.getByRole('button', { name: '发布文章', exact: true }).click();
    await page.getByText('文章已发布', { exact: true }).waitFor();
    const view = page.getByRole('link', { name: '查看文章', exact: true });
    const href = await view.getAttribute('href');
    assert.equal(fixture.stats.writes, 1);
    await view.click();
    await page.getByRole('heading', { name: '测试上传笔记', exact: true }).waitFor();
    assert.equal(await page.locator('.article-content strong').textContent(), '新文章');
    assert.equal(await page.evaluate(() => window.bad), undefined);
    await page.goto(base + '/admin');
    const record = page.locator('#post-records li').filter({ hasText: '测试上传笔记' });
    const download = await context.request.get(
      base + (await record.getByRole('link', { name: '下载 .md' }).getAttribute('href')),
    );
    assert.equal(download.status(), 200);
    assert.match(await download.text(), /测试上传笔记/);
    await record.getByRole('button', { name: '更新', exact: true }).click();
    await page.getByLabel('Markdown 文件').setInputFiles({
      name: '更新.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(
        '# 更新后的笔记\n\n## 继续\n\n内容已更新。' +
          (await download.text()).match(/\n\n<!-- zhishi-version: [^\n]+ -->\n$/)[0],
      ),
    });
    fixture.stats.revisionBytes = 512 * 1048576;
    try {
      await page.getByRole('button', { name: '更新文章', exact: true }).click();
      await page.getByText('文章已更新', { exact: true }).waitFor();
      await page.getByText(/历史版本已占用 512 MiB/).waitFor({ timeout: 5000 });
    } finally {
      delete fixture.stats.revisionBytes;
    }
    assert.equal(await page.getByRole('link', { name: '查看文章', exact: true }).getAttribute('href'), href);
    await page.getByRole('button', { name: '关于页面', exact: true }).click();
    await page.getByLabel('Markdown 文件').setInputFiles({
      name: '关于.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# 新的个人介绍\n\n这是**自我介绍**。'),
    });
    await page.getByRole('button', { name: '更新介绍', exact: true }).click();
    await page.getByText('介绍已更新', { exact: true }).waitFor();
    assert.equal(await page.getByText(/历史版本已占用/).count(), 0);
    await page.getByRole('link', { name: '查看介绍', exact: true }).click();
    await page.getByRole('heading', { name: '新的个人介绍', exact: true }).waitFor();
    assert.equal(await page.locator('.about-copy strong').textContent(), '自我介绍');
    await page.goto(base + '/admin');
    await page.getByRole('button', { name: '退出', exact: true }).click();
    await page.waitForURL('**/about');
    assert.equal((await context.request.get(base + '/api/admin/inventory')).status(), 401);
    assert.equal(
      (await fetch(base + '/api/admin/inventory', { headers: { cookie: cookie.name + '=' + cookie.value } }))
        .status,
      401,
    );
  } finally {
    await context.close();
  }
});

test('archive and restore keep the Markdown and toggle visibility in public routes', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await context.newPage();
  try {
    await login(page);
    await page.getByLabel('搜索文章').fill('design-system');
    const row = page.locator('#post-records li');
    await row.getByRole('button', { name: '下架', exact: true }).click();
    await page.getByRole('button', { name: '确认下架' }).click();
    await page.getByText('文章已下架', { exact: true }).waitFor();
    const article = '/articles/design-system';
    assert.equal((await context.request.get(base + article)).status(), 404);
    for (const route of ['/', '/articles', '/sitemap.xml', '/feed.xml']) {
      assert.ok(!(await (await context.request.get(base + route)).text()).includes(article), route);
    }
    await page.reload();
    await page.getByRole('combobox', { name: '发布状态', exact: true }).click();
    await page.getByRole('option', { name: '已下架', exact: true }).click();
    assert.equal(await row.count(), 1);
    const markdown = await context.request.get(
      base + (await row.getByRole('link', { name: '下载 .md' }).getAttribute('href')),
    );
    assert.equal(markdown.status(), 200);
    assert.match(await markdown.text(), /设计系统的真正意义/);
    await row.getByRole('button', { name: '恢复发布' }).click();
    await page.getByText('文章已恢复发布').waitFor();
    assert.equal((await context.request.get(base + article)).status(), 200);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally {
    await context.close();
  }
});

test('stale edit conflicts and unavailable database never report successful publish', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await login(page);
    const source = '# 竞争更新\n\n这份更新会先写入。';
    const size = Buffer.byteLength(source);
    const expectedVersion = (
      await (await context.request.get(base + '/api/admin/inventory')).json()
    ).posts.find((p) => p.id === 'design-system').updatedAt;
    const a = await request(page, '/api/admin/uploads', {
      filename: 'a.md',
      size,
      target: 'articles',
      confirmOverwrite: true,
      id: 'design-system',
      expectedVersion,
    });
    const b = await request(page, '/api/admin/uploads', {
      filename: 'a.md',
      size,
      target: 'articles',
      confirmOverwrite: true,
      id: 'design-system',
      expectedVersion,
    });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    for (const value of [a, b])
      assert.ok((await fetch(value.body.signedUrl, { method: 'PUT', body: source })).ok);
    const first = await request(page, '/api/admin/publish', { ticket: a.body.ticket });
    assert.equal(first.status, 200, JSON.stringify(first));
    const late = await request(page, '/api/admin/uploads', {
      filename: 'late.md',
      size,
      target: 'articles',
      id: 'design-system',
      expectedVersion,
    });
    assert.equal(late.status, 409);
    const second = await request(page, '/api/admin/publish', { ticket: b.body.ticket });
    assert.equal(second.status, 409);
    assert.equal((await request(page, '/api/admin/publish', { ticket: a.body.ticket + 'x' })).status, 400);
    const draft = await request(page, '/api/admin/uploads', {
      filename: 'retry.md',
      size,
      target: 'articles',
    });
    await fetch(draft.body.signedUrl, { method: 'PUT', body: source });
    fixture.setFailWrites(true);
    const failed = await request(page, '/api/admin/publish', { ticket: draft.body.ticket });
    assert.equal(failed.status, 422);
    assert.match(failed.body.error, /保存状态暂无法确认/);
    fixture.setFailWrites(false);
    const owner = crypto.randomUUID();
    await fixture.db.query("select zhishi_maintenance('cleanup',$1)", [owner]);
    try {
      const blocked = await request(page, '/api/admin/publish', { ticket: draft.body.ticket });
      assert.equal(blocked.status, 503);
      assert.match(blocked.body.error, /正在维护/);
    } finally {
      await fixture.db.query("select zhishi_maintenance('release',$1)", [owner]);
    }
    const retry = await request(page, '/api/admin/publish', { ticket: draft.body.ticket });
    assert.equal(retry.status, 200, JSON.stringify(retry));
    assert.equal(
      (await request(page, '/api/admin/uploads', { filename: 'wrong.html', size: 1, target: 'articles' }))
        .status,
      400,
    );
  } finally {
    fixture.setFailWrites(false);
    await context.close();
  }
});

test('login attempts are limited durably across independent browser contexts', async () => {
  await fixture.db.exec('delete from zhishi_login_limits');
  for (let i = 0; i < 10; i++) {
    const context = await browser.newContext();
    try {
      const response = await context.request.post(base + '/api/admin/session', {
        headers: { origin: base },
        data: { password: 'wrong' },
      });
      assert.equal(response.status(), 401);
    } finally {
      await context.close();
    }
  }
  const context = await browser.newContext();
  try {
    const response = await context.request.post(base + '/api/admin/session', {
      headers: { origin: base },
      data: { password },
    });
    assert.equal(response.status(), 429);
    assert.equal(response.headers()['retry-after'], '600');
    await fixture.db.exec("update zhishi_login_limits set window_start=now()-interval '11 minutes'");
    const retry = await context.request.post(base + '/api/admin/session', {
      headers: { origin: base },
      data: { password },
    });
    assert.equal(retry.status(), 200);
  } finally {
    await context.close();
  }
});

test('archive paginates persisted records and clamps out-of-range pages', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    for (let i = 0; i < 17; i++)
      await fixture.db.query(
        "insert into zhishi_posts(slug,title,published_on,markdown) values($1,$2,'2024-01-01','text')",
        ['pagination-' + i, '分页测试 ' + i],
      );
    const total = (await fixture.db.query('select count(*)::int as count from zhishi_posts')).rows[0].count;
    await page.goto(base + '/articles');
    assert.equal(await page.locator('.archive-card').count(), 15);
    await page.getByRole('link', { name: '下一页', exact: true }).click();
    assert.match(page.url(), /page=2/);
    assert.equal(await page.locator('.archive-card').count(), total - 15);
    assert.equal(await page.locator('.pagination-info').textContent(), '第 2 / 2 页');
    await page.goto(base + '/articles?page=999');
    assert.match(page.url(), /page=2/);
    await login(page);
    await page.getByLabel('搜索文章').fill('pagination-');
    await page.getByText('匹配 17 / ' + total + ' 篇').waitFor();
    await page.getByRole('button', { name: '下一页' }).click();
    await page.waitForFunction(() => document.querySelectorAll('#post-records li').length === 7);
  } finally {
    await fixture.db.query("delete from zhishi_posts where slug like 'pagination-%'");
    await context.close();
  }
});

test('reader, metadata and RSS keep literal text and valid links', async () => {
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  try {
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,published_on,markdown,html) values('reader-check',$1,'2026-12-13','source',$2)",
      [
        'A & B <test>',
        '<h2 id="same">A &amp; <strong>B</strong></h2><pre>raw text</pre><h2 id="same">again</h2>',
      ],
    );
    await page.goto(base + '/articles/reader-check');
    await page.locator('.code-copy-btn').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'raw text');
    assert.equal(await page.locator('.article-toc-list a').first().textContent(), 'A & B');
    assert.equal(await page.locator('.article-toc-list a').last().getAttribute('href'), '#same-2');
    assert.match(await page.locator('meta[property="og:image"]').getAttribute('content'), /riverside/);
    assert.match(await page.locator('link[rel="canonical"]').getAttribute('href'), /reader-check/);
    assert.equal(
      JSON.parse(await page.locator('script[type="application/ld+json"]').textContent()).headline,
      'A & B <test>',
    );
    const feed = await page.evaluate(async () => {
      const doc = new DOMParser().parseFromString(await (await fetch('/feed.xml')).text(), 'application/xml');
      return [
        !!doc.querySelector('parsererror'),
        [...doc.querySelectorAll('item')]
          .find((n) => n.querySelector('link')?.textContent.endsWith('/reader-check'))
          ?.querySelector('title')?.textContent,
        [...doc.querySelectorAll('pubDate')].every((n) => Number.isFinite(Date.parse(n.textContent))),
      ];
    });
    assert.deepEqual(feed, [false, 'A & B <test>', true]);
  } finally {
    await fixture.db.query("delete from zhishi_posts where slug='reader-check'");
    await context.close();
  }
});

test('retry replaces a missing or truncated draft without changing the publication id', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  await fixture.db.exec('delete from zhishi_login_limits');
  await login(page);
  const ids = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/api/admin/uploads')) ids.push(req.postDataJSON().operation);
  });
  const previous = new Set(fixture.objects.keys());
  t.after(async () => {
    for (const key of fixture.objects.keys()) if (!previous.has(key)) fixture.objects.delete(key);
    if (ids.length) await fixture.db.query('delete from zhishi_posts where slug=$1', [ids[0]]);
    await fixture.db.exec('delete from zhishi_login_limits');
  });
  await page.getByRole('button', { name: '上传新文章' }).click();
  await page.getByLabel('Markdown 文件').setInputFiles({
    name: 'retry.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Retry draft\n\nComplete body'),
  });
  const submit = page.getByRole('button', { name: '发布文章', exact: true });
  for (const missing of [true, false]) {
    await page.route(
      '**/api/admin/publish',
      async (route) => {
        for (const [key, obj] of fixture.objects) {
          if (previous.has(key)) continue;
          if (missing) fixture.objects.delete(key);
          else obj.bytes = obj.bytes.subarray(0, 1);
        }
        await route.continue();
      },
      { times: 1 },
    );
    const reply = page.waitForResponse((r) => r.url().endsWith('/api/admin/publish'));
    await submit.click();
    assert.equal((await (await reply).json()).code, 'INVALID_TICKET');
  }
  await submit.click();
  await page.getByText('文章已发布', { exact: true }).waitFor();
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 1);
  assert.equal(await page.getByText('查看文章', { exact: true }).getAttribute('href'), '/articles/' + ids[0]);
});

test('an expired ticket can be retried and a stale about edit is refused', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await login(page);
    const previous = (await (await context.request.get(base + '/api/admin/inventory')).json()).profile
      .updatedAt;
    await page.getByRole('button', { name: '关于页面', exact: true }).click();
    await page.getByLabel('Markdown 文件').setInputFiles({
      name: 'retry.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# About\n\nUpdated'),
    });
    await page.route(
      '**/api/admin/publish',
      (route) => route.fulfill({ status: 400, json: { code: 'INVALID_TICKET', error: 'expired' } }),
      { times: 1 },
    );
    let uploads = 0;
    page.on('request', (req) => {
      if (req.method() === 'PUT' && req.url().includes('/object/upload/sign/')) uploads++;
    });
    page.on('dialog', (dialog) => dialog.accept());
    const submit = page.getByRole('button', { name: '更新介绍', exact: true });
    await submit.click();
    await page.getByText('expired').waitFor();
    await submit.click();
    await page.getByText('介绍已更新').waitFor();
    assert.equal(uploads, 2);
    const stale = await request(page, '/api/admin/uploads', {
      filename: 'about.md',
      target: 'about',
      size: 42,
      expectedVersion: previous ?? null,
    });
    assert.equal(stale.status, 409);
  } finally {
    await context.close();
  }
});

test('offline draft after reload requires consent, history remains downloadable, failed list refresh keeps saved visibility', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(7500);
  try {
    await login(page);
    const link = '/api/admin/markdown?id=design-system';
    const original = await (await page.request.get(base + link)).text();
    assert.match(original, /zhishi-version: articles\/design-system /);
    await fixture.db.query(
      "update zhishi_posts set title='New version', markdown='New body',html='<p>New body</p>',sections=null,updated_at=now() where slug='design-system'",
    );
    await page.reload();
    const row = page.locator('#post-records li').filter({ hasText: 'New version' });
    await row.getByRole('button', { name: '更新', exact: true }).click();
    await page.getByLabel('Markdown 文件').setInputFiles({
      name: 'old.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(original.replaceAll('\n', '\r\n')),
    });
    let prompt = '';
    page.once('dialog', async (dialog) => {
      prompt = dialog.message();
      await dialog.dismiss();
    });
    const submit = page.getByRole('button', { name: '更新文章', exact: true });
    await submit.click();
    await page.getByText(/已取消覆盖/).waitFor();
    assert.match(prompt, /过期/);
    assert.match(await (await page.request.get(base + link)).text(), /New body/);
    page.once('dialog', (dialog) => dialog.accept());
    await submit.click();
    await page.getByText('文章已更新', { exact: true }).waitFor();
    const history = await (await page.request.get(base + link + '&history=1')).json();
    assert.equal(history.items[0].title, 'New version');
    const old = await page.request.get(base + link + '&revision=' + history.items[0].id);
    assert.match(await old.text(), /New body/);
    await page.reload();
    await page.route('**/api/admin/inventory*', (r) =>
      r.fulfill({ status: 503, json: { error: 'offline' } }),
    );
    const record = page
      .locator('#post-records li')
      .filter({ hasText: 'design-system' })
      .or(page.locator('#post-records li').filter({ has: page.locator('a[href*="id=design-system"]') }));
    await record.getByRole('button', { name: '下架', exact: true }).click();
    await page.getByRole('button', { name: '确认下架' }).click();
    await page.getByText(/文章已下架，清单刷新失败/).waitFor();
    await record.getByRole('button', { name: '恢复发布' }).waitFor();
    assert.equal((await page.request.get(base + '/articles/design-system')).status(), 404);
  } finally {
    await page.close();
  }
});

test('large downloads preserve Unicode across streaming chunks', async () => {
  const page = await browser.newPage();
  try {
    await login(page);
    const source = 'x'.repeat(32767) + '😀' + 'y'.repeat(5 * 1024 * 1024);
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,published_on,markdown) values('download-check','Demo',current_date,$1)",
      [source],
    );
    const response = await page.request.get(base + '/api/admin/markdown?id=download-check');
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['content-length'], undefined);
    const text = await response.text();
    assert.ok(text.startsWith(source));
    assert.match(text.slice(source.length), /zhishi-version: articles\/download-check/);
  } finally {
    await page.close();
  }
});

test('invalid UTF-8 and local images leave the draft editable without publishing', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const writes = fixture.stats.writes;
    await page.getByRole('button', { name: '上传新文章' }).click();
    for (const [buffer, message] of [
      [Buffer.from([255, 255]), '请将原稿另存为 UTF-8'],
      [Buffer.from('Text\n\n![photo](./photo.jpg)'), '图片无法从本地路径上传'],
    ]) {
      await page
        .getByLabel('Markdown 文件')
        .setInputFiles({ name: 'bad.md', mimeType: 'text/markdown', buffer });
      await page.getByRole('button', { name: '发布文章', exact: true }).click();
      await page.getByText(message).waitFor();
      assert.equal(fixture.stats.writes, writes);
    }
  } finally {
    await page.close();
  }
});
test('revision cursor reaches older snapshots without repeating entries', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec(
      "delete from zhishi_login_limits;insert into zhishi_revisions(target,title,markdown,updated_at) select 'articles/page-test','test','body',now() from generate_series(1,22)",
    );
    await login(page);
    const url = base + '/api/admin/markdown?id=page-test&history=1';
    fixture.setRowLimit(7);
    const a = await (await page.request.get(url)).json();
    assert.equal(a.items.length, 20);
    assert.equal(a.more, true);
    const b = await (await page.request.get(url + '&before=' + a.items.at(-1).id)).json();
    assert.equal(b.more, false);
    assert.equal(new Set([...a.items, ...b.items].map((r) => r.id)).size, 22);
    fixture.skipNextRevision();
    assert.equal((await page.request.get(url)).status(), 503, 'missing row between two cursor pages');
    assert.equal((await page.request.get(url + '&before=-1')).status(), 400);
    for (const field of ['target', 'id', 'updated_at', 'title']) {
      fixture.omitNextField('zhishi_revisions', field);
      assert.equal((await page.request.get(url)).status(), 503, field);
    }
  } finally {
    fixture.setRowLimit(Infinity);
    await fixture.db.exec("delete from zhishi_revisions where target='articles/page-test'");
    await page.close();
  }
});
test('restore exact snapshots atomically, reject stale restores and cross-target drafts after appended text', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
  page.setDefaultTimeout(8500);
  const id = 'history-check',
    title = 'x'.repeat(78);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,published_on,markdown,excerpt,reading_time,html,updated_at) values($1,$2,'2023-02-02','Original text','Saved intro','12 分钟','<p>Original text</p>','2023-02-03')",
      [id, title],
    );
    await fixture.db.query(
      "update zhishi_posts set title='Later',published_on='2026-01-01',markdown='New text',html='<p>New text</p>',updated_at=now(),archived_at=now() where slug=$1",
      [id],
    );
    await login(page);
    const link = base + '/api/admin/markdown?id=' + id;
    const snapshot = await (await page.request.get(link + '&history=1')).json();
    const revision = snapshot.items[0].id;
    const current = (await (await page.request.get(link)).text()).match(/history-check (\S+) export-v3/)[1];
    const before = fixture.stats.writes;
    fixture.truncateNextRead('zhishi_revisions');
    assert.equal((await page.request.get(link + '&revision=' + revision)).status(), 503);
    fixture.truncateNextRead('zhishi_revisions');
    const missing = await request(page, '/api/admin/restore', {
      revision,
      target: 'articles/' + id,
      expectedVersion: current,
    });
    assert.equal(missing.status, 503);
    assert.equal(fixture.stats.writes, before);
    for (const field of ['markdown', 'target', 'updated_at', 'sections']) {
      fixture.omitNextField('zhishi_revisions', field);
      const broken = await page.request.get(link + '&revision=' + revision);
      assert.equal(broken.status(), 503, field);
      assert.equal(broken.headers()['content-disposition'], undefined);
    }
    await fixture.db.query(
      'update zhishi_revisions set sections=\'[{"heading":"Missing blocks"}]\',html=null where id=$1',
      [revision],
    );
    const invalid = await request(page, '/api/admin/restore', {
      revision,
      target: 'articles/' + id,
      expectedVersion: current,
    });
    assert.equal(invalid.status, 503);
    assert.equal(fixture.stats.writes, before);
    await fixture.db.query(
      "update zhishi_revisions set sections=null,html='<p>Original text</p>' where id=$1",
      [revision],
    );
    for (const field of [
      'markdown',
      'html',
      'published_on',
      'sections',
      'excerpt',
      'reading_time',
      'title',
    ]) {
      fixture.omitNextField('zhishi_revisions', field);
      const rejected = await request(page, '/api/admin/restore', {
        revision,
        target: 'articles/' + id,
        expectedVersion: current,
      });
      assert.equal(rejected.status, 503, field);
      assert.equal(fixture.stats.writes, before);
    }
    const row = page.locator('#post-records li').filter({ has: page.locator('a[href*="id=history-check"]') });
    await row.getByRole('button', { name: '更新', exact: true }).click();
    const wrong = await (await page.request.get(base + '/api/admin/markdown?id=design-system')).text();
    await page.getByLabel('Markdown 文件').setInputFiles({
      name: 'wrong.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(wrong + '\n' + '追加内容'.repeat(400)),
    });
    await page.getByRole('button', { name: '更新文章', exact: true }).click();
    await page.getByText(/属于其他文章/).waitFor();
    await page.getByText('历史版本', { exact: true }).click();
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: '恢复此版本' }).click();
    await page.getByText('已恢复历史版本', { exact: true }).waitFor();
    const restored = (
      await fixture.db.query(
        'select title,published_on::text as day,excerpt,markdown,html,reading_time,archived_at is not null as archived from zhishi_posts where slug=$1',
        [id],
      )
    ).rows[0];
    assert.deepEqual(restored, {
      title,
      day: '2023-02-02',
      excerpt: 'Saved intro',
      markdown: 'Original text',
      html: '<p>Original text</p>',
      reading_time: '12 分钟',
      archived: true,
    });
    assert.equal((await page.request.get(base + '/articles/' + id)).status(), 404);
    assert.equal((await (await page.request.get(link + '&history=1')).json()).items[0].title, 'Later');
    const stale = await request(page, '/api/admin/restore', {
      revision,
      target: 'articles/' + id,
      expectedVersion: '2020-01-01T00:00:00Z',
    });
    assert.equal(stale.status, 409);
    assert.equal(
      (
        await request(page, '/api/admin/restore', {
          revision,
          target: 'about',
          expectedVersion: '2020-01-01T00:00:00Z',
        })
      ).status,
      404,
    );
  } finally {
    await fixture.db.query('delete from zhishi_posts where slug=$1', [id]);
    await page.close();
  }
});
test('restoring empty legacy render fields rebuilds a readable article and preserves the source', async () => {
  const page = await browser.newPage();
  const id = 'empty-render';
  const target = 'articles/' + id;
  const source = '---\ntitle: Original\n---\n\nOriginal body';
  let expectedVersion = '2024-01-01T00:00:00Z';
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,published_on,markdown,html,updated_at) values($1,'Current','2024-01-01','Now','<p>Now</p>',$2)",
      [id, expectedVersion],
    );
    await login(page);
    for (const [html, sections] of [
      [null, '[]'],
      [null, '[{"heading":"","blocks":[]}]'],
      ['  ', '[{"heading":" ","blocks":["  ",""]}]'],
      ['  ', null],
      ['', '[]'],
    ]) {
      const { rows } = await fixture.db.query(
        "insert into zhishi_revisions(target,title,published_on,markdown,html,sections,updated_at) values($1,'Original','2023-01-01',$2,$3,$4,'2023-01-01') returning id",
        [target, source, html, sections],
      );
      const historical = await page.request.get(
        base + '/api/admin/markdown?id=' + id + '&revision=' + rows[0].id,
      );
      assert.ok((await historical.text()).startsWith(source + '\n\n<!-- zhishi-version:'));
      const restored = await request(page, '/api/admin/restore', {
        target,
        revision: Number(rows[0].id),
        expectedVersion,
      });
      assert.equal(restored.status, 200);
      expectedVersion = restored.body.updatedAt;
      await page.goto(base + '/' + target);
      assert.equal(await page.locator('.article-content').textContent({ timeout: 4000 }), 'Original body');
      const download = await page.request.get(base + '/api/admin/markdown?id=' + id);
      assert.ok((await download.text()).startsWith(source + '\n\n<!-- zhishi-version:'));
    }
  } finally {
    await fixture.db.query('delete from zhishi_posts where slug=$1', [id]);
    await fixture.db.query('delete from zhishi_revisions where target=$1', [target]);
    await page.close();
  }
});
test('current downloads require a complete identified article or profile', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await fixture.db.exec(
      "insert into zhishi_profile(id,title,markdown,html) values (1,'Profile','Text','<p>Text</p>') on conflict do nothing",
    );
    await login(page);
    for (const [table, query, key] of [
      ['zhishi_posts', 'id=design-system', 'slug'],
      ['zhishi_profile', 'target=about', 'id'],
    ]) {
      const url = base + '/api/admin/markdown?' + query;
      fixture.truncateNextRead(table);
      const truncated = await page.request.get(url);
      assert.equal(truncated.status(), 503, table);
      assert.equal(truncated.headers()['content-disposition'], undefined);
      for (const field of [key, 'markdown', 'title', 'updated_at']) {
        fixture.omitNextField(table, field);
        const broken = await page.request.get(url);
        assert.equal(broken.status(), 503, table + '.' + field);
        assert.equal(broken.headers()['content-disposition'], undefined);
      }
      assert.match(await (await page.request.get(url)).text(), /zhishi-version:/);
    }
  } finally {
    await page.close();
  }
});

test('incomplete profile summaries cannot pass as an unedited default profile', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec(
      "delete from zhishi_login_limits; insert into zhishi_profile(id,title,markdown,html) values(1,'Bio','bio','<p>bio</p>') on conflict do nothing",
    );
    await login(page);
    fixture.truncateNextRead('zhishi_profile');
    assert.equal((await page.request.get(base + '/api/admin/inventory')).status(), 503);
    for (const field of ['updated_at', 'excerpt', 'title']) {
      fixture.omitNextField('zhishi_profile', field);
      assert.equal((await page.request.get(base + '/api/admin/inventory')).status(), 503, field);
    }
    assert.equal((await page.request.get(base + '/api/admin/inventory')).status(), 200);
  } finally {
    await page.close();
  }
});

test('publication verification never infers visibility from a missing archive field', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec(
      "delete from zhishi_login_limits; insert into zhishi_posts(slug,title,published_on,markdown,archived_at) values('verify-hidden','Hidden',current_date,'text',now())",
    );
    await login(page);
    const url = base + '/api/admin/publish?verify=verify-hidden';
    fixture.truncateNextRead('zhishi_posts');
    assert.equal((await page.request.get(url)).status(), 503);
    for (const field of ['archived_at', 'updated_at', 'title']) {
      fixture.omitNextField('zhishi_posts', field);
      assert.equal((await page.request.get(url)).status(), 503, field);
    }
    assert.equal((await (await page.request.get(url)).json()).archived, true);
    await fixture.db.exec("update zhishi_posts set title='Revised' where slug='verify-hidden'");
    fixture.truncateNextRead('zhishi_revisions');
    assert.equal((await page.request.get(url)).status(), 503);
    for (const field of ['id', 'target']) {
      fixture.omitNextField('zhishi_revisions', field);
      assert.equal((await page.request.get(url)).status(), 503, field);
    }
    assert.equal((await (await page.request.get(url)).json()).edited, true);
  } finally {
    await fixture.db.exec(
      "delete from zhishi_posts where slug='verify-hidden'; delete from zhishi_revisions where target='articles/verify-hidden'",
    );
    await page.close();
  }
});

test('public pages reject missing body or pagination fields instead of serving partial content', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await fixture.db.exec(
    "insert into zhishi_posts(slug,title,published_on,markdown,html) values('check-body','Body',current_date,'content','<p>content</p>')",
  );
  t.after(() => fixture.db.exec("delete from zhishi_posts where slug='check-body'"));
  await fixture.db.exec(
    "insert into zhishi_profile(id,title,markdown,html) values(1,'Bio','bio','<p>bio</p>') on conflict do nothing",
  );
  for (const [path, table, fields] of [
    ['/articles/check-body', 'zhishi_read_post', ['sections', 'html', 'page', 'pages', 'full_length']],
    ['/about', 'zhishi_profile', ['html']],
  ]) {
    fixture.truncateNextRead(table);
    await page.goto(base + path);
    await page.getByRole('heading', { name: '暂时无法读取内容' }).waitFor();
    for (const field of fields) {
      fixture.omitNextField(table, field);
      await page.goto(base + path);
      await page.getByRole('heading', { name: '暂时无法读取内容' }).waitFor();
    }
    await page.getByRole('button', { name: '重新加载' }).click();
    await page.locator(path === '/about' ? '.about-copy' : '.article-content').waitFor();
  }
  // Legacy sections and rendered HTML are alternatives. An explicitly null
  // pair has neither, even when the RPC returned every expected key.
  for (const html of [null, '  ']) {
    await fixture.db.query("update zhishi_posts set html=$1 where slug='check-body'", [html]);
    await page.goto(base + '/articles/check-body');
    await page.getByRole('heading', { name: '暂时无法读取内容' }).waitFor();
  }
  await fixture.db.exec("update zhishi_posts set html='<p>Restored body</p>' where slug='check-body'");
  await page.getByRole('button', { name: '重新加载' }).click();
  await page.locator('.article-content').getByText('Restored body').waitFor();
  // Only a missing profile row should use the built-in introduction.
  const {
    rows: [profile],
  } = await fixture.db.query('select html from zhishi_profile where id=1');
  try {
    for (const html of ['', '  ']) {
      await fixture.db.query('update zhishi_profile set html=$1 where id=1', [html]);
      await page.goto(base + '/about');
      await page.getByRole('heading', { name: '暂时无法读取内容' }).waitFor();
    }
  } finally {
    await fixture.db.query('update zhishi_profile set html=$1 where id=1', [profile.html]);
  }
  await page.getByRole('button', { name: '重新加载' }).click();
  await page.locator('.about-copy').waitFor();
});

test('long uninterrupted titles wrap in home, archive and article', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,published_on,markdown,html) values('wide-check',$1,'2099-01-01','body','<p>Text</p>')",
      ['W'.repeat(90)],
    );
    for (const width of [320, 390, 1024]) {
      await page.setViewportSize({ width, height: 780 });
      for (const path of ['/', '/articles', '/articles/wide-check']) {
        await page.goto(base + path);
        await page.evaluate(() => document.fonts.ready);
        assert.ok(
          await page.evaluate(() => {
            const el = document.querySelector('.post-title,.archive-title,.reading-column h1');
            return (
              el.textContent.includes('W'.repeat(90)) &&
              document.documentElement.scrollWidth <= innerWidth &&
              el.scrollWidth <= el.clientWidth + 1
            );
          }),
          path + ' at ' + width,
        );
      }
    }
  } finally {
    await fixture.db.query("delete from zhishi_posts where slug='wide-check'");
    await page.close();
  }
});
test('last filtered page recovers after failed fetch without false empty message', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
  page.setDefaultTimeout(8500);
  try {
    await fixture.db.exec(
      "insert into zhishi_posts(slug,title,published_on,markdown) select 'boundary-'||i,'Boundary '||i,'2025-01-01','text' from generate_series(1,11) i",
    );
    await login(page);
    await page.getByLabel('搜索文章').fill('boundary-');
    await page.locator('.stat-button').filter({ hasText: '已发布' }).click();
    await page.getByText(/匹配 11 /).waitFor();
    await page.getByRole('button', { name: '下一页' }).click();
    await page.waitForFunction(() => document.querySelectorAll('#post-records li').length === 1);
    await page.route(
      '**/api/admin/inventory*',
      (r) => r.fulfill({ status: 503, json: { error: 'offline' } }),
      { times: 1 },
    );
    await page.getByRole('button', { name: '下架', exact: true }).click();
    await page.getByRole('button', { name: '确认下架', exact: true }).click();
    await page.getByText('清单读取失败，请重试。').waitFor();
    assert.equal(await page.getByText('没有匹配的文章。').count(), 0);
    await page.getByRole('button', { name: '重新读取' }).click();
    await page.waitForFunction(() => document.querySelectorAll('#post-records li').length === 10);
    assert.equal(await page.locator('.studio-pagination').count(), 0);
  } finally {
    await fixture.db.exec("delete from zhishi_posts where slug like 'boundary-%'");
    await page.close();
  }
});

test('returning to a refreshed search before the status receipt does not count the change twice', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8500);
  const committed = Promise.withResolvers();
  const resume = Promise.withResolvers();
  try {
    // Keep the archived row and the subsequent search distinct even when
    // multiple inserts share the same clock timestamp.
    await fixture.db.exec(`
      delete from zhishi_login_limits;
      insert into zhishi_posts(slug,title,published_on,markdown,created_at)
      select 'delayed-'||i,'Delayed '||i,'2025-01-01','text',
             timestamptz '2025-01-01Z' + i * interval '1 second'
      from generate_series(1,12) i
    `);
    await login(page);
    const search = page.getByLabel('搜索文章');
    await search.fill('delayed-');
    await page.locator('.stat-button').filter({ hasText: '已发布' }).click();
    await page.getByText(/匹配 12 /).waitFor();
    await page.route('**/api/admin/posts/status', async (route) => {
      const response = await route.fetch();
      committed.resolve();
      await resume.promise;
      await route.fulfill({ response });
    });
    await page.getByRole('button', { name: '下架', exact: true }).first().click();
    await page.getByRole('button', { name: '确认下架', exact: true }).click();
    await committed.promise;
    await search.fill('delayed-11');
    await page.getByText(/匹配 1 /).waitFor();
    await page.getByRole('heading', { name: 'Delayed 11', exact: true }).waitFor();
    await search.fill('delayed-');
    await page.getByText(/匹配 11 /).waitFor();
    const stats = page.locator('.studio-stats dd');
    const counts = await stats.allTextContents();
    await page.route('**/api/admin/inventory*', (r) =>
      r.fulfill({ status: 503, json: { error: 'offline' } }),
    );
    resume.resolve();
    await page.getByText(/清单刷新失败/).waitFor();
    assert.deepEqual(await stats.allTextContents(), counts);
    assert.equal(await page.locator('.studio-pagination').count(), 1);
  } finally {
    resume.resolve();
    await page.close();
    await fixture.db.exec("delete from zhishi_posts where slug like 'delayed-%'");
  }
});

test('search while archiving', () => searchWhileArchiving(false));
test('search while archiving with failed refresh', () => searchWhileArchiving(true));
test('a completed search cannot keep stale actions after archiving with failed refresh', () =>
  searchWhileArchiving(true, true));
async function searchWhileArchiving(failRefresh, settled = false) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await fixture.db.exec(
      "delete from zhishi_login_limits;insert into zhishi_posts(slug,title,published_on,markdown) select 'boundary-'||i,'Boundary '||i,'2025-01-01','text' from generate_series(10,20) i",
    );
    await login(page);
    await page.getByLabel('搜索文章').fill('boundary-');
    await page.getByText(/匹配 11 /).waitFor();
    const firstId = await page
      .locator('#post-records a[download]')
      .first()
      .evaluate((a) => new URL(a.href).searchParams.get('id'));
    let resume;
    const blocked = new Promise((r) => (resume = r));
    await page.route('**/api/admin/posts/status', async (r) => {
      await blocked;
      await r.continue();
    });
    await page.getByRole('button', { name: '下架', exact: true }).first().click();
    await page.getByRole('button', { name: '确认下架', exact: true }).click();
    if (failRefresh) {
      if (settled) {
        await page.getByLabel('搜索文章').fill(firstId);
        await page.getByText(/匹配 1 /).waitFor();
        await page.route('**/api/admin/inventory*verify=*', (r) =>
          r.fulfill({ status: 503, json: { error: 'offline' } }),
        );
        resume();
        await page.getByText(/清单刷新失败/).waitFor();
        assert.equal(await page.getByRole('button', { name: '下架', exact: true }).count(), 0);
        await page.getByRole('button', { name: '重新读取' }).click();
        await page.getByRole('button', { name: '恢复发布' }).waitFor();
        return;
      }
      let release;
      const pendingSearch = new Promise((resolve) => (release = resolve));
      await page.route('**/api/admin/inventory*', async (route) => {
        if (new URL(route.request().url()).searchParams.has('verify'))
          return route.fulfill({ status: 503, json: { error: 'offline' } });
        await pendingSearch;
        await route.continue();
      });
      const started = page.waitForRequest((r) => r.url().includes('q=design-system'));
      await page.getByLabel('搜索文章').fill('design-system');
      await started;
      resume();
      try {
        await page.getByText(/清单刷新失败/).waitFor();
      } finally {
        release();
      }
      await page.getByRole('button', { name: '重新读取' }).click();
      await page.getByText(/匹配 1 /).waitFor();
      assert.equal(await page.locator('#post-records li').count(), 1);
      return;
    }
    await page.getByLabel('搜索文章').fill('design-system');
    await page.waitForFunction(() => document.querySelectorAll('#post-records li').length === 1);

    const refreshed = page.waitForResponse((r) => r.url().includes('/api/admin/inventory?'));
    resume();
    const response = await refreshed;
    assert.equal(new URL(response.url()).searchParams.get('q'), 'design-system');
    await page.getByText(/匹配 1 /).waitFor();
    assert.equal(await page.locator('#post-records li').count(), 1);
    assert.equal(await page.locator('#post-records a[href*="id=design-system"]').count(), 1);
  } finally {
    await page.close();
    await fixture.db.exec("delete from zhishi_posts where slug like 'boundary-%'");
  }
}

test('section images and old sanitized fragment links survive rendering and export', async () => {
  const page = await browser.newPage();
  const src = 'https://media.example/storage/v1/object/public/zhishi-blog-media/folder/image.webp';
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,markdown,published_on,sections) values ('section-review','Review','source','2026-05-01',$1)",
      [
        JSON.stringify([
          {
            heading: 'Test',
            blocks: [
              { src, alt: 'Review' },
              { src: 'assets/riverside.jpg', alt: 'Local' },
              { src: '/assets/riverside.jpg ', alt: 'Trailing space' },
              { src: '/assets/sub\\file.png', alt: 'Backslash' },
              { src: 'https://media.example/a.\tpng', alt: 'Tab' },
              { src: 'https://media.example/p[1].png?w[]=240&h=100', alt: 'Size "A" & <B>' },
            ],
          },
        ]),
      ],
    );
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,markdown,published_on,html) values ('link-review','Review','source','2026-05-01',$1)",
      ['<a href="#test">inline</a><h2 id="user-content-test">Heading</h2>'],
    );
    await login(page);
    const raw = await (await page.request.get(base + '/api/admin/markdown?id=section-review')).text();
    assert.ok(raw.includes('![Review](<' + src + '>)'));
    assert.ok(raw.includes('![Local](</assets/riverside.jpg>)'));
    await page.route('https://media.example/**', (route) => route.abort());
    await page.goto(base + '/articles/section-review');
    assert.equal(await page.locator('img[alt=Review]').getAttribute('src'), src);
    assert.equal(await page.locator('img[alt=Local]').getAttribute('src'), '/assets/riverside.jpg');
    // Compare the URLs the browser actually resolves on both sides of a
    // download/reimport, including literal brackets in path and query.
    const figures = () =>
      page
        .locator('.article-content img')
        .evaluateAll((images) => images.map((image) => [image.src, image.alt]));
    const original = await figures();
    assert.equal(original.length, 6);
    const { importMarkdown } = await import('../lib/markdown-import.mjs');
    const { readDraftSource } = await import('../lib/validation.mjs');
    const { article } = await importMarkdown(readDraftSource(raw).source, {
      filename: 'section.md',
      isStoredMedia: () => true,
    });
    await fixture.db.query("update zhishi_posts set html=$1, sections=null where slug='section-review'", [
      article.html,
    ]);
    await page.reload();
    assert.deepEqual(await figures(), original);
    await page.goto(base + '/articles/link-review');
    assert.equal(await page.getByText('inline', { exact: true }).getAttribute('href'), '#user-content-test');
  } finally {
    await page.close();
    await fixture.db.exec("delete from zhishi_posts where slug in ('link-review','section-review')");
  }
});

test('lost create response, reselecting the file after reload and replaying the receipt create one post', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(9000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const file = {
      name: 'lost.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Lost reply\n\nContent'),
    };
    const submit = async () => {
      await page.getByRole('button', { name: '上传新文章' }).click();
      await page.getByLabel('Markdown 文件').setInputFiles(file);
      await page.getByRole('button', { name: '发布文章', exact: true }).click();
    };
    let original, ticket;
    await page.route(
      '**/api/admin/publish',
      async (route) => {
        ticket = route.request().postDataJSON().ticket;
        original = await (await route.fetch()).json();
        await route.abort('failed');
      },
      { times: 1 },
    );
    await submit();
    await page.getByText(/连接中断/).waitFor();
    await page.reload();
    await submit();
    await page.getByText('此前已发布，已核对原记录。', { exact: true }).waitFor();
    assert.equal(await page.getByText('查看文章', { exact: true }).getAttribute('href'), original.href);
    const replay = await request(page, '/api/admin/publish', { ticket });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.href, original.href);
    assert.equal(
      (await fixture.db.query("select count(*)::int as n from zhishi_posts where title='Lost reply'")).rows[0]
        .n,
      1,
    );
  } finally {
    await page.close();
  }
});
test('cancellation revokes delayed login before the form can be reused', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(9000);
  let release;
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await page.goto(base + '/about');
    await page.getByRole('button', { name: 'Zhouc', exact: true }).click();
    const pending = new Promise((r) => (release = r));
    await page.route('**/api/admin/session', async (r) => {
      if (r.request().method() === 'POST') await pending;
      await r.continue();
    });
    const waiting = page.waitForRequest(
      (r) => r.url().endsWith('/api/admin/session') && r.method() === 'POST',
    );
    await page.getByLabel('后台密码').fill(password);
    await page.getByRole('button', { name: '进入', exact: true }).click();
    await waiting;
    await page.getByRole('button', { name: '取消', exact: true }).click();
    const revoked = page.waitForResponse(
      (r) => r.url().endsWith('/api/admin/session') && r.request().method() === 'DELETE',
    );
    release();
    assert.equal((await revoked).status(), 200);
    assert.equal(page.url(), base + '/about');
    assert.equal((await page.request.get(base + '/api/admin/inventory')).status(), 401);
  } finally {
    release?.();
    await page.close();
  }
});
test('all legacy posts retain metadata on unedited export and literal text and figures round trip', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(9000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const { readDraftSource } = await import('../lib/validation.mjs');
    const special = {
      id: 'special',
      title: 'Special',
      excerpt: 'A "quoted" excerpt',
      date: '2024-02-29',
      readingTime: '7 分钟',
      sections: [
        { heading: '', blocks: ['Intro'] },
        {
          heading: 'A * B',
          blocks: [
            '1. Text **literal**',
            '    Indented text',
            '\tTabbed *text*',
            { src: '/assets/riverside.jpg', alt: 'x] example', caption: '**Caption**' },
          ],
        },
        { heading: 'A * B', blocks: ['Repeated heading'] },
        { heading: 'A'.repeat(110), blocks: ['Long heading'] },
      ],
    };
    for (const post of [...require('../data/seed-posts.json'), special]) {
      const id = 'legacy-' + post.id;
      await fixture.db.query(
        'insert into zhishi_posts(slug,title,published_on,excerpt,reading_time,markdown,sections) values($1,$2,$3,$4,$5,$6,$7)',
        [id, post.title, post.date, post.excerpt, post.readingTime, 'old', JSON.stringify(post.sections)],
      );
      const bookmarks = async () => {
        await page.goto(base + '/articles/' + id);
        return page.locator('.article-content h2').evaluateAll((headings) => headings.map((h) => h.id));
      };
      const before = post === special ? await bookmarks() : [];
      const source = await (await page.request.get(base + '/api/admin/markdown?id=' + id)).text();
      const { version, target } = readDraftSource(source);
      const a = await request(page, '/api/admin/uploads', {
        target: 'articles',
        id,
        filename: 'roundtrip.md',
        size: Buffer.byteLength(source),
        expectedVersion: version,
        sourceVersion: version,
        sourceTarget: target,
      });
      assert.equal(a.status, 200, JSON.stringify(a));
      await fetch(a.body.signedUrl, { method: 'PUT', body: source });
      const result = await request(page, '/api/admin/publish', { ticket: a.body.ticket });
      assert.equal(result.status, 200, JSON.stringify(result));
      const r = (
        await fixture.db.query(
          'select title,excerpt,reading_time,html,published_on::text as day from zhishi_posts where slug=$1',
          [id],
        )
      ).rows[0];
      assert.deepEqual(
        [r.title, r.excerpt, r.reading_time, r.day],
        [post.title, post.excerpt, post.readingTime, post.date],
      );
      if (post === special) {
        assert.deepEqual(before, [
          'section-1',
          'section-2-a-b',
          'section-3-a-b',
          'section-4-' + 'a'.repeat(110),
        ]);
        assert.deepEqual(await bookmarks(), before);
        assert.match(r.html, /alt="x\] example"/);
        assert.ok(r.html.includes('1. Text **literal**'));
        assert.ok(r.html.includes('**Caption**'));
        assert.ok(r.html.includes('<p>    Indented text</p>'));
        assert.ok(r.html.includes('<p>\tTabbed *text*</p>'));
      }
    }
  } finally {
    await page.close();
  }
});
test('article and profile anchors resolve, unfinished fences keep provenance and mobile dialogs wrap', async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  page.setDefaultTimeout(9000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const { readDraftSource } = await import('../lib/validation.mjs');
    const body =
      '# Travel ![Cover](/assets/riverside.jpg)\n\n[Top](#travel)\n\n[Jump](#my-section)\n\n## My section\n\n[More](#my-section-1)\n\n## My section\n\n### Detail\n\n[Legacy](#heading-4)\n\n## Page Title\n\n[Section](#page-title)\n\n~~~js\nsample';
    let draft;
    for (const target of ['articles', 'about']) {
      const current = await (await page.request.get(base + '/api/admin/inventory')).json();
      const a = await request(page, '/api/admin/uploads', {
        target,
        expectedVersion: target === 'about' ? (current.profile.updatedAt ?? null) : null,
        confirmOverwrite: true,
        filename: 'review.md',
        size: Buffer.byteLength(body),
      });
      assert.equal(a.status, 200);
      await fetch(a.body.signedUrl, { method: 'PUT', body: body });
      const r = await request(page, '/api/admin/publish', { ticket: a.body.ticket });
      assert.equal(r.status, 200);
      await page.goto(base + r.body.href);
      assert.equal(await page.locator('.markdown-content img[alt=Cover]').count(), 1);
      const fragments = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll('.markdown-content a[href^="#"]'),
          (a) => document.getElementById(decodeURIComponent(a.hash.slice(1)))?.id,
        ),
      );
      assert.equal(fragments.length, 5);
      assert.deepEqual(fragments.slice(3), ['heading-4', 'section-3-page-title']);
      assert.equal(fragments[0], 'page-title');
      assert.ok(fragments.every(Boolean));
      assert.notEqual(fragments[1], fragments[2]);
      const src = await (
        await page.request.get(
          base +
            '/api/admin/markdown?' +
            (target === 'articles' ? 'id=' + r.body.href.split('/').pop() : 'target=about'),
        )
      ).text();
      assert.equal(readDraftSource(src).source, body);
      if (target === 'articles') {
        draft = src + '~~~\n\nAdded later';
        assert.equal(readDraftSource(draft).target, r.body.href.slice(1));
        assert.ok(!readDraftSource(draft).source.includes('zhishi-version'));
      }
    }
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,published_on,markdown) values('wrap-dialog',$1,'2026-12-15','sample')",
      ['M'.repeat(180)],
    );
    await page.goto(base + '/admin');
    await page.getByLabel('搜索文章').fill('wrap-dialog');
    await page
      .locator('#post-records li')
      .filter({ hasText: 'M'.repeat(50) })
      .getByRole('button', { name: '更新', exact: true })
      .click();
    assert.ok(await page.locator('dialog[open]').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await page
      .getByLabel('Markdown 文件')
      .setInputFiles({ name: 'wrong.md', mimeType: 'text/markdown', buffer: Buffer.from(draft) });
    await page.getByRole('button', { name: '更新文章', exact: true }).click();
    await page.getByText(/属于其他文章/).waitFor();
  } finally {
    await page.close();
  }
});

test('invalid HTTP successes retain the create operation and replay tracks edits and archiving', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const file = {
      name: 'receipt.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Verify receipt\n\nbody'),
    };
    const open = async () => {
      await page.getByRole('button', { name: '上传新文章' }).click();
      await page.getByLabel('Markdown 文件').setInputFiles(file);
    };
    const submit = page.getByRole('button', { name: '发布文章', exact: true });
    const pending = () =>
      page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('zhishi:pending:')));
    await open();
    let committed;
    const bad = [
      ['text/html', '<html>Unavailable</html>'],
      ['application/json', ''],
      ['application/json', '{}'],
      ['application/json', '{"href":"/about","title":"wrong","mediaCount":0,"replayed":false}'],
      ['application/json', '{"href":'],
    ];
    for (const [contentType, body] of bad) {
      await page.route(
        '**/api/admin/publish',
        async (route) => {
          if (body === '{"href":') committed = await (await route.fetch()).json();
          await route.fulfill({ status: 200, contentType, body });
        },
        { times: 1 },
      );
      const response = page.waitForResponse((r) => r.url().endsWith('/api/admin/publish'));
      await submit.click();
      await response;
      await page.getByText(/返回数据不完整|返回的发布目标不符/).waitFor();
      assert.equal(await page.locator('dialog[open]').count(), 1);
      assert.equal((await pending()).length, 1);
      assert.equal(await page.getByText('文章已发布', { exact: true }).count(), 0);
    }
    const id = committed.href.split('/').pop();
    const remembered = await pending();
    assert.equal(remembered[0][1], id);
    await fixture.db.query(
      "update zhishi_posts set title='Newer title',markdown='later',updated_at=now() where slug=$1",
      [id],
    );
    await page.reload();
    await open();
    await submit.click();
    await page.getByText(/文章已有更新/).waitFor();
    assert.deepEqual(await pending(), []);
    assert.equal(await page.getByText('查看文章', { exact: true }).getAttribute('href'), committed.href);
    await fixture.db.query('update zhishi_posts set archived_at=now(),updated_at=now() where slug=$1', [id]);
    // Simulate another tab still waiting for the original receipt.
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), remembered[0]);
    await page.reload();
    await open();
    await submit.click();
    await page.getByText(/文章现已下架/).waitFor();
    assert.equal(await page.getByText('查看文章', { exact: true }).count(), 0);
    const rows = (
      await fixture.db.query(
        "select markdown, archived_at is not null as hidden from zhishi_posts where slug=$1 or title='Verify receipt'",
        [id],
      )
    ).rows;
    assert.deepEqual(rows, [{ markdown: 'later', hidden: true }]);
  } finally {
    await page.close();
  }
});
test('a distinct first body heading wins over a normalized title collision', async () => {
  const page = await browser.newPage();
  try {
    for (const source of [
      '---\ntitle: C++\n---\n\n# C\n\n[Jump](#c)',
      '# [Docs](/articles)\n\n[Jump](#docs)',
    ]) {
      const { importMarkdown } = await import('../lib/markdown-import.mjs');
      const { article } = await importMarkdown(source, { filename: 'collision.md' });
      await fixture.db.query(
        "insert into zhishi_posts(slug,title,published_on,markdown,html) values ('heading-collision',$1,current_date,$2,$3)",
        [article.title, source, article.html],
      );
      await page.goto(base + '/articles/heading-collision');
      const heading = await page.locator('.article-content h1').getAttribute('id');
      assert.equal(await page.getByText('Jump', { exact: true }).getAttribute('href'), '#' + heading);
      await fixture.db.exec("delete from zhishi_posts where slug='heading-collision'");
    }
  } finally {
    await page.close();
    await fixture.db.exec("delete from zhishi_posts where slug='heading-collision'");
  }
});
test('plain primary title anchors work without a subordinate heading', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const source = '# Hello\n\n[Top](#hello)';
    for (const target of ['articles', 'about']) {
      const current = await (await page.request.get(base + '/api/admin/inventory')).json();
      const upload = await request(page, '/api/admin/uploads', {
        target,
        filename: 'hello.md',
        size: Buffer.byteLength(source),
        expectedVersion: target === 'about' ? (current.profile.updatedAt ?? null) : null,
        confirmOverwrite: true,
      });
      await fetch(upload.body.signedUrl, { method: 'PUT', body: source });
      const published = await request(page, '/api/admin/publish', { ticket: upload.body.ticket });
      assert.equal(published.status, 200);
      await page.goto(base + published.body.href);
      assert.equal(await page.locator('h1').count(), 1);
      assert.equal(
        await page.getByRole('link', { name: 'Top', exact: true }).getAttribute('href'),
        '#page-title',
      );
      assert.equal(await page.locator('#page-title').innerText(), 'Hello');
    }
  } finally {
    await page.close();
  }
});

test('a missing database acknowledgement is reconciled before reporting a fresh publication', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const source = '# EmptyAck\n\nBody';
    const prep = await request(page, '/api/admin/uploads', {
      target: 'articles',
      filename: 'empty.md',
      size: Buffer.byteLength(source),
      expectedVersion: null,
    });
    assert.equal(prep.status, 200);
    await fetch(prep.body.signedUrl, { method: 'PUT', body: source });
    fixture.omitNextWriteResponse();
    const result = await request(page, '/api/admin/publish', { ticket: prep.body.ticket });
    assert.equal(result.status, 200);
    assert.equal(result.body.replayed, false);
    assert.deepEqual(
      (await fixture.db.query("select markdown from zhishi_posts where title='EmptyAck'")).rows,
      [{ markdown: source }],
    );
    assert.equal(
      (await request(page, '/api/admin/publish', { ticket: prep.body.ticket })).body.replayed,
      true,
    );
    const next = await request(page, '/api/admin/uploads', {
      target: 'articles',
      filename: 'another.md',
      size: Buffer.byteLength(source),
      expectedVersion: null,
    });
    await fetch(next.body.signedUrl, { method: 'PUT', body: source });
    fixture.omitNextWriteResponse(true);
    const retry = () => request(page, '/api/admin/publish', { ticket: next.body.ticket });
    const unknown = await retry();
    assert.match(unknown.body.error, /暂无法确认/);
    assert.equal((await retry()).body.replayed, true);
    assert.equal(
      (await fixture.db.query("select count(*)::int as n from zhishi_posts where title='EmptyAck'")).rows[0]
        .n,
      2,
    );
  } finally {
    await page.close();
  }
});

test('mismatched status replies do not announce a successful archive', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    for (const wrongId of [true, false]) {
      await page.route(
        '**/api/admin/posts/status',
        (r) => {
          const body = r.request().postDataJSON();
          const updatedAt = new Date(Date.parse(body.updatedAt) + 1000).toISOString();
          return r.fulfill({
            json: { id: wrongId ? 'unrelated' : body.id, updatedAt, archivedAt: wrongId ? updatedAt : null },
          });
        },
        { times: 1 },
      );
      await page.getByRole('button', { name: '下架', exact: true }).first().click();
      const refreshed = page.waitForResponse((r) => r.url().includes('/api/admin/inventory'));
      await page.getByRole('button', { name: '确认下架' }).click();
      await refreshed;
      await page.getByText(/返回的文章或状态不符/).waitFor();
      assert.equal(await page.getByText('文章已下架', { exact: true }).count(), 0);
    }
  } finally {
    await page.close();
  }
});

test('filename-derived titles distinguish equal bytes after a lost reply', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(9000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const submit = async (name) => {
      await page.getByRole('button', { name: '上传新文章' }).click();
      await page
        .getByLabel('Markdown 文件')
        .setInputFiles({ name, mimeType: 'text/markdown', buffer: Buffer.from('identical unique draft') });
      await page.getByRole('button', { name: '发布文章', exact: true }).click();
    };
    await page.route(
      '**/api/admin/publish',
      async (r) => {
        await r.fetch();
        await r.abort('failed');
      },
      { times: 1 },
    );
    await submit('first.md');
    await page.getByText(/连接中断/).waitFor();
    await page.reload();
    await submit('second.md');
    await page.getByText('文章已发布', { exact: true }).waitFor();
    await submit('first.md');
    await page.getByText('此前已发布，已核对原记录。', { exact: true }).waitFor();
    assert.deepEqual(
      (
        await fixture.db.query(
          "select title from zhishi_posts where markdown='identical unique draft' order by title",
        )
      ).rows,
      [{ title: 'first' }, { title: 'second' }],
    );
  } finally {
    await page.close();
  }
});

test('inferred titles preserve repeated headings, Unicode footnotes and full pre contents', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    for (const prefix of ['', '# Sub\n\n']) {
      const source =
        prefix +
        '[First](#sub) [Second](#sub-1)\n\n## Sub\n\nx[^中文]\n\n## Sub\n\ny\n\n[^中文]: text\n\n<pre>prefix <code>abc</code><br><code>def</code> suffix</pre>';
      const upload = await request(page, '/api/admin/uploads', {
        target: 'articles',
        filename: 'f.md',
        size: Buffer.byteLength(source),
        expectedVersion: null,
      });
      await fetch(upload.body.signedUrl, { method: 'PUT', body: source });
      const result = await request(page, '/api/admin/publish', { ticket: upload.body.ticket });
      assert.equal(result.status, 200);
      await page.goto(base + result.body.href);
      const links = await page
        .locator('.article-content a')
        .evaluateAll((nodes) =>
          nodes.map((a) => document.getElementById(decodeURIComponent(a.hash.slice(1)))?.id),
        );
      assert.deepEqual(
        links.slice(0, 2),
        prefix ? ['page-title', 'section-1-sub'] : ['section-1-sub', 'section-2-sub'],
      );
      assert.equal(links.length, 4);
      assert.ok(links.every(Boolean));
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.locator('.code-copy-btn').click();
      await page.getByText('已复制').waitFor();
      const clipboard = await page.evaluate(() => navigator.clipboard.readText());
      assert.equal(clipboard.replaceAll('\r\n', '\n'), 'prefix abc\ndef suffix');
    }
  } finally {
    await page.close();
  }
});

test('malformed committed update receipts are reconciled against the database', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    for (const [i, reply] of [
      ['one', ['ok']],
      ['two', []],
      ['three', [null]],
      ['four', 'truncated-json'],
    ]) {
      const id = 'design-system';
      const version = (await fixture.db.query('select updated_at from zhishi_posts where slug=$1', [id]))
        .rows[0].updated_at;
      const source = '# ' + i + '\n\nUpdated';
      const prep = await request(page, '/api/admin/uploads', {
        id,
        filename: 'write.md',
        target: 'articles',
        size: Buffer.byteLength(source),
        expectedVersion: version,
        confirmOverwrite: true,
      });
      await fetch(prep.body.signedUrl, { method: 'PUT', body: source });
      fixture.nextWriteReply(reply);
      const result = await request(page, '/api/admin/publish', { ticket: prep.body.ticket });
      assert.equal(result.status, 200);
      assert.equal(result.body.title, i);
    }
  } finally {
    await page.close();
  }
});
test('status and restore reconcile truncated JSON after commit', async () => {
  const page = await browser.newPage();
  const id = 'broken-ack';
  try {
    await fixture.db.exec(`
      delete from zhishi_login_limits;
      insert into zhishi_posts(slug,title,markdown,html,published_on)
      values ('broken-ack','First','Body','<p>Body</p>',current_date);
      update zhishi_posts set title='Second', updated_at=now() where slug='broken-ack';
    `);
    const {
      rows: [row],
    } = await fixture.db.query(
      "select r.id,to_jsonb(p.updated_at) as version from zhishi_revisions r join zhishi_posts p on r.target='articles/'||p.slug where p.slug=$1",
      [id],
    );
    await login(page);
    fixture.nextWriteReply('truncated-json');
    const status = await request(page, '/api/admin/posts/status', {
      id,
      archived: true,
      updatedAt: row.version,
    });
    assert.equal(status.status, 200);
    assert.ok(status.body.archivedAt);
    fixture.nextWriteReply('truncated-json');
    const restore = await request(page, '/api/admin/restore', {
      target: 'articles/' + id,
      revision: row.id,
      expectedVersion: status.body.updatedAt,
    });
    assert.equal(restore.status, 200);
    assert.equal(restore.body.title, 'First');
  } finally {
    await fixture.db.query('delete from zhishi_posts where slug=$1', [id]);
    await page.close();
  }
});

test('duplicate Markdown heading aliases can coincide with generated bookmark IDs', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,published_on,markdown,html) values ('alias-order','Page',current_date,$1,$2)",
      [
        '# Page\n\n[Second](#heading-1)\n\n### Heading\n\n### Heading',
        '<p><a href="#heading-1">Second</a></p><h3>Heading</h3><h3>Heading</h3>',
      ],
    );
    await page.goto(base + '/articles/alias-order');
    assert.deepEqual(await page.locator('.article-content h3').evaluateAll((ns) => ns.map((n) => n.id)), [
      'heading-1',
      'heading-2',
    ]);
    assert.equal(await page.locator('.article-content a').getAttribute('href'), '#heading-2');
  } finally {
    await page.close();
    await fixture.db.exec("delete from zhishi_posts where slug='alias-order'");
  }
});

test('an old removed H1 keeps its position among duplicate anchors after an introduction', async () => {
  const page = await browser.newPage();
  const links = '[First](#sub) [Second](#sub-1)';
  const intro = '<p><a href="#sub">First</a> <a href="#sub-1">Second</a></p>';
  const section = '#section-1-sub';
  try {
    for (const [source, body, expected] of [
      ['# Sub\n\n## Sub', '<h2>Sub</h2>', ['#page-title', section]],
      ['# Sub\n\n# Sub', '<h1>Sub</h1>', ['#page-title', '#heading-1']],
      ['# Sub\n\n# Sub', '<h1>Sub</h1><h1>Sub</h1>', ['#heading-1', '#heading-2']],
      [
        'X'.repeat(33000) + '\n\n# Sub\n\n## Sub',
        '<p>' + 'X'.repeat(33000) + '</p><h2>Sub</h2>',
        ['#page-title', section],
      ],
      ['## Sub\n\n# Sub', '<h2>Sub</h2>', [section, '#page-title']],
      ['# Sub\n\n## Sub', '<h1>Sub</h1><h2>Sub</h2>', ['#heading-1', section]],
    ]) {
      await fixture.db.query(
        "insert into zhishi_posts(slug,title,published_on,markdown,html) values ('intro-order','Sub',current_date,$1,$2)",
        [links + '\n\n' + source, intro + body],
      );
      await page.goto(base + '/articles/intro-order');
      assert.deepEqual(
        await page.locator('.article-content a').evaluateAll((ns) => ns.map((n) => n.hash)),
        expected,
      );
      await fixture.db.exec("delete from zhishi_posts where slug='intro-order'");
    }
  } finally {
    await page.close();
    await fixture.db.exec("delete from zhishi_posts where slug='intro-order'");
  }
});

test('legacy title links take precedence over generated suffixes and footnote aliases', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { promotedTitle } = await import('../lib/fragments.mjs');
  const page = await browser.newPage();
  try {
    for (const [source, expected] of [
      [
        '# Sub-1\n\n## Sub\n\n## Sub\n\n[Title](#sub-1) [First](#sub) [Second](#sub-2)',
        ['#page-title', '#section-1-sub', '#section-2-sub'],
      ],
      [
        '# Section1\n\n## Section[^n]\n\n[Title](#section1) [Body](#section)\n\n[^n]: ref',
        ['#page-title', '#section-1-section1'],
      ],
    ]) {
      const { article } = await importMarkdown(source, { filename: 'legacy.md' });
      assert.ok(article.html.startsWith(promotedTitle));
      await fixture.db.query(
        "insert into zhishi_posts(slug,title,published_on,markdown,html) values ('legacy-alias',$1,current_date,$2,$3)",
        [article.title, source, article.html.slice(promotedTitle.length)],
      );
      await page.goto(base + '/articles/legacy-alias');
      const links = page.locator('.article-content a:not([data-footnote-ref]):not([data-footnote-backref])');
      assert.deepEqual(await links.evaluateAll((nodes) => nodes.map((n) => n.hash)), expected);
      await fixture.db.exec("delete from zhishi_posts where slug='legacy-alias'");
    }
  } finally {
    await page.close();
    await fixture.db.exec("delete from zhishi_posts where slug='legacy-alias'");
  }
});

test('old rendered headings recover their original order after restoring a snapshot', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const id = 'legacy-order';
  try {
    const md =
      '---\nnotes: ' + 'X'.repeat(33000) + '\n---\n\n# Sub\n\n## Sub\n\n[First](#sub) [Second](#sub-1)';
    const html =
      '<h2 dir="rtl" lang="ar" title="Info">Sub</h2><p><a href="#sub">First</a> <a href="#sub-1">Second</a></p>';
    await fixture.db.exec('delete from zhishi_login_limits');
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,published_on,markdown,html) values ($1,'Sub','2099-01-01',$2,$3)",
      [id, md, html],
    );
    const check = async () => {
      await page.goto(base + '/articles/' + id);
      assert.deepEqual(await page.locator('.article-content h2').evaluate((h) => [h.dir, h.lang, h.title]), [
        'rtl',
        'ar',
        'Info',
      ]);
      assert.deepEqual(await page.locator('.article-content a').evaluateAll((ns) => ns.map((n) => n.hash)), [
        '#page-title',
        '#section-1-sub',
      ]);
    };
    await check();
    await fixture.db.query("update zhishi_posts set title='CurrentTitle',updated_at=now() where slug=$1", [
      id,
    ]);
    await login(page);
    await page
      .locator('#post-records li')
      .filter({ hasText: 'CurrentTitle' })
      .getByRole('button', { name: '更新' })
      .click();
    await page.getByText('历史版本', { exact: true }).click();
    page.on('dialog', (d) => d.accept());
    const restore = page.getByRole('button', { name: '恢复此版本' }).first();
    await page.route(
      '**/api/admin/restore',
      (r) =>
        r.fulfill({
          json: { title: 'Sub', updatedAt: '2099-01-01T00:00:00Z', target: 'about', revision: 999 },
        }),
      { times: 1 },
    );
    await restore.click();
    await page.getByText(/恢复结果与所选版本不符/).waitFor();
    await restore.click();
    await page.getByText('已恢复历史版本', { exact: true }).waitFor();
    await check();
  } finally {
    await fixture.db.query('delete from zhishi_posts where slug=$1', [id]);
    await page.close();
  }
});
test('a committed restore with a failed refresh reports the receipt and closes the stale dialog', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  try {
    await fixture.db.exec(`
      delete from zhishi_login_limits;
      insert into zhishi_posts(slug,title,published_on,markdown,html)
      values ('restore-offline','Previous title','2099-01-01','Old','<p>Old</p>');
      update zhishi_posts set title='Restore offline',updated_at=now() where slug='restore-offline';
    `);
    await login(page);
    await page
      .locator('#post-records li')
      .filter({ hasText: 'Restore offline' })
      .getByRole('button', { name: '更新' })
      .click();
    await page.getByText('历史版本', { exact: true }).click();
    page.on('dialog', (d) => d.accept());
    await page.route('**/api/admin/inventory*verify=restore-offline', (r) => r.abort());
    await page.getByRole('button', { name: '恢复此版本' }).first().click();
    await page.getByText(/已收到恢复回执/).waitFor();
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await page.getByRole('link', { name: '刷新清单' }).click();
    await page.getByText('Previous title', { exact: true }).waitFor();
  } finally {
    await page.close();
    await fixture.db.exec("delete from zhishi_posts where slug='restore-offline'");
  }
});
test('a later visibility change supersedes an earlier successful receipt', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    await page.route(
      '**/api/admin/posts/status',
      async (r) => {
        const response = await r.fetch();
        const { id, updatedAt } = await response.json();
        const restored = await request(page, '/api/admin/posts/status', { id, updatedAt, archived: false });
        assert.equal(restored.status, 200);
        await r.fulfill({ response });
      },
      { times: 1 },
    );
    await page.getByRole('button', { name: '下架', exact: true }).first().click();
    await page.getByRole('button', { name: '确认下架' }).click();
    await page.getByText(/文章状态已在其他窗口/).waitFor();
    assert.equal(await page.getByText('文章已下架', { exact: true }).count(), 0);
  } finally {
    await page.close();
  }
});
test('overlong searches never match a truncated prefix', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    await fixture.db.exec(
      "delete from zhishi_login_limits;insert into zhishi_posts(slug,title,published_on,markdown) select 'long-query-'||i,repeat('Q',180),'2024-12-01','text' from generate_series(1,12)i",
    );
    await login(page);
    const field = page.getByLabel('搜索文章'),
      prefix = 'Q'.repeat(180);
    await field.fill(prefix + 'Z');
    await page.getByText(/搜索关键词最多/).waitFor();
    assert.equal(await page.locator('#post-records li').count(), 0);
    assert.equal((await page.request.get(base + '/api/admin/inventory?q=' + prefix + 'Z')).status(), 400);
    await field.fill(prefix);
    await page.getByText(/匹配 12 /).waitFor();
  } finally {
    await fixture.db.exec("delete from zhishi_posts where slug like 'long-query-%'");
    await page.close();
  }
});
test('legacy pending drafts allow cancel, separate creation and replay', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const seed = () =>
      page.evaluate(async () => {
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('identical'));
        localStorage.setItem(
          'zhishi:pending:' +
            Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join(''),
          '12345678-1234-4234-8234-123456789abc',
        );
      });
    const open = async () => {
      await page.getByRole('button', { name: '上传新文章' }).click();
      await page
        .getByLabel('Markdown 文件')
        .setInputFiles({ name: 'second.md', mimeType: 'text/markdown', buffer: Buffer.from('identical') });
      await page.getByRole('button', { name: '发布文章', exact: true }).click();
      await page.getByText(/旧版后台有一份/).waitFor();
    };
    await seed();
    await open();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await open();
    await page.getByText('核对原发布结果', { exact: true }).click();
    await page.getByText(/未找到原发布记录/).waitFor();
    await page.getByText('放弃旧记录并新建').click();
    await page.getByText('文章已发布', { exact: true }).waitFor();
    const link = page.getByText('查看文章', { exact: true });
    assert.notEqual(await link.getAttribute('href'), '/articles/12345678-1234-4234-8234-123456789abc');
    await fixture.db.exec(
      "insert into zhishi_posts(slug,title,published_on,markdown) values ('12345678-1234-4234-8234-123456789abc','first','2024-01-01','identical')",
    );
    await seed();
    await open();
    const writes = [];
    page.on('request', (r) => {
      if (r.method() === 'POST') writes.push(r.url());
    });
    await page.getByText('核对原发布结果', { exact: true }).click();
    await page.getByText('此前已发布，已核对原记录。', { exact: true }).waitFor();
    assert.deepEqual(writes, []);
    assert.equal(await link.getAttribute('href'), '/articles/12345678-1234-4234-8234-123456789abc');
  } finally {
    await page.close();
  }
});
test('concurrent same title and timestamp only confirm the winning write', async () => {
  const page = await browser.newPage(),
    id = 'same-millisecond';
  try {
    await fixture.db.exec(
      "delete from zhishi_login_limits;insert into zhishi_posts(slug,title,published_on,markdown,updated_at) values('same-millisecond','Same','2025-01-01','original','2099-01-01T00:00:00Z')",
    );
    await login(page);
    const tickets = [];
    for (const source of ['# Same\n\nfirst', '# Same\n\nsecond']) {
      const prep = await request(page, '/api/admin/uploads', {
        id,
        filename: 'test.md',
        target: 'articles',
        size: Buffer.byteLength(source),
        expectedVersion: '2099-01-01T00:00:00Z',
        confirmOverwrite: true,
      });
      assert.equal(prep.status, 200);
      await fetch(prep.body.signedUrl, { method: 'PUT', body: source });
      tickets.push(prep.body.ticket);
    }
    let release;
    const both = new Promise((resolve) => {
      release = resolve;
    });
    const writes = [];
    fixture.setBeforeWrite(async (body) => {
      writes.push(body);
      if (writes.length === 2) release();
      await both;
    });
    const timer = setTimeout(release, 5000);
    const replies = await Promise.all(
      tickets.map((ticket) => request(page, '/api/admin/publish', { ticket })),
    );
    clearTimeout(timer);
    assert.equal(writes.length, 2);
    assert.equal(writes[0].updated_at, writes[1].updated_at);
    assert.notEqual(writes[0].write_id, writes[1].write_id);
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
    const row = (await fixture.db.query('select markdown from zhishi_posts where slug=$1', [id])).rows[0];
    assert.equal(row.markdown, replies[0].status === 200 ? '# Same\n\nfirst' : '# Same\n\nsecond');
  } finally {
    fixture.setBeforeWrite(null);
    await fixture.db.query('delete from zhishi_posts where slug=$1', [id]);
    await page.close();
  }
});
async function submitNewDraft(page, source, name = 'shared.md') {
  await page.getByRole('button', { name: '上传新文章' }).click();
  await page
    .getByLabel('Markdown 文件')
    .setInputFiles({ name, mimeType: 'text/markdown', buffer: Buffer.from(source) });
  await page.getByRole('button', { name: '发布文章', exact: true }).click();
}
test('old success receipts cannot confirm an article or profile update', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await fixture.db.exec(
    "delete from zhishi_login_limits; insert into zhishi_profile(id,title,markdown,html) values(1,'Bio','bio','<p>bio</p>') on conflict do nothing",
  );
  await login(page);
  const snapshot = await (await page.request.get(base + '/api/admin/inventory')).json();
  page.on('dialog', (dialog) => dialog.accept());
  for (const about of [false, true]) {
    const item = about ? snapshot.profile : snapshot.posts[0];
    const href = about ? '/about' : '/articles/' + item.id;
    await page.route(
      '**/api/admin/publish',
      (route) =>
        route.fulfill({
          json: { href, title: item.title, updatedAt: item.updatedAt, mediaCount: 0, replayed: false },
        }),
      { times: 1 },
    );
    if (about) await page.getByRole('button', { name: '关于页面', exact: true }).click();
    else
      await page
        .locator('#post-records li')
        .first()
        .getByRole('button', { name: '更新', exact: true })
        .click();
    await page.getByLabel('Markdown 文件').setInputFiles({
      name: 'changed.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# New title\n\nChanged'),
    });
    await page.getByRole('button', { name: about ? '更新介绍' : '更新文章', exact: true }).click();
    await page.getByText(/发布版本不符/).waitFor();
    assert.equal(await page.getByText('changed.md', { exact: true }).count(), 1);
    if (!about) await page.reload();
  }
});
test('a partial visibility check cannot produce a public link after saving', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(8000);
  await fixture.db.exec('delete from zhishi_login_limits');
  await login(page);
  await page.route('**/api/admin/inventory*verify=*', async (route) => {
    const data = await (await route.fetch()).json();
    delete data.verified.archivedAt;
    await route.fulfill({ json: data });
  });
  await submitNewDraft(page, '# Verify partial visibility\n\ntext');
  const notice = page.locator('.studio-panel > .studio-notice');
  await notice.waitFor();
  assert.equal(await notice.locator('a').count(), 0);
  assert.match(await notice.textContent(), /核对|刷新/);
});
test('a new post archived before the create reply never shows a public link', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    await page.route(
      '**/api/admin/publish',
      async (route) => {
        const response = await route.fetch();
        const { href, updatedAt } = await response.json();
        const result = await request(page, '/api/admin/posts/status', {
          id: href.split('/').pop(),
          updatedAt,
          archived: true,
        });
        assert.equal(result.status, 200);
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await submitNewDraft(page, '# Created then archived\n\ntext');
    await page.getByText(/保存后文章已被下架/).waitFor();
    assert.equal(await page.getByText('查看文章', { exact: true }).count(), 0);
  } finally {
    await page.close();
  }
});
test('another tab completing a retry preserves the receipt after reload and allows intentional copies', async () => {
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(8000);
  try {
    const page = await ctx.newPage();
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const submit = (p) => submitNewDraft(p, '# Shared retry\n\ntext');
    const count = async () =>
      (await fixture.db.query("select count(*)::int as n from zhishi_posts where title='Shared retry'"))
        .rows[0].n;
    await page.route(
      '**/api/admin/publish',
      async (r) => {
        await r.fetch();
        await r.abort('failed');
      },
      { times: 1 },
    );
    await submit(page);
    await page.getByText(/连接中断/).waitFor();
    const other = await ctx.newPage();
    await other.goto(base + '/admin');
    await submit(other);
    await other.getByText(/此前已发布/).waitFor();
    await page.reload();
    await submit(page);
    await page.getByText(/最近 24 小时/).waitFor();
    await page.getByText('核对原发布结果', { exact: true }).click();
    await page.getByText(/此前已发布/).waitFor();
    assert.equal(await count(), 1);
    await submit(page);
    await page.getByText('放弃旧记录并新建').click();
    await page.getByText('文章已发布', { exact: true }).waitFor();
    assert.equal(await count(), 2);
  } finally {
    await ctx.close();
  }
});

test('visibility changes preserve exported metadata', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const { readDraftSource } = await import('../lib/validation.mjs');
    const save = async (source, id, expectedVersion = null, status = 200) => {
      const draft = readDraftSource(source);
      const prep = await request(page, '/api/admin/uploads', {
        target: 'articles',
        filename: 'original.md',
        size: Buffer.byteLength(source),
        id,
        expectedVersion,
        sourceTarget: draft.target,
        sourceVersion: draft.version,
        confirmOverwrite: true,
      });
      assert.equal(prep.status, 200);
      await fetch(prep.body.signedUrl, { method: 'PUT', body: source });
      const result = await request(page, '/api/admin/publish', { ticket: prep.body.ticket });
      assert.equal(result.status, status);
      return result.body;
    };
    const initial = await save('Original body');
    const id = initial.href.split('/').pop();
    const row = async () =>
      (await fixture.db.query('select title,published_on,markdown from zhishi_posts where slug=$1', [id]))
        .rows[0];
    const original = await row();
    const draft = await (await page.request.get(base + '/api/admin/markdown?id=' + id)).text();
    const hide = await request(page, '/api/admin/posts/status', {
      id,
      archived: true,
      updatedAt: initial.updatedAt,
    });
    const second = await save('---\ntitle: Middle\ndate: 2020-01-01\n---\n\nmiddle', id, hide.body.updatedAt);
    const third = await save('---\ntitle: Later\ndate: 2019-01-01\n---\n\nlater', id, second.updatedAt);
    // Retire the exported snapshot, keeping newer versions with different metadata.
    await fixture.db.query("update zhishi_revisions set saved_at=now()-interval '2 years' where target=$1", [
      'articles/' + id,
    ]);
    await fixture.db.query(
      "insert into zhishi_revisions(target,title,markdown,updated_at,published_on) select $1,'Later','later',now(),date '2019-01-01' from generate_series(1,19)",
      ['articles/' + id],
    );
    const retention = await fs.readFile('supabase/retention.sql', 'utf8');
    await fixture.db.exec(
      'create temp table reviewed_archive as select to_jsonb(r) payload from zhishi_revisions r;' +
        retention.replace(/rollback;\s*$/i, 'commit;') +
        '\ndrop table reviewed_archive;',
    );
    assert.equal(
      (await fixture.db.query('select id from zhishi_revisions where target=$1', ['articles/' + id])).rows
        .length,
      20,
    );
    const latest = await row();
    fixture.truncateNextRead('zhishi_revision_metadata');
    await save(draft, id, third.updatedAt, 503);
    assert.deepEqual(await row(), latest);
    await save(draft, id, third.updatedAt);
    assert.deepEqual(await row(), original);
  } finally {
    await page.close();
  }
});
test('footnoted headings retain old bookmarks and aliases alongside clean TOC labels', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    await submitNewDraft(
      page,
      '---\ntitle: Section1\n---\n\n## Section[^note]\n\n[go](#section) [old](#section1)\n\n' +
        '## Section[^note]\n\n[next](#section-1) [older](#section1-1)\n\n[^note]: text',
    );
    await page.getByText('查看文章', { exact: true }).waitFor();
    await page.goto(base + (await page.getByText('查看文章', { exact: true }).getAttribute('href')));
    const headings = page.locator('h2').filter({ hasText: 'Section' });
    const toc = page.locator('.article-toc a').filter({ hasText: 'Section' });
    for (const [i, names] of [
      ['go', 'old'],
      ['next', 'older'],
    ].entries()) {
      const id = 'section-' + (i + 1) + '-section1';
      assert.equal(await headings.nth(i).getAttribute('id'), id);
      for (const name of names)
        assert.equal(await page.getByRole('link', { name, exact: true }).getAttribute('href'), '#' + id);
      assert.equal(await toc.nth(i).textContent(), 'Section');
      assert.equal(await toc.nth(i).getAttribute('href'), '#' + id);
    }
  } finally {
    await page.close();
  }
});

test('an explicit numeric heading takes precedence over a legacy footnote alias', async () => {
  const page = await browser.newPage();
  const id = 'numeric-heading';
  try {
    const source =
      '## Section[^note]\n\n## Section1\n\n[first](#section) [second](#section1) [bookmark](#section-1-section1)\n\n[^note]: note';
    const { importMarkdown } = await import('../lib/markdown-import.mjs');
    const { article } = await importMarkdown(source, { filename: 'numbers.md' });
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,markdown,html,published_on) values ($1,'Numbers',$2,$3,current_date)",
      [id, source, article.html],
    );
    await page.goto(base + '/articles/' + id);
    for (const [name, section] of [
      ['first', 1],
      ['second', 2],
      ['bookmark', 1],
    ]) {
      const hash = '#section-' + section + '-section1';
      assert.equal(await page.getByRole('link', { name, exact: true }).getAttribute('href'), hash);
      assert.equal(await page.locator(hash).count(), 1);
    }
  } finally {
    await fixture.db.query('delete from zhishi_posts where slug=$1', [id]);
    await page.close();
  }
});

test('expired confirmations are read-only and stale completion records are pruned', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const source = '# Check expiry\n\nbody';
    await submitNewDraft(page, source);
    await page.getByText('文章已发布', { exact: true }).waitFor();
    await submitNewDraft(page, source);
    await page.getByText(/最近 24 小时/).waitFor();
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('zhishi:completed:'));
      localStorage[key] = JSON.stringify({ ...JSON.parse(localStorage[key]), until: Date.now() - 1 });
      localStorage['zhishi:pending:unrelated'] = 'keep';
      localStorage['zhishi:completed:unrelated'] = JSON.stringify({ id: 'other', until: Date.now() - 1000 });
    });
    const writes = [];
    page.on('request', (r) => {
      if (r.method() === 'POST') writes.push(r.url());
    });
    await page.getByText('核对原发布结果', { exact: true }).click();
    await page.getByText(/记录已变化或过期/).waitFor();
    assert.deepEqual(writes, []);
    await page.reload();
    await page.getByRole('button', { name: '上传新文章' }).waitFor();
    await page.waitForFunction(
      () => !Object.keys(localStorage).some((k) => k.startsWith('zhishi:completed:')),
    );
    assert.equal(await page.evaluate(() => localStorage['zhishi:pending:unrelated']), 'keep');
  } finally {
    await page.close();
  }
});
test('an open retry keeps its original operation when another tab creates a copy', async () => {
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(7000);
  try {
    const page = await ctx.newPage();
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const submit = (p) => submitNewDraft(p, '# Pinned retry\n\nbody');
    const lose = async (p) =>
      p.route(
        '**/api/admin/publish',
        async (r) => {
          await r.fetch();
          await r.abort('failed');
        },
        { times: 1 },
      );
    await lose(page);
    await submit(page);
    await page.getByText(/连接中断/).waitFor();
    const other = await ctx.newPage();
    await other.goto(base + '/admin');
    await submit(other);
    await other.getByText(/此前已发布/).waitFor();
    const first = await other.getByText('查看文章', { exact: true }).getAttribute('href');
    await lose(other);
    await submit(other);
    await other.getByText('放弃旧记录并新建').click();
    await other.getByText(/连接中断/).waitFor();
    await page.getByRole('button', { name: '发布文章', exact: true }).click();
    await page.getByText(/此前已发布/).waitFor();
    assert.equal(await page.getByText('查看文章', { exact: true }).getAttribute('href'), first);
    await other.getByRole('button', { name: '发布文章', exact: true }).click();
    await other.locator('.studio-upload-dialog').waitFor({ state: 'hidden' });
    await other.getByText(/此前已发布/).waitFor();
    await other.waitForFunction(
      (original) =>
        Array.from(document.links).some(
          (a) => a.textContent === '查看文章' && a.getAttribute('href') !== original,
        ),
      first,
    );
    assert.notEqual(await other.getByText('查看文章', { exact: true }).getAttribute('href'), first);
  } finally {
    await ctx.close();
  }
});

test('discarding a legacy record in another tab invalidates the open confirmation', async () => {
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(7000);
  try {
    const page = await ctx.newPage();
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const source = 'Legacy race test';
    await page.evaluate(async (text) => {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      localStorage.setItem(
        'zhishi:pending:' +
          Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join(''),
        crypto.randomUUID(),
      );
    }, source);
    const other = await ctx.newPage();
    await other.goto(base + '/admin');
    for (const [p, name] of [
      [page, 'A.md'],
      [other, 'B.md'],
    ]) {
      await submitNewDraft(p, source, name);
      await p.getByText(/旧版后台有一份/).waitFor();
    }
    await other.getByText('放弃旧记录并新建').click();
    await other.getByText('文章已发布', { exact: true }).waitFor();
    await page.getByText('核对原发布结果', { exact: true }).click();
    await page.getByText(/记录已变化或过期/).waitFor();
    assert.deepEqual(
      (await fixture.db.query('select title from zhishi_posts where markdown=$1', [source])).rows,
      [{ title: 'B' }],
    );
  } finally {
    await ctx.close();
  }
});

test('receipt fallback guards reselecting a published file when storage writes fail', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    await page.evaluate(() => {
      // Coarse browser clocks can give two successive receipts the same expiry.
      const now = Date.now();
      Date.now = () => now;
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (
          window.blockAll !== null &&
          (key.startsWith('zhishi:completed:') || (window.blockAll && key.startsWith('zhishi:pending:')))
        )
          throw new DOMException('full', 'QuotaExceededError');
        original.call(this, key, value);
      };
    });
    for (const blockAll of [true, false, null]) {
      await page.evaluate((block) => {
        window.blockAll = block;
      }, blockAll);
      const source = '# Quota ' + blockAll + '\n\nbody';
      await submitNewDraft(page, source);
      await page.getByText('文章已发布', { exact: true }).waitFor();
      await submitNewDraft(page, source);
      await page.getByText(/最近 24 小时/).waitFor();
      await page.getByText('核对原发布结果', { exact: true }).click();
      await page.getByText(/此前已发布/).waitFor();
      assert.equal(
        (await fixture.db.query('select slug from zhishi_posts where markdown=$1', [source])).rows.length,
        1,
      );
      await submitNewDraft(page, source);
      await page.evaluate(() => {
        window.blockAll = true;
      });
      await page.getByText('放弃旧记录并新建').click();
      await page.getByText('文章已发布', { exact: true }).waitFor();
      assert.equal(
        (await fixture.db.query('select slug from zhishi_posts where markdown=$1', [source])).rows.length,
        2,
      );
      const latest = await page.getByText('查看文章', { exact: true }).getAttribute('href');
      await submitNewDraft(page, source);
      await page.getByText(/最近 24 小时/).waitFor();
      await page.getByText('核对原发布结果', { exact: true }).click();
      await page.getByText(/此前已发布/).waitFor();
      assert.equal(await page.getByText('查看文章', { exact: true }).getAttribute('href'), latest);
    }
  } finally {
    await page.close();
  }
});

test('article metadata links to the actual reading page even when the request is clamped', async () => {
  const page = await browser.newPage();
  const path = '/articles/reader-parts';
  try {
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,published_on,markdown,html) values('reader-parts','Long post',current_date,'source',$1)",
      ['<p>' + 'x'.repeat(1048577) + '</p>'],
    );
    for (const [query, expected] of [
      ['?part=1', ''],
      ['?part=2', '?part=2'],
      ['?part=999', '?part=9'],
    ]) {
      await page.goto(base + path + query);
      for (const [selector, attr] of [
        ['link[rel="canonical"]', 'href'],
        ['meta[property="og:url"]', 'content'],
      ]) {
        const url = new URL(await page.locator(selector).getAttribute(attr));
        assert.equal(url.pathname + url.search, path + expected);
      }
    }
  } finally {
    await fixture.db.exec("delete from zhishi_posts where slug='reader-parts'");
    await page.close();
  }
});

test('full-size upload, publish, download, edit and restore', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const operation = crypto.randomUUID();
    const post = async (text, id, expectedVersion) => {
      const draft = await request(page, '/api/admin/uploads', {
        filename: 'size.md',
        size: Buffer.byteLength(text),
        target: 'articles',
        id,
        operation: id ? undefined : operation,
        expectedVersion,
        confirmOverwrite: true,
      });
      assert.equal(draft.status, 200, JSON.stringify(draft));
      assert.ok((await fetch(draft.body.signedUrl, { method: 'PUT', body: text })).ok);
      const result = await request(page, '/api/admin/publish', { ticket: draft.body.ticket });
      assert.equal(result.status, 200, JSON.stringify(result));
      return result.body.updatedAt;
    };
    const body = 'x'.repeat(50 * 1024 * 1024);
    const version = await post(body);
    const publicPage = base + '/articles/' + operation;
    fixture.stats.readSizes = [];
    const firstPart = await (await fetch(publicPage)).text();
    assert.match(firstPart, /正文分页/);
    assert.match(firstPart, /part=2/);
    assert.ok(firstPart.length < 1024 * 1024);
    assert.match(await (await fetch(publicPage + '?part=400')).text(), /上一页/);
    assert.deepEqual(fixture.stats.readSizes, [131079, 131079]);
    const url = base + '/api/admin/markdown?id=' + operation;
    const verify = async () => {
      const response = await page.request.get(url);
      assert.equal(response.status(), 200);
      const text = await response.text();
      assert.ok(text.startsWith(body));
      assert.ok(text.slice(body.length).includes('export-v3'));
      await response.dispose();
    };
    await verify();
    const updated = await post('Short edit', operation, version);
    const { items } = await (await page.request.get(url + '&history=1')).json();
    const restore = await request(page, '/api/admin/restore', {
      revision: items[0].id,
      expectedVersion: updated,
      target: 'articles/' + operation,
    });
    assert.equal(restore.status, 200, JSON.stringify(restore));
    fixture.stats.readSizes = [];
    assert.match(await (await fetch(publicPage + '?part=2')).text(), /上一页/);
    assert.deepEqual(fixture.stats.readSizes, [131079]);
    await verify();
  } finally {
    await page.close();
  }
});

test('session outage reports 503 and recovers without login', async () => {
  const page = await browser.newPage();
  try {
    const url = base + '/api/admin/inventory';
    assert.equal((await page.request.get(url)).status(), 401);
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    fixture.setSessionUnavailable(true);
    assert.equal((await page.request.get(url)).status(), 503);
    fixture.setSessionUnavailable(false);
    assert.equal((await page.request.get(url)).status(), 200);
  } finally {
    fixture.setSessionUnavailable(false);
    await page.close();
  }
});

test('the sample inventory respects status, search and order without a database', async () => {
  const site = await startSite('', true);
  const page = await browser.newPage();
  try {
    await page.goto(site.base + '/admin');
    assert.equal((await request(page, '/api/admin/session', { password })).status, 200);
    const list = async (query) => {
      const response = await page.request.get(site.base + '/api/admin/inventory?' + query);
      assert.equal(response.status(), 200);
      return response.json();
    };
    const empty = await list('status=archived');
    assert.equal(empty.published, 5);
    assert.equal(empty.matches, 0);
    assert.deepEqual(empty.posts, []);
    const result = await list('q=DESIGN-SYSTEM&page=2');
    assert.equal(result.page, 1);
    assert.deepEqual(
      result.posts.map((p) => p.id),
      ['design-system'],
    );
    assert.equal((await list('order=oldest')).posts[0].id, 'power-of-less');
  } finally {
    await page.close();
    if (site.server.exitCode === null) {
      const exit = new Promise((resolve) => site.server.once('exit', resolve));
      site.server.kill();
      await exit;
    }
  }
});
test('invisible headings keep their bookmarks without adding blank table of contents links', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.query(
      "insert into zhishi_posts(slug,title,published_on,markdown,html) values ('toc-empty','Page',current_date,'source',$1)",
      ['<h2>\u200b</h2><h2>\u2800</h2><h2>Real</h2><p>Body</p>'],
    );
    await page.goto(base + '/articles/toc-empty');
    assert.deepEqual(await page.locator('.article-toc-list a').allTextContents(), ['Real']);
    assert.equal(await page.locator('.article-toc-list a').getAttribute('href'), '#section-3-real');
  } finally {
    await fixture.db.exec("delete from zhishi_posts where slug='toc-empty'");
    await page.close();
  }
});
test('an incomplete inventory cannot masquerade as an empty search result', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await fixture.db.exec(
      "delete from zhishi_login_limits; insert into zhishi_posts(slug,title,published_on,markdown) select 'partial-'||i,'Partial '||i,'2025-01-01','text' from generate_series(1,11) i",
    );
    await login(page);
    await page.getByRole('navigation', { name: '文章分页' }).waitFor();
    await page.route(
      '**/api/admin/inventory?q=partial-*',
      async (route) => {
        const reply = await route.fetch();
        const data = await reply.json();
        await route.fulfill({ json: { ...data, posts: [] } });
      },
      { times: 1 },
    );
    await page.getByLabel('搜索文章').fill('partial-');
    await page.getByText('清单读取失败，请重试。').waitFor();
    await page.getByRole('button', { name: '重新读取' }).click();
    await page.locator('#post-records li').nth(9).waitFor();
    assert.equal(await page.locator('#post-records li').count(), 10);
    await page.route(
      '**/api/admin/inventory?q=&status=all*',
      async (route) => {
        const data = await (await route.fetch()).json();
        await route.fulfill({ json: { ...data, matches: 0, posts: [] } });
      },
      { times: 1 },
    );
    await page.getByLabel('搜索文章').fill('');
    await page.getByText('清单读取失败，请重试。').waitFor();
    await page.getByRole('button', { name: '重新读取' }).click();
    await page.locator('#post-records li').nth(9).waitFor();
  } finally {
    await fixture.db.exec(
      "delete from zhishi_posts where slug like 'partial-%'; delete from zhishi_login_limits",
    );
    await page.close();
  }
});
test('public indexes reject incomplete rows and short scans instead of publishing broken links', async () => {
  try {
    const { rows } = await fixture.db.query(
      'select slug from zhishi_posts where archived_at is null order by published_on desc,created_at desc nulls last,slug',
    );
    assert.ok(rows.length > 2);
    for (const path of ['/sitemap.xml', '/feed.xml']) {
      fixture.omitNextField('zhishi_posts', 'slug');
      const reply = await fetch(base + path);
      assert.equal(reply.status, 503);
      assert.doesNotMatch(await reply.text(), /articles\/undefined/);
      fixture.setRowLimit(0);
      assert.equal((await fetch(base + path)).status, 503);
      fixture.setRowLimit(2);
      const complete = await fetch(base + path);
      assert.equal(complete.status, 200);
      const urls = [...(await complete.text()).matchAll(/<(?:loc|link)>[^<]+\/articles\/([a-z0-9-]+)</g)];
      assert.deepEqual(
        urls.map((match) => match[1]),
        rows.slice(0, path === '/feed.xml' ? 30 : 500).map((row) => row.slug),
      );
    }
  } finally {
    fixture.setRowLimit(Infinity);
  }
});
test('sitemap index partitions public posts and same-day articles sort by creation time', async () => {
  await fixture.db.exec(
    "insert into zhishi_posts(slug,title,markdown,published_on,created_at) select 'mapsample-'||n,'Map','','2099-12-31','2026-01-01'::timestamptz+n*interval '1 second' from generate_series(1,501)n",
  );
  try {
    const get = async (path) => (await fetch(base + path)).text();
    assert.match(await get('/sitemap.xml'), /sitemapindex/);
    const first = await get('/sitemap.xml?page=1'),
      second = await get('/sitemap.xml?page=2');
    assert.match(first, /mapsample-501</);
    assert.doesNotMatch(first, /mapsample-1</);
    assert.match(second, /mapsample-1</);
    assert.doesNotMatch(second, /mapsample-501</);
    assert.equal((await fetch(base + '/sitemap.xml?page=3')).status, 404);
    assert.match(await get('/'), /mapsample-501/);
  } finally {
    await fixture.db.exec("delete from zhishi_posts where slug like 'mapsample-%'");
  }
});
for (const engine of ['firefox', 'webkit'])
  test(
    engine + ' mobile reading and admin session',
    { skip: process.env.CROSS_BROWSER !== '1' },
    async () => {
      const other = await require('playwright')[engine].launch({
        env: { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' },
        ...(engine === 'firefox'
          ? { firefoxUserPrefs: { 'network.proxy.no_proxies_on': '127.0.0.1,localhost' } }
          : {}),
      });
      try {
        await fixture.db.exec('delete from zhishi_login_limits');
        const page = await other.newPage({ viewport: { width: 390, height: 844 } });
        page.setDefaultTimeout(30000);
        await page.goto(base + '/articles', { waitUntil: 'domcontentloaded' });
        const firstArticle = page.locator('a[href^="/articles/"]').first();

        await firstArticle.click();
        await page.locator('main h1#page-title').waitFor();
        await login(page);
        await page.getByRole('button', { name: '上传新文章' }).click();
        await page.locator('dialog[open]').waitFor();
      } finally {
        await other.close();
      }
    },
  );

test('concurrent large uploads retry safely after a busy response', async () => {
  const page = await browser.newPage();
  let resume, started;
  const waiting = new Promise((resolve) => (resume = resolve));
  const writing = new Promise((resolve) => (started = resolve));
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const body = 'x'.repeat(8 * 1024 * 1024);
    const draft = await request(page, '/api/admin/uploads', {
      filename: 'large.md',
      size: body.length,
      target: 'articles',
      operation: crypto.randomUUID(),
    });
    assert.equal(draft.status, 200);
    assert.ok((await fetch(draft.body.signedUrl, { method: 'PUT', body })).ok);
    const publish = () => request(page, '/api/admin/publish', { ticket: draft.body.ticket });
    fixture.setBeforeWrite(async () => {
      started();
      await waiting;
    });
    const first = publish();
    await Promise.race([
      writing,
      first.then((result) => {
        throw Error('early result ' + result.status);
      }),
    ]);
    const second = await publish();
    assert.equal(second.status, 429);
    resume();
    assert.equal((await first).status, 200);
    assert.equal((await publish()).body.replayed, true);
  } finally {
    resume();
    fixture.setBeforeWrite(undefined);
    await page.close();
  }
});

test('security headers and optional authenticator login on both entry points', async () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const site = await startSite(secret);
  const page = await browser.newPage();
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    const response = await page.goto(site.base + '/admin');
    const headers = response.headers();
    for (const name of [
      'strict-transport-security',
      'permissions-policy',
      'content-security-policy',
      'content-security-policy-report-only',
    ])
      assert.ok(headers[name], name);
    assert.equal((await request(page, '/api/admin/session', { password })).status, 401);
    await page.getByLabel('后台密码').fill(password);
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
    const digest = require('node:crypto').createHmac('sha1', '12345678901234567890').update(counter).digest();
    const otp = String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
    await page.getByLabel('动态验证码').fill(otp);
    await page.getByRole('button', { name: '进入', exact: true }).click();
    await page.getByRole('heading', { name: '内容管理', exact: true }).waitFor();
    assert.equal((await request(page, '/api/admin/session', { password, otp })).status, 401);
    await page.goto(site.base + '/about');
    await page.getByRole('button', { name: 'Zhouc', exact: true }).click();
    await page.getByLabel('动态验证码').waitFor();
    assert.ok(!(await page.content()).includes(secret));
  } finally {
    await page.close();
    if (site.server.exitCode === null) {
      const done = new Promise((resolve) => site.server.once('exit', resolve));
      site.server.kill();
      await done;
    }
  }
});

test('overview filters only toggle off while the filtered article list is visible', async () => {
  const page = await browser.newPage();
  try {
    await fixture.db.exec('delete from zhishi_login_limits');
    await login(page);
    const archived = page.locator('.stat-button').filter({ hasText: '已下架' });
    await archived.click();
    await page.getByRole('button', { name: '关于页面', exact: true }).click();
    await archived.click();
    await page.getByLabel('搜索文章').waitFor();
    assert.equal(await archived.getAttribute('data-active'), '');
    await archived.click();
    assert.equal(await archived.getAttribute('data-active'), null);
  } finally {
    await page.close();
  }
});

test('remote inventory refreshes capacity after a profile write and retains it during searches', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  try {
    await fixture.db.exec(`
      delete from zhishi_login_limits;
      insert into zhishi_posts(slug,title,markdown,published_on)
      select 'capacity-'||n,'Capacity sample','','2000-01-01' from generate_series(1,11)n;
      insert into zhishi_profile(id,title,markdown,html) values(1,'Intro','Text','<p>Text</p>') on conflict do nothing;
    `);
    await login(page);
    await page.getByRole('navigation', { name: '文章分页' }).waitFor();
    const warning = page.getByText(/历史版本已占用 513 MiB/);
    await page.getByRole('button', { name: '关于页面', exact: true }).click();
    await page.getByLabel('Markdown 文件').setInputFiles({
      name: 'profile.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Profile\n\nUpdated profile.'),
    });
    fixture.stats.revisionBytes = 513 * 1048576;
    const confirmation = page.waitForEvent('dialog');
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '更新介绍', exact: true }).click();
    assert.match((await confirmation).message(), /没有版本信息/);
    await page.getByText('介绍已更新', { exact: true }).waitFor();
    await warning.waitFor();
    delete fixture.stats.revisionBytes;
    await page.getByRole('button', { name: '文章管理', exact: true }).click();
    await page.getByLabel('搜索文章').fill('capacity-11');
    await page.locator('#post-records li:only-child').getByText('Capacity sample').waitFor();
    assert.ok(await warning.isVisible());
  } finally {
    delete fixture.stats.revisionBytes;
    await page.close();
    await fixture.db.exec("delete from zhishi_posts where slug like 'capacity-%'");
  }
});

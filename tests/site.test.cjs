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
before(
  async () => {
    fixture = await createSupabaseFixture();
    const port = await freePort();
    base = 'http://127.0.0.1:' + port;
    server = spawn(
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
          SUPABASE_URL: fixture.url,
          NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
          SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
          ADMIN_PASSWORD: password,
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
    if (!ready) throw new Error('Next.js did not become ready: ' + logs);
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
    await page.getByRole('button', { name: '更新文章', exact: true }).click();
    await page.getByText('文章已更新', { exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: '查看文章', exact: true }).getAttribute('href'), href);
    await page.getByRole('button', { name: '关于页面', exact: true }).click();
    await page.getByLabel('Markdown 文件').setInputFiles({
      name: '关于.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# 新的个人介绍\n\n这是**自我介绍**。'),
    });
    await page.getByRole('button', { name: '更新介绍', exact: true }).click();
    await page.getByText('介绍已更新', { exact: true }).waitFor();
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
    fixture.setFailWrites(false);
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

test('search while archiving', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await fixture.db.exec(
      "delete from zhishi_login_limits;insert into zhishi_posts(slug,title,published_on,markdown) select 'boundary-'||i,'Boundary '||i,'2025-01-01','text' from generate_series(1,11) i",
    );
    await login(page);
    await page.getByLabel('搜索文章').fill('boundary-');
    await page.getByText(/匹配 11 /).waitFor();
    let resume;
    const blocked = new Promise((r) => (resume = r));
    await page.route('**/api/admin/posts/status', async (r) => {
      await blocked;
      await r.continue();
    });
    await page.getByRole('button', { name: '下架', exact: true }).first().click();
    await page.getByRole('button', { name: '确认下架', exact: true }).click();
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
});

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
    await page.getByText('文章已发布', { exact: true }).waitFor();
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
        {
          heading: 'A * B',
          blocks: [
            '1. Text **literal**',
            { src: '/assets/riverside.jpg', alt: 'x] example', caption: '**Caption**' },
          ],
        },
      ],
    };
    for (const post of [...require('../data/seed-posts.json'), special]) {
      const id = 'legacy-' + post.id;
      await fixture.db.query(
        'insert into zhishi_posts(slug,title,published_on,excerpt,reading_time,markdown,sections) values($1,$2,$3,$4,$5,$6,$7)',
        [id, post.title, post.date, post.excerpt, post.readingTime, 'old', JSON.stringify(post.sections)],
      );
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
        assert.match(r.html, /alt="x\] example"/);
        assert.ok(r.html.includes('1. Text **literal**'));
        assert.ok(r.html.includes('**Caption**'));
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
      '# Travel ![Cover](/assets/riverside.jpg)\n\n[Jump](#my-section)\n\n## My section\n\n[More](#my-section-1)\n\n## My section\n\n~~~js\nsample';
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
      assert.equal(fragments.length, 2);
      assert.ok(fragments.every(Boolean));
      assert.notEqual(fragments[0], fragments[1]);
      const src = await (
        await page.request.get(
          base +
            '/api/admin/markdown?' +
            (target === 'articles' ? 'id=' + r.body.href.split('/').pop() : 'target=about'),
        )
      ).text();
      assert.equal(readDraftSource(src).source, body);
      if (target === 'articles') draft = src;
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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

test('storage migration copies before rewriting, preserves legacy files and is repeatable', async () => {
  const old = 'siji-blog-media',
    current = 'zhishi-blog-media';
  const objects = new Map([[old + '/folder/image.webp', 'image']]);
  const buckets = [{ id: old, public: true }];
  const copies = [];
  let writes = 0,
    base;
  let row = {
    slug: 'existing',
    title: '思迹介绍',
    excerpt: '',
    markdown: '',
    html: null,
    sections: null,
    updated_at: '2026-12-01T00:00:00Z',
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, base),
      route = decodeURIComponent(url.pathname);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    const send = (status, data) =>
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (route === '/storage/v1/bucket') {
      if (req.method === 'GET') return send(200, buckets);
      buckets.push({ id: body.id, public: body.public });
      return send(200, { name: body.id });
    }
    if (route === '/storage/v1/object/list/' + old) {
      if (body.offset) return send(200, []);
      return send(
        200,
        body.prefix === 'folder' ? [{ id: 'image', name: 'image.webp' }] : [{ id: null, name: 'folder' }],
      );
    }
    const info = '/storage/v1/object/info/';
    if (route.startsWith(info)) {
      return objects.has(route.slice(info.length))
        ? send(200, { size: 5, etag: 'test-etag' })
        : send(404, { statusCode: '404', error: 'not found', message: 'missing object' });
    }
    if (route === '/storage/v1/object/copy') {
      assert.equal(objects.has(body.bucketId + '/' + body.sourceKey), true);
      objects.set(body.destinationBucket + '/' + body.destinationKey, 'image');
      copies.push(body);
      return send(200, { Key: body.destinationKey });
    }
    if (route === '/rest/v1/zhishi_profile') {
      res.setHeader('Content-Range', '*/0');
      return send(200, []);
    }
    if (route === '/rest/v1/zhishi_posts') {
      if (req.method === 'GET') {
        const offset = Number(url.searchParams.get('offset') ?? 0);
        res.setHeader('Content-Range', offset + '-' + offset + '/2');
        return send(200, [offset ? other : row]);
      }
      assert.equal(objects.has(current + '/folder/image.webp'), true);
      if (url.searchParams.get('slug') === 'eq.second') {
        assert.equal(url.searchParams.get('updated_at'), 'eq.' + other.updated_at);
        other = { ...other, ...body };
        writes++;
        return send(200, [{ slug: other.slug }]);
      }
      assert.equal(url.searchParams.get('updated_at'), 'eq.' + row.updated_at);
      row = { ...row, ...body };
      writes++;
      return send(200, [{ slug: row.slug }]);
    }
    return send(500, { message: 'Unexpected ' + req.method + ' ' + route });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  row.markdown = '![图片](' + base + '/storage/v1/object/public/' + old + '/folder/image.webp)';
  const legacyUrl = base + '/storage/v1/object/public/' + old + '/folder/image.webp';
  const examples =
    '\n\n\x60' +
    legacyUrl +
    '\x60\n\n\x60\x60\x60text\n' +
    legacyUrl +
    '\n\x60\x60\x60\n\n[保留](' +
    legacyUrl +
    ')\n\n![缺失](' +
    legacyUrl +
    '.missing)';
  row.markdown += examples;
  row.html = '<img src="' + legacyUrl + '"><pre><code>' + legacyUrl + '</code></pre>';
  row.sections = [{ heading: legacyUrl, blocks: [legacyUrl, { src: legacyUrl, caption: legacyUrl }] }];
  let other = { ...row, slug: 'second' };
  const run = (phase) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['scripts/migrate-storage.mjs', phase], {
        env: {
          ...process.env,
          SUPABASE_URL: base,
          NEXT_PUBLIC_SUPABASE_URL: base,
          SUPABASE_SERVICE_ROLE_KEY: 'fixture-key',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (bytes) => (output += bytes));
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve(output) : reject(new Error(output))));
    });
  try {
    await run('preview');
    assert.equal(writes, 0);
    assert.equal(copies.length, 0);
    await run('copy');
    assert.equal(copies.length, 1);
    assert.equal(writes, 0);
    await run('rewrite');
    assert.equal(writes, 2);
    assert.equal(other.markdown, row.markdown);
    assert.equal(row.title, '思迹介绍');
    const migrated = legacyUrl.replace(old, current);
    assert.equal(row.markdown, '![图片](' + migrated + ')' + examples);
    assert.equal(row.html, '<img src="' + migrated + '"><pre><code>' + legacyUrl + '</code></pre>');
    assert.deepEqual(row.sections, [
      { heading: legacyUrl, blocks: [legacyUrl, { src: migrated, caption: legacyUrl }] },
    ]);
    assert.ok(objects.has(old + '/folder/image.webp'));
    await run('rewrite');
    assert.equal(writes, 2);
    assert.equal(other.markdown, row.markdown);
    assert.equal(copies.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('only verified media references change, including srcset and unshared definitions', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const url = 'https://old.test/a.png',
    next = 'https://new.test/a.png';
  const rewrite = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  const html = '<img srcset="' + url + ' 1x, https://old.test/b.png 2x">';
  assert.equal(rewrite('html', html), html.replace(url, next));
  const shared = '![alt][x] [link][x]\n\n[x]: ' + url;
  assert.equal(rewrite('markdown', shared), shared);
  const only = '![alt][x]\n\n[x]: ' + url;
  assert.equal(rewrite('markdown', only), only.replace(url, next));
});

test('migration only edits image destination tokens, never a URL used as the label or title', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const u = 'https://old.test/a.png',
    v = 'https://new.test/a.png';
  const edit = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  const label = '![' + u + ']\n\n[' + u + ']: ';
  assert.equal(edit('markdown', label + u), label + v);
  const title = ' "x ](' + u + '")';
  assert.equal(edit('markdown', '![x](' + u + title), '![x](' + v + title);
});

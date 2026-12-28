import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

test('storage migration copies before rewriting, preserves legacy files and is repeatable', async () => {
  const work = await mkdtemp(join(tmpdir(), 'blog-rewrite-'));
  const checkpoint = join(work, 'progress.jsonl');
  const old = 'siji-blog-media',
    current = 'zhishi-blog-media';
  const objects = new Map([[old + '/folder/image.webp', 'image']]);
  const buckets = [{ id: old, public: true }];
  const copies = [];
  let listing = 0;
  let corruptRead = 0;
  let missingSize = false;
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
    if (route === '/rest/v1/rpc/zhishi_maintenance') {
      assert.equal(req.headers['x-zhishi-maintenance'], body.p_token);
      return send(200, true);
    }
    if (route === '/storage/v1/bucket') {
      if (req.method === 'GET') return send(200, buckets);
      buckets.push({ id: body.id, public: body.public });
      return send(200, { name: body.id });
    }
    if (route === '/storage/v1/object/list/' + old) {
      if (body.prefix === 'folder') {
        if (++listing > 30) return send(400, { message: 'pagination stalled' });
        if (!body.offset)
          return send(
            200,
            Array.from({ length: 100 }, (_, i) => ({ id: null, name: 'dir' + i })),
          );
        assert.equal(body.offset, 100);
      } else if (body.prefix) return send(200, []);
      return send(
        200,
        body.prefix === 'folder' ? [{ id: 'image', name: 'image.webp' }] : [{ id: null, name: 'folder' }],
      );
    }
    const info = '/storage/v1/object/info/';
    if (route.startsWith(info)) {
      return objects.has(route.slice(info.length))
        ? send(200, { size: missingSize ? undefined : 5, etag: 'test-etag' })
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
        if (!offset && corruptRead && --corruptRead === 0)
          return send(200, [{ ...row, markdown: undefined }]);
        return send(200, [offset ? other : row]);
      }
      assert.equal(objects.has(current + '/folder/image.webp'), true);
      if (url.searchParams.get('slug') === 'eq.second') {
        assert.equal(url.searchParams.get('updated_at'), 'eq.' + other.updated_at);
        other = { ...other, ...body };
        writes++;
        return send(200, [{ slug: other.slug, updated_at: other.updated_at }]);
      }
      assert.equal(url.searchParams.get('updated_at'), 'eq.' + row.updated_at);
      row = { ...row, ...body };
      writes++;
      return send(200, [{ slug: row.slug, updated_at: row.updated_at }]);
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
          ZHISHI_MIGRATION_LOG: checkpoint,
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
    missingSize = true;
    await assert.rejects(run('rewrite'), /对象与源对象不一致/);
    assert.equal(writes, 0);
    missingSize = false;
    const original = other;
    other = { ...other, sections: [{ heading: 'photo', blocks: [{ alt: 'missing src' }] }] };
    await assert.rejects(run('rewrite'), /读取不完整/);
    assert.equal(writes, 0);
    other = original;
    other = { ...other, markdown: legacyUrl + '\n\n![x](' + legacyUrl.replace('http:', 'http&#58;') + ')' };
    await assert.rejects(run('rewrite'), /zhishi_posts\/second markdown/);
    assert.equal(writes, 0);
    other = original;
    for (const pass of [1, 2]) {
      corruptRead = pass;
      await assert.rejects(run('rewrite'), /读取不完整/);
      assert.equal(writes, 0);
      await assert.rejects(readFile(checkpoint), /ENOENT/);
    }
    await run('rewrite');
    assert.equal(writes, 2);
    assert.equal((await readFile(checkpoint, 'utf8')).trim().split('\n').length, 2);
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
    assert.equal((await readFile(checkpoint, 'utf8')).trim().split('\n').length, 2);
    assert.equal(other.markdown, row.markdown);
    assert.equal(copies.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(checkpoint, { force: true });
    await rmdir(work);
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

test('migration compares normalized hosts and paths while preserving original URL suffixes', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const root = 'https://old.test/storage/old/';
  const next = 'https://new.test/storage/new/';
  const rewrite = mediaRewriter(root, next, new Set(['a.png']));
  for (const prefix of [root, 'HTTPS://OLD.TEST/storage/old/']) {
    const src = prefix + './a.png?w=1&amp;h=2';
    const dest = next + './a.png?w=1&amp;h=2';
    const html = '<img src="' + src + '" srcset="' + src + ' 2x">';
    assert.equal(rewrite('html', html), html.replaceAll(src, dest));
    assert.equal(rewrite('markdown', '![](' + src + ')'), '![](' + dest + ')');
    assert.deepEqual(rewrite('sections', [{ blocks: [{ src }] }]), [{ blocks: [{ src: dest }] }]);
  }
  for (const url of [
    root + '../a.png',
    root + '../old/a.png',
    root + 'missing.png',
    root.replace('/old/', '/OLD/') + 'a.png',
  ]) {
    const image = '<img src="' + url + '">';
    assert.equal(rewrite('html', image), image);
  }
});

test('HTTPS migrations include network-path images but keep local legacy figures and ordinary links', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const edit = mediaRewriter('https://old.test/media/', 'https://new.test/images/', new Set(['a.png']));
  const src = '//OLD.test/media/a.png?w=2&amp;v=3#crop',
    dest = 'https://new.test/images/a.png?w=2&amp;v=3#crop';
  const html = '<img src="' + src + '" srcset="' + src + ' 1x, //old.test/media/b.png 2x">';
  for (const field of ['html', 'markdown']) {
    assert.equal(edit(field, html), html.replaceAll(src, dest));
    assert.throws(() => edit(field, html.replaceAll('//OLD', '/&#9;/OLD')), /无法可靠定位/);
  }
  const md = '![](' + src + ') [more](' + src + ')\n\n![photo][x]\n\n[x]: ' + src;
  assert.equal(edit('markdown', md), '![](' + dest + ') [more](' + src + ')\n\n![photo][x]\n\n[x]: ' + dest);
  const sections = [{ blocks: [{ src }] }];
  assert.deepEqual(edit('sections', sections), sections);
});
test('network-path HTML sources are classified after browser whitespace removal', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const gap of ['&#9;', '&#10;', '&#13;', '\n']) {
    const source = 'Text\n\n<img src="/' + gap + '/images.test/a.png">';
    const seen = [];
    const { markdown } = await importMarkdown(source, {
      filename: 'a.md',
      isStoredMedia(u) {
        seen.push(u.href);
        return true;
      },
    });
    assert.deepEqual(seen, ['https://images.test/a.png']);
    assert.equal(markdown, source);
    await assert.rejects(
      importMarkdown(source.replace('/images.test', '\\images.test'), { filename: 'a.md' }),
      /本地路径/,
    );
  }
});
test('encoded image roots trigger preflight even without a literal legacy URL', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const edit = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  const url = 'https&#58;//old.test/a.png';
  for (const [field, source] of [
    ['html', '<img src="' + url + '">'],
    ['markdown', '![example](' + url + ')'],
    ['markdown', '![example](https\\://old.test/a.png)'],
  ])
    assert.throws(() => edit(field, source), /无法可靠定位图片地址/);
  const example = '~~~\n![example](' + url + ')\n~~~';
  assert.equal(edit('markdown', example), example);
});

test('migration respects shared inline HTML references and original BOM offsets', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const edit = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  const shared = '<code>[link][ref]</code> ![image][ref]\n\n[ref]: https://old.test/a.png';
  assert.equal(edit('markdown', shared), shared);
  for (const prefix of ['> <pre>code', '- <pre>code', '> - <pre>code']) {
    for (const content of ['![alt](https://old.test/a.png)', '<img src="https://old.test/a.png">']) {
      const source = prefix + '\n\n' + content;
      assert.equal(edit('markdown', source), source.replace('old.test', 'new.test'));
    }
  }
  for (const quote of ['', '> ']) {
    const source = quote + '- <pre>abc\n' + quote + '- ![](https://old.test/a.png)';
    assert.equal(edit('markdown', source), source.replace('old.test', 'new.test'));
  }
  for (const example of [
    '![x](https://old.test/a.png)',
    '<img src="https://old.test/a.png">',
    '![x][ref]\n\n[ref]: https://old.test/a.png',
  ]) {
    const source = '\uFEFF' + example;
    assert.equal(edit('markdown', source), source.replace('old.test', 'new.test'));
  }
});

test('migration matches browser URL whitespace without changing the source suffix', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const edit = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  const section = (src) => [{ heading: 'Image', blocks: [{ src, alt: 'Photo' }] }];
  for (const tail of ['a.\tpng', 'a.\npng', 'a.png ']) {
    assert.deepEqual(
      edit('sections', section('https://old.test/' + tail)),
      section('https://new.test/' + tail),
    );
  }
  const untouched = section('https://old.test/a.png\u00a0');
  assert.deepEqual(edit('sections', untouched), untouched);
  assert.throws(() => edit('sections', section('https://ol\nd.test/a.png')), /无法可靠定位/);
  for (const field of ['html', 'markdown']) {
    for (const split of ['&#9;', '&#10;', '&NewLine;', '\t', '\r\n']) {
      const src = '<img src="https://old.test/a.' + split + 'png?width=1&amp;height=2">';
      assert.equal(edit(field, src), src.replace('old.test', 'new.test'));
      assert.throws(() => edit(field, '<img src="https://ol' + split + 'd.test/a.png">'), /无法可靠定位/);
    }
    const encoded = '<img src="https://old.test/a.%09png">';
    assert.equal(edit(field, encoded), encoded);
    const nbsp = '<img src="https://old.test/a.png&nbsp;">';
    assert.equal(edit(field, nbsp), nbsp);
  }
});

test('migration verifies the URL the Markdown renderer emits for whitespace entities', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const old = 'https://old.test/';
  const next = 'https://new.test/';
  const rewrite = mediaRewriter(old, next, new Set(['a.png']));
  for (const [path, encoded] of [
    ['a.&#9;png', 'a.%09png'],
    ['a.&#10;png', 'a.%0Apng'],
    ['a.png&#32;', 'a.png%20'],
    ['x&#92;b.png', 'x%5Cb.png'],
  ]) {
    for (const source of ['![](' + old + path + ')', '![img][x]\n\n[x]: ' + old + path]) {
      const seen = [];
      const { article, markdown } = await importMarkdown(source, {
        filename: 'a.md',
        isStoredMedia: (u) => {
          seen.push(u.href);
          return true;
        },
      });
      assert.deepEqual(seen, [old + encoded]);
      assert.ok(article.html.includes('src="' + old + encoded + '"'));
      assert.equal(markdown, source);
      assert.equal(rewrite('html', article.html), article.html);
      assert.equal(rewrite('markdown', source), source);
    }
  }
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

test('nested labels never redirect inner links during image migration', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const u = 'https://old.test/image.jpg',
    v = 'https://new.test/image.jpg';
  const change = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['image.jpg']));
  for (const inner of [u, 'https://link.example/docs']) {
    const prefix = '![a [test](' + inner + ')](';
    const next = change('markdown', prefix + u + ')');
    assert.equal(next, prefix + v + ')');
    assert.equal(change('markdown', next), next);
  }
});

test('migration handles escaped query strings produced by the Markdown renderer', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const old = 'https://old.test/',
    next = 'https://new.test/';
  const rewrite = mediaRewriter(old, next, new Set(['a.png']));
  const url = old + 'a.png?w=20&h=30';
  const { article } = await importMarkdown(
    '![test](' + url + ')\n\n<img srcset="' + url + ' 1x, ' + url + ' 2x">',
    { filename: 'photo.md', isStoredMedia: () => true },
  );
  assert.ok(article.html.includes('&#x26;'));
  assert.equal(rewrite('html', article.html), article.html.replaceAll(old, next));
  for (const escape of ['&#38;', '&#x26;', '&amp;', '&AMP;']) {
    const proxy = 'https://proxy.test/?w=20' + escape + 'url=' + url;
    const sample = (root) => '<img srcset="' + proxy + ' 1x, ' + root + 'a.png 2x">';
    assert.equal(rewrite('markdown', sample(old)), sample(next));
  }
});

test('migration maps multiline Markdown container offsets back to the original source', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const rewrite = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  const url = 'https://old.test/a.png';
  for (const nl of ['\n', '\r\n', '\r']) {
    assert.throws(
      () => rewrite('markdown', '> <img src="https://ol' + nl + '> d.test/a.png">'),
      /无法可靠定位/,
    );
    for (const lines of [
      ['> <img', '> src="' + url + '">'],
      ['> <img srcset="' + url + ' 1x,', '> ' + url + ' 2x">'],
      ['> ![x](', '> ' + url, '> )'],
      ['> [x]:', '> ' + url, '>', '> ![x]'],
    ]) {
      const source = lines.join(nl);
      assert.equal(rewrite('markdown', source), source.replaceAll('old.test', 'new.test'));
    }
  }
});

test('inline raw text does not turn image examples into media imports or migration targets', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const old = 'https://old.test/';
  const next = 'https://new.test/';
  const rewrite = mediaRewriter(old, next, new Set(['example.png', 'photo.png']));
  const example = '<img src="' + old + 'example.png">';
  const actual = '<img src="' + old + 'photo.png">';
  for (const tag of ['textarea', 'script', 'style', 'title', 'iframe']) {
    const literal = 'A <' + tag + '><' + tag + '>' + example + '</' + tag + '> ';
    const source = literal + actual;
    for (const field of ['html', 'markdown'])
      assert.equal(rewrite(field, source), literal + actual.replace(old, next));
    const seen = [];
    const { article, markdown } = await importMarkdown(source, {
      filename: 'examples.md',
      isStoredMedia(url) {
        seen.push(url.href);
        return true;
      },
    });
    assert.deepEqual(seen, [old + 'photo.png']);
    assert.equal(markdown, source);
    assert.match(article.html, /<img src="https:\/\/old.test\/photo.png"/);
    const refs =
      'A <' + tag + '>![](' + old + 'example.png) ![x][ref]</' + tag + '>\n\n[ref]: ' + old + 'example.png';
    assert.equal(rewrite('markdown', refs), refs);
  }
});

test('inline examples cannot swallow the real Markdown image after their closing tag', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const old = 'https://old.test/';
  const rewrite = mediaRewriter(old, 'https://new.test/', new Set(['a.png', 'b.png']));
  for (const tag of ['script', 'textarea', 'style', 'title', 'iframe']) {
    const example = 'A <' + tag + '>![](https://old.test/a.png)</' + tag + '> ';
    const source = example + '![](https://old.test/b.png)';
    const seen = [];
    const { article } = await importMarkdown(source, {
      filename: 'a.md',
      isStoredMedia(url) {
        seen.push(url.href);
        return true;
      },
    });
    assert.deepEqual(seen, [old + 'b.png']);
    assert.match(article.html, /<img src="https:\/\/old.test\/b.png"/);
    assert.equal(rewrite('markdown', source), example + '![](https://new.test/b.png)');
    const multiline = source.replace('![](https://old.test/a.png)', 'first  \nsecond');
    const result = await importMarkdown(multiline, { filename: 'a.md', isStoredMedia: () => true });
    assert.match(result.article.html, /<img src="https:\/\/old.test\/b.png"/);
  }
});

test('unclosed tags in quoted blocks and inline text cannot hide following media', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const old = 'https://old.test/';
  const rewrite = mediaRewriter(old, 'https://new.test/', new Set(['photo.png']));
  for (const prefix of ['> <script>abc', '- <script>abc', 'Use the <script> tag', 'Demo <video controls>']) {
    const source = prefix + '\n\n![Example](https://old.test/photo.png)';
    const seen = [];
    const { article } = await importMarkdown(source, {
      filename: 'a.md',
      isStoredMedia(url) {
        seen.push(url.href);
        return true;
      },
    });
    assert.match(article.html, /<img src="https:\/\/old.test\/photo.png"/);
    assert.deepEqual(seen, [old + 'photo.png']);
    assert.equal(rewrite('markdown', source), source.replace('old.test', 'new.test'));
    await assert.rejects(importMarkdown(source.replace(old, './'), { filename: 'a.md' }), /本地路径/);
  }
});

test('closing a block text element inside a paragraph releases subsequent real images', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const rewrite = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['b.png']));
  const url = 'https://old.test/b.png';
  for (const tag of ['iframe', 'object', 'video', 'audio']) {
    const source = `Intro\n\n<${tag}>\n\nfallback </${tag}>\n\n![](${url})\n\n<img src="${url}">\n\n## Title\n\nEnd`;
    const seen = [];
    const { article } = await importMarkdown(source, {
      filename: 'a.md',
      isStoredMedia(u) {
        seen.push(u.href);
        return true;
      },
    });
    assert.deepEqual(seen, [url, url]);
    assert.equal(article.html.match(/<img /g)?.length, 2);
    assert.equal(article.title, 'Title');
    assert.match(article.html, /<p>End<\/p>/);
    assert.equal(rewrite('markdown', source), source.replaceAll('old.test', 'new.test'));
    await assert.rejects(
      importMarkdown(source.replaceAll(url, './local.png'), { filename: 'a.md' }),
      /本地路径/,
    );
  }
});

test('raw text spanning paragraphs cannot expose fallback images, headings or summaries', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const rewrite = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  for (const tag of ['iframe', 'video', 'audio', 'object', 'title', 'xmp']) {
    const body = `<${tag}>\n\nFallback\n\n# Hidden\n\nMore\n\n<img src="./local.png">\n\n![](https://old.test/a.png)\n\n</${tag}>`;
    const source = body + '\n\n## Visible\n\nBody\n\n![](https://old.test/a.png)';
    const seen = [];
    const { article, markdown } = await importMarkdown(source, {
      filename: 'a.md',
      isStoredMedia(url) {
        seen.push(url.href);
        return true;
      },
    });
    assert.equal(markdown, source);
    assert.deepEqual(seen, ['https://old.test/a.png']);
    assert.equal(article.title, 'Visible');
    assert.equal(article.excerpt, 'Body');
    assert.equal(article.html.match(/<img /g)?.length, 1);
    if (['iframe', 'video', 'audio', 'object'].includes(tag))
      assert.doesNotMatch(article.html, /Fallback|Hidden|More|local\.png/);
    else assert.match(article.html, /&#x3C;img src="\.\/local.png">/);
    assert.equal(rewrite('markdown', source), body + '\n\n## Visible\n\nBody\n\n![](https://new.test/a.png)');
  }
});

test('GFM ignores images and footnotes in table cells beyond the header width', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const edit = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  for (const url of ['./a.png', 'https://old.test/a.png']) {
    const source = 'a|b\n-|-\n1|2|[^n]|![](' + url + ')\n\n[^n]: ![](' + url + ')';
    const { article, markdown } = await importMarkdown(source, {
      filename: 't.md',
      isStoredMedia() {
        assert.fail('invisible image');
      },
    });
    assert.equal(markdown, source);
    assert.doesNotMatch(article.html, /img|footnote/);
    assert.equal(edit('markdown', source), source);
  }
});

test('footnote markup is isolated from the body and only referenced notes supply media', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const url = 'https://old.test/a.png';
  const edit = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  for (const opener of ['<video>', '<iframe>', '<object>', '<video>hidden</video>']) {
    const source = 'Intro[^n]\n\n[^n]: ' + opener + '\n\n## Visible\n\nBody\n\n![](' + url + ')';
    const seen = [];
    const { article } = await importMarkdown(source, {
      filename: 'a.md',
      isStoredMedia(u) {
        seen.push(u.href);
        return true;
      },
    });
    assert.equal(article.title, 'Visible');
    assert.match(article.html, /<p>Body<\/p>/);
    assert.match(article.html, /id="user-content-user-content-fn-n"/);
    assert.deepEqual(seen, [url]);
    assert.equal(edit('markdown', source), source.replace('old.test', 'new.test'));
  }
  const unused = '\n\n[^unused]: ![](./local.png) <img src="' + url + '">';
  const shared = '![visible][r]\n\n[^unused]: [link][r]\n\n[r]: ' + url;
  assert.equal(edit('markdown', shared), shared);
  const body = 'Body[^a]\n\n[^a]: See [^b]\n\n[^b]: ![](' + url + ') [^a]';
  for (const prefix of [
    'Body',
    'Body <video>hidden[^unused]</video>',
    'Body\n\n<template>\n\nRef[^unused]\n\n</template>',
    'Body\n\n<template><img src="./local.png"></template>',
    body,
  ]) {
    const seen = [];
    const { article, markdown } = await importMarkdown(prefix + unused, {
      filename: 'a.md',
      isStoredMedia(u) {
        seen.push(u.href);
        return true;
      },
    });
    assert.equal(markdown, prefix + unused);
    assert.deepEqual(seen, prefix === body ? [url] : []);
    assert.equal(article.html.includes('<img '), prefix === body);
    assert.equal(edit('markdown', markdown), prefix.replace('old.test', 'new.test') + unused);
  }
});

test('raw text spanning HTML fragments ignores tag examples before a closing tag and image', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const rewrite = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['b.png']));
  for (const nl of ['\n', '\r\n']) {
    const prefix = ['Intro', '', '<iframe>', '', '<script>example</iframe>'].join(nl);
    const url = 'https://old.test/b.png';
    const source = prefix + '<img src="' + url + '" srcset="' + url + ' 1x">';
    const seen = [];
    const { article } = await importMarkdown(source, {
      filename: 'a.md',
      isStoredMedia(u) {
        seen.push(u.href);
        return true;
      },
    });
    assert.match(article.html, /<img src="https:\/\/old.test\/b.png"/);
    assert.deepEqual(seen, [url, url]);
    assert.equal(rewrite('markdown', source), source.replaceAll('old.test', 'new.test'));
    await assert.rejects(
      importMarkdown(source.replaceAll(url, './local.png'), { filename: 'a.md' }),
      /本地路径/,
    );
  }
});

test('visible Markdown references resolve to the first definition even inside a removed block', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const rewrite = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['b.png', 'unused.png']));
  for (const tag of ['video', 'audio', 'iframe', 'title']) {
    for (const prefix of ['', '> ', '- ']) {
      const source =
        '<' +
        tag +
        '>\n\n' +
        prefix +
        '[ref]: https://old.test/b.png\n\n</' +
        tag +
        '>\n\n![Visible][ref]\n\n[ref]: https://old.test/unused.png';
      const seen = [];
      const { article } = await importMarkdown(source, {
        filename: 'a.md',
        isStoredMedia(url) {
          seen.push(url.href);
          return true;
        },
      });
      assert.match(article.html, /<img src="https:\/\/old.test\/b.png"/);
      assert.deepEqual(seen, ['https://old.test/b.png']);
      assert.equal(rewrite('markdown', source), source.replace('old.test', 'new.test'));
    }
  }
});

test('removed object fallbacks never trigger image imports or migration', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const rewrite = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  const source = '<object>\n\n![Fallback](./a.png)\n\n<img src="./a.png">\n\n</object>\n\nBody';
  const { article } = await importMarkdown(source, { filename: 'a.md' });
  assert.equal(article.html.trim(), '<p>Body</p>');
  const external = source.replaceAll('./', 'https://old.test/');
  assert.equal(rewrite('markdown', external), external);
});

test('image migration skips audio and video sources alongside a picture', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const rewrite = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png', 'clip.mp4']));
  const video = '<video><source src=" https://old.test/clip.mp4 "></video>';
  const audio = '<audio><source srcset="clip 1z"></audio>';
  const picture = '<picture><source srcset="https://old.test/a.png 1x"></picture>';
  const nested =
    '<picture><span><source srcset="./a.png 2x"></span><source srcset="/b.png 1x"><img src="/ok.png"></picture>';
  const { article } = await importMarkdown(nested, { filename: 'test.md' });
  assert.doesNotMatch(article.html, /a\.png/);
  assert.match(article.html, /b\.png 1x/);
  for (const markup of ['**<source srcset="./a.png">**', '\n\n> <source srcset="./a.png">\n\n']) {
    const sample = '<picture>' + markup + '<img src="/ok.png"></picture>';
    const { article } = await importMarkdown(sample, { filename: 'test.md' });
    assert.match(article.html, /ok\.png/);
    assert.doesNotMatch(article.html, /a\.png/);
    const external = sample.replace('./a.png', 'https://old.test/a.png');
    assert.equal(rewrite('markdown', external), external);
  }
  for (const field of ['markdown', 'html']) {
    const external = nested
      .replace('./a.png', 'https://old.test/a.png')
      .replace('/b.png', 'https://old.test/a.png');
    assert.equal(rewrite(field, external), external.replace('old.test/a.png 1x', 'new.test/a.png 1x'));
    for (const candidate of ['junk 1z', 'https://old.test/a.png 1x']) {
      const ignored = '<source srcset="' + candidate + '">';
      assert.equal(rewrite(field, ignored + picture), ignored + picture.replace('old.test', 'new.test'));
    }
    assert.equal(
      rewrite(field, video + audio + picture),
      video + audio + picture.replace('old.test', 'new.test'),
    );
  }
});

test('srcset migration stops on malformed descriptors before changing other candidates', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const rewrite = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  const url = 'https://old.test/a.png';
  for (const field of ['markdown', 'html']) {
    assert.throws(() => rewrite(field, '<img srcset="' + url + ' 1x, ' + url + ' 2z">'), /srcset/);
    assert.throws(() => rewrite(field, '<img srcset="' + url + ' 100h">'), /srcset/);
    const reversed = '<img srcset="' + url + ' 200h 400w">';
    assert.equal(rewrite(field, reversed), reversed.replace('old.test', 'new.test'));
    const valid = '<img srcset="/a,b.jpg, ' + url + ' 400w 200h">';
    assert.equal(rewrite(field, valid), valid.replace('old.test', 'new.test'));
  }
});

test('srcset migration preserves nested URLs and repeated candidates in parser order', async () => {
  const { mediaRewriter } = await import('../scripts/media-references.mjs');
  const rewrite = mediaRewriter('https://old.test/', 'https://new.test/', new Set(['a.png']));
  const old = 'https://old.test/a.png',
    next = 'https://new.test/a.png';
  const proxy = 'https://cdn.test/resize?w=20&amp;url=' + old;
  for (const field of ['markdown', 'html']) {
    const padded = '<img src="&#32; ' + old + ' &#9;">';
    assert.equal(rewrite(field, padded), padded.replace(old, next));
    for (const tag of ['img', 'source']) {
      const candidateList = (url) =>
        '<' + tag + ' srcset="' + proxy + ' 1x, ' + url + ' 2x, ' + proxy + ' 3x, ' + url + ' 4x">';
      if (tag === 'source') assert.equal(rewrite(field, candidateList(old)), candidateList(old));
      const sample = (url) =>
        tag === 'source'
          ? '<picture>' + candidateList(url) + '<img src="/fallback.png"></picture>'
          : candidateList(url);
      assert.equal(rewrite(field, sample(old)), sample(next));
      for (const separator of [',&#32;', '&#44; ', ',&NewLine;', ',\r\n ']) {
        const encoded = (url) => sample(url).replaceAll(', ', separator);
        assert.equal(rewrite(field, encoded(old)), encoded(next));
      }
    }
  }
});

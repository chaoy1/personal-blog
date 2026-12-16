import sharp from 'sharp';
const validPng = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } })
  .png()
  .toBuffer();
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publishMarkdown } from '../lib/publish-markdown.mjs';
const source =
  '---\ntitle: 「新文章」\ndate: 2026-12-08\n---\n\n# 「新文章」\n\n## 小节\n\n**正文**\n\n<script>bad()</script>';
const upload = {
  filename: '文章.md',
  size: Buffer.byteLength(source),
  target: 'articles',
  path: 'unique/content.md',
  id: null,
};
function ports(options = {}) {
  const calls = [];
  return {
    calls,
    readDraft: async () => new Blob([options.source ?? source]),
    uploadMedia: async () => {
      throw new Error('No external images expected');
    },
    removeMedia: async () => {},
    removeDraft: async () => {
      calls.push('cleanup');
    },
    save: async (post, markdown) => {
      calls.push({ post, markdown });
      if (options.fail) throw new Error('database unavailable');
    },
  };
}
test('Markdown is sanitized, title heading deduplicated and the source is available for download', async () => {
  const io = ports();
  const post = await publishMarkdown(upload, { ...io, id: 'new-post', expected: null });
  assert.equal(post.title, '「新文章」');
  assert.match(post.html, /<h2>小节<\/h2>/);
  assert.doesNotMatch(post.html, /<h1|<script|bad\(\)/);
  assert.match(io.calls[0].markdown, /date: 2026-12-08/);
  assert.equal(io.calls[1], 'cleanup');
});
test('failed content write retains the staged Markdown for a retry', async () => {
  const io = ports({ fail: true });
  await assert.rejects(
    publishMarkdown(upload, { ...io, id: 'new-post', expected: null }),
    /database unavailable/,
  );
  assert.equal(io.calls.length, 1);
});
test('upload size is verified against the stored file', async () => {
  const io = ports({ source: 'x' });
  await assert.rejects(publishMarkdown(upload, { ...io, id: 'new-post', expected: null }), /大小/);
  assert.equal(io.calls.length, 0);
});

test('remote images are archived once and newly created media is removed on a later image failure', async () => {
  const { createServer } = await import('node:http');
  const server = createServer((req, res) => {
    if (req.url === '/missing') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(validPng);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const remote = 'http://public.example:' + port + '/image';
  const stored = [];
  const removed = [];
  const io = {
    ...ports(),
    id: 'image-post',
    expected: null,
    resolveMedia: async () => ({ address: '127.0.0.1', family: 4 }),
    mediaPorts: [port],
    uploadMedia: async (key, bytes, type) => {
      stored.push({ key, bytes, type });
      return 'https://media.example/' + key;
    },
    removeMedia: async (keys) => removed.push(...keys),
  };
  try {
    const text = '# 图片\n\n![一](' + remote + '#one)\n\n![二](' + remote + '#two)';
    let saved;
    const article = await publishMarkdown(
      { ...upload, size: Buffer.byteLength(text) },
      {
        ...io,
        readDraft: async () => new Blob([text]),
        save: async (post, md) => {
          saved = md;
        },
      },
    );
    assert.equal(stored.length, 1);
    assert.equal(article.mediaCount, 1);
    assert.match(article.html, /media.example/);
    assert.match(saved, /#one/);
    assert.match(saved, /#two/);
    stored.length = 0;
    const broken = text + '\n\n![失败](http://public.example:' + port + '/missing)';
    await assert.rejects(
      publishMarkdown(
        { ...upload, size: Buffer.byteLength(broken) },
        { ...io, readDraft: async () => new Blob([broken]) },
      ),
      /404/,
    );
    assert.equal(stored.length, 1);
    assert.deepEqual(removed, [stored[0].key]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
test('private network images are rejected before a request is made', async () => {
  const text = '# 拒绝私网\n\n![私网](http://127.0.0.1/image.png)';
  await assert.rejects(
    publishMarkdown(
      { ...upload, size: Buffer.byteLength(text) },
      { ...ports(), id: 'private', readDraft: async () => new Blob([text]) },
    ),
    /公网/,
  );
});

test('stored image recognition requires the exact bucket boundary', async () => {
  const { isBucketMedia } = await import('../lib/media.mjs');
  const prefix = 'https://project.example/storage/v1/object/public/zhishi-blog-media';
  assert.equal(isBucketMedia(new URL(prefix + '/image.png'), prefix), true);
  assert.equal(isBucketMedia(new URL(prefix + '-other/image.png'), prefix), false);
  assert.equal(
    isBucketMedia(new URL(prefix.replace('project.example', 'other.example') + '/image.png'), prefix),
    false,
  );
});
test('cleanup errors are recorded without rolling back committed content', async () => {
  const messages = [];
  const previous = console.error;
  console.error = (...args) => messages.push(args);
  try {
    const io = ports();
    const article = await publishMarkdown(upload, {
      ...io,
      id: 'saved',
      removeDraft: async () => ({ error: new Error('storage unavailable') }),
    });
    assert.equal(article.id, 'saved');
    assert.equal(messages.length, 1);
    assert.match(messages[0][0], /cleanup failed/);
  } finally {
    console.error = previous;
  }
});

test('an uncertain database commit retains archived media and the Markdown draft', async () => {
  const { createServer } = await import('node:http');
  const server = createServer((req, res) =>
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(validPng),
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const text = '# 内容\n\n![配图](http://public.example:' + port + '/image)';
  const io = ports();
  let removed = false;
  try {
    await assert.rejects(
      publishMarkdown(
        { ...upload, size: Buffer.byteLength(text) },
        {
          ...io,
          id: 'uncertain',
          readDraft: async () => new Blob([text]),
          resolveMedia: async () => ({ address: '127.0.0.1', family: 4 }),
          mediaPorts: [port],
          uploadMedia: async (key) => 'https://media.example/' + key,
          removeMedia: async () => {
            removed = true;
          },
          save: async () => {
            throw Object.assign(new Error('connection interrupted'), { commitUncertain: true });
          },
        },
      ),
      /connection interrupted/,
    );
    assert.equal(removed, false);
    assert.equal(io.calls.length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('database HTTP failures are uncertain even when their PostgREST code does not begin with 5', async () => {
  const { isUncertainCommit } = await import('../lib/publish-markdown.mjs');
  assert.equal(isUncertainCommit({ status: 503, error: { code: 'PGRST001' } }), true);
  assert.equal(isUncertainCommit({ status: 0, error: { code: '' } }), true);
  assert.equal(isUncertainCommit({ status: 400, error: { code: '23514' } }), false);
  assert.equal(isUncertainCommit({ status: 409, error: { code: '23505' } }), false);
});

test('rejects a title alone or an invisible sanitized body', async () => {
  for (const text of ['# Only', '# Only\n\n<script>alert(1)</script>']) {
    const io = ports({ source: text });
    await assert.rejects(
      publishMarkdown({ ...upload, size: Buffer.byteLength(text) }, { ...io, id: 'empty' }),
      /正文/,
    );
    assert.equal(io.calls.length, 0);
  }
});

test('plain table, line endings, escaped code and Unicode limits', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const options = { filename: 'a.md', id: 'a' };
  const table = '|a|b|\n|-|-|\n' + '|x|y|\n'.repeat(22500);
  const result = await importMarkdown(table, options);
  assert.equal(result.article.html.match(/<tr>/g).length, 22501);
  const code = '\x60\x60\x60js\n' + 'if (a < b && b > c) {}\n'.repeat(41000) + '\x60\x60\x60\n';
  const windows = await importMarkdown(code.replaceAll('\n', '\r\n'), options);
  assert.equal(windows.article.html, (await importMarkdown(code, options)).article.html);
  assert.ok(windows.article.html.includes('&lt;'));
  const title = 'a'.repeat(179) + '😀';
  const excerpt = 'b'.repeat(139) + '😀';
  const { article } = await importMarkdown('# ' + title + '\n\n' + excerpt, options);
  assert.equal(article.title, title);
  assert.equal(article.excerpt, excerpt);
  for (const text of ['<img>', '<img src="">', '<img src="  ">', '<p>&nbsp;</p>', '<img src="#missing">']) {
    await assert.rejects(importMarkdown('# Title\n\n' + text, options), /正文/);
  }
  assert.match((await importMarkdown('![ok](/assets/riverside.jpg)', options)).article.html, /<img/);
});

test('mixed documents preserve metadata, code and tables, reject invisible oversized code', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const options = { filename: 'fallback.md', id: 'mixed' };
  const table = '|a|b|\n|-|-|\n' + '|x|y|\n'.repeat(22500);
  const code = '\x60\x60\x60js\n' + 'if (a < b && b > c) {}\n'.repeat(41000) + '\x60\x60\x60\n';
  for (const prefix of ['# Heading\n\n', '---\ntitle: Heading\n---\n\n']) {
    const source = prefix + 'Intro\n\n' + table + '\n' + code + '\n## End\n\nFin';
    const { article, markdown } = await importMarkdown(source, options);
    assert.equal(article.title, 'Heading');
    assert.equal(article.excerpt, 'Intro');
    assert.equal(article.html.match(/<tr>/g).length, 22501);
    assert.ok(article.html.includes('&lt;'));
    assert.ok(article.html.includes('<h2>End</h2>'));
    assert.equal(markdown, source);
  }
  await assert.rejects(
    importMarkdown('# Only\n\n\x60\x60\x60\n' + ' '.repeat(132000) + '\n\x60\x60\x60', options),
    /正文为空/,
  );
});

test('server checks the actual staged target and version before writing', async () => {
  const version = '2026-12-14T00:00:00.000Z';
  const text = '<!-- zhishi-version: articles/original ' + version + ' -->' + 'x'.repeat(4096);
  const io = ports({ source: text });
  const ticket = { ...upload, size: Buffer.byteLength(text), sourceVersion: version };
  await assert.rejects(publishMarkdown({ ...ticket, id: 'other' }, io), /其他文章/);
  await assert.rejects(publishMarkdown({ ...ticket, id: 'original', sourceVersion: null }, io), /凭证不符/);
  assert.deepEqual(io.calls, []);
});

test('code examples survive import, with or without a genuine version trailer', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const example = '<!-- zhishi-version: about 2026-12-14T00:00:00Z -->';
  const marker = '<!-- zhishi-version: articles/original 2026-12-14T02:00:00Z -->';
  for (const sample of [
    '~~~html\n' + example + '\n~~~',
    '\x60\x60\x60\x60\n\x60\x60\x60\n' + example + '\n\x60\x60\x60\x60',
    '\x60' + example + '\x60',
    '    ' + example,
    '<pre><code>' + example + '</code></pre>',
    '> ~~~\n> ' + example + '\n> ~~~',
  ]) {
    const raw = 'Demo\n\n' + sample + '\n\nBody';
    assert.equal(readDraftSource(raw).source, raw);
    const source = raw + '\n\n' + marker + '\n';
    const parsed = readDraftSource(source);
    assert.equal(parsed.target, 'articles/original');
    assert.equal(parsed.source, raw);
    const io = ports({ source });
    await publishMarkdown(
      { ...upload, id: 'original', size: Buffer.byteLength(source), sourceVersion: parsed.version },
      { ...io, id: 'original' },
    );
    assert.equal(io.calls[0].markdown, raw);
  }
});
test('GFM footnote, backlink and custom anchor resolve after sanitization', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { repairFragments } = await import('../lib/fragments.mjs');
  const {
    article: { html },
  } = await importMarkdown(
    'Footnote[^1]\n\n[^1]: Text\n\n[section](#my-heading)\n\n<h2 id="my-heading">Heading</h2>',
    { filename: 'test.md' },
  );
  const hrefs = [...html.matchAll(/href="#([^"]+)"/g)];
  assert.equal(hrefs.length, 3);
  for (const [, fragment] of hrefs) assert.ok(html.includes('id="' + fragment + '"'));
  assert.equal(repairFragments(html), html);
});
test('table autolinks stay identical across the compact threshold', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const n of [10, 35000]) {
    const data = '| Home |\n| --- |\n| Go www.example.com now |\n| ' + 'a'.repeat(n) + ' |';
    const r = await importMarkdown(data, { filename: 'test.md', id: 'a' });
    assert.ok(r.article.html.includes('Go <a href="http://www.example.com">www.example.com</a> now'));
  }
});
test('dates use the PostgreSQL calendar and reject malformed timestamps', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const load = (date) => importMarkdown('---\ndate: "' + date + '"\n---\n\nBody', { filename: 'test.md' });
  for (const date of ['0000-01-01', '2025-02-29', '2025-02-01 Totally invalid', '2026-01-01T28:00'])
    await assert.rejects(load(date), /日期/);
  for (const date of ['2024-02-29', '2024-02-29T12:34:56.789+08:00', '2024-02-29 01:05'])
    assert.equal((await load(date)).article.date, '2024-02-29');
});

test('rebuilding legacy HTML keeps the stored publication date authoritative', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { article } = await importMarkdown('---\ndate: 0000-01-01\n---\n\nHistorical body', {
    filename: 'legacy.md',
    restoring: true,
    previous: { date: '2023-01-10' },
  });
  assert.equal(article.date, '2023-01-10');
  assert.match(article.html, /Historical body/);
});

test('real raster decoding rejects damaged or mislabeled assets', async () => {
  const { validateImage } = await import('../lib/media.mjs');
  await assert.rejects(validateImage(Buffer.from('not png'), 'png'), /图片/);
  await assert.rejects(validateImage(validPng.subarray(0, 40), 'png'), /图片/);
  await assert.rejects(validateImage(validPng, 'jpg'), /图片/);
  for (const [format, ext] of [
    ['png', 'png'],
    ['jpeg', 'jpg'],
    ['gif', 'gif'],
    ['webp', 'webp'],
    ['avif', 'avif'],
  ]) {
    await validateImage(await sharp(validPng).toFormat(format).toBuffer(), ext);
  }
});
test('invalid document fields fail before saving and unrelated content survives an empty table', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const opt = { filename: 'note.md', id: 'note' };
  for (const bad of ['\u2060', '\u00ad\u200e', '\u202e\u2066', '~~~\n\u2060\n~~~', '\u2060'.repeat(35000)])
    await assert.rejects(importMarkdown(bad, opt), /正文/);
  for (const bad of ['+23:59', '+14:01', '-15:00'])
    await assert.rejects(importMarkdown('---\ndate: 2026-12-12T00:00' + bad + '\n---\n\nbody', opt), /日期/);
  await assert.rejects(importMarkdown('Body\0text', opt), /空字符/);
  await assert.rejects(importMarkdown('Body', { ...opt, filename: '.md' }), /标题/);
  const table = '| |\n|-|\n' + '| |\n'.repeat(12000);
  await assert.rejects(importMarkdown(table, opt), /正文/);
  assert.match((await importMarkdown('Text\n\n' + table, opt)).article.html, /<p>Text<\/p>\s*<table>/);
  for (const lang of ['c++', 'c#', 'objective-c', 'f#', 'cpp']) {
    const { article } = await importMarkdown('~~~' + lang + '\n' + 'a;\n'.repeat(45000) + '~~~', opt);
    assert.ok(article.html.includes('language-' + lang + '"'));
  }
});
test('titles retain images and links while plain heading duplicates are removed', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const opt = { filename: 'post.md' };
  assert.match((await importMarkdown('# Hello ![Cover](/assets/riverside.jpg)', opt)).article.html, /<img/);
  assert.match((await importMarkdown('# [Docs](/articles)\n\nBody', opt)).article.html, /href="\/articles"/);
});

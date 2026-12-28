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
test('publish preserves the UTF-8 BOM in downloaded drafts without rendering it', async () => {
  for (const body of ['# Title\n\nBody', 'x'.repeat(132000), '---\ntitle: Test\n---\n\nText']) {
    const raw = '\uFEFF' + body;
    const io = ports({ source: raw });
    const article = await publishMarkdown({ ...upload, size: Buffer.byteLength(raw) }, { ...io, id: 'bom' });
    assert.ok(io.calls[0].markdown === raw);
    assert.ok(!article.html.includes('\uFEFF'));
  }
});
test('large blocks work with a UTF-8 BOM before the block or before an earlier heading', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { readDraftSource } = await import('../lib/validation.mjs');
  for (const prefix of ['\uFEFF', '\uFEFF# Title\n\n']) {
    for (const body of ['~~~\n' + '<>\n'.repeat(45000) + '~~~', '|x|\n|-|\n' + '|a|\n'.repeat(35000)]) {
      const source = prefix + body + '\n\nEnd';
      const { article, markdown } = await importMarkdown(source, { filename: 'file.md' });
      assert.ok(markdown === source);
      assert.ok(article.html.endsWith('<p>End</p>'));
      const versioned = source + '\n\n<!-- zhishi-version: about 2026-12-14T00:00:00Z -->\n';
      assert.ok(readDraftSource(versioned).source === source);
    }
  }
});
test('long Unicode lines after a heading or before a newline do not overflow the table scanner', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const [prefix, c, suffix] of [
    ['\uFEFF', 'a', '\n'],
    ['# Title\n\n', '文', ''],
  ]) {
    const line = c.repeat(4194304);
    const source = prefix + line + suffix;
    const { article, markdown } = await importMarkdown(source, { filename: 'a.md' });
    assert.ok(markdown === source);
    assert.ok(article.html === '<p>' + line + '</p>');
  }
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
    const images = '<img srcset="' + remote + '?crop=1,2 320w 180h, /local.png 640w 360h">';
    const localized = await publishMarkdown(
      { ...upload, size: Buffer.byteLength(images) },
      {
        ...io,
        readDraft: async () => new Blob([images]),
        save: async (_, md) => {
          saved = md;
        },
      },
    );
    const rewritten = 'https://media.example/' + stored[1].key + ' 320w 180h, /local.png 640w 360h';
    for (const value of [saved, localized.html]) {
      assert.ok(value.includes(rewritten));
      assert.ok(!value.includes(remote));
    }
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
test('archiving changes only visible image addresses and preserves literal Markdown on reimport', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { createServer } = await import('node:http');
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(validPng);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const remote = 'http://public.example:' + port + '/image';
  const stored = 'https://media.example/p.png';
  const opts = {
    filename: 'post.md',
    resolveMedia: async () => ({ address: '127.0.0.1', family: 4 }),
    mediaPorts: [port],
    storeMedia: async () => stored,
    isStoredMedia: (url) => url.hostname === 'media.example',
  };
  try {
    const mixed =
      '![](' +
      remote +
      '&#9;.png)\n\n![][ref]\n\n[ref]: ' +
      remote +
      '.png&#32;\n\n<img src="' +
      remote +
      '&#9;.png">';
    await importMarkdown(mixed, opts);
    assert.deepEqual(requests, ['/image%09.png', '/image.png%20', '/image.png']);
    for (const nl of ['\n', '\r\n', '\r']) {
      const prefix = '\uFEFF# Post' + nl + nl;
      const literal = [
        '',
        '',
        'A <textarea>[x] and [example]</textarea>',
        '',
        '[link][x]',
        '',
        '[x]: ' + remote + ' "Title"',
        '',
        '~~~js',
        'x'.repeat(33000),
        '~~~',
        '',
      ].join(nl);
      const raw =
        prefix +
        '![if][x]' +
        literal +
        nl +
        '> <img' +
        nl +
        '> src="' +
        remote +
        '">' +
        nl +
        nl +
        '![](<' +
        remote +
        '#part>)';
      const expected =
        prefix +
        '![if](' +
        stored +
        ' "Title")' +
        literal +
        nl +
        '> <img' +
        nl +
        '> src="' +
        stored +
        '">' +
        nl +
        nl +
        '![](<' +
        stored +
        '#part>)';
      const { article, markdown } = await importMarkdown(raw, opts);
      assert.ok(markdown === expected, markdown.slice(0, 170));
      assert.equal((await importMarkdown(markdown, opts)).article.html, article.html);
      const definition = prefix + '![alt][id]' + nl + nl + '> [id]:' + nl + '>    <' + remote + '> "Photo"';
      const result = await importMarkdown(definition, opts);
      assert.equal(result.markdown, definition.replace(remote, stored));
      for (const prefix of ['', '> ']) {
        for (const field of [
          'srcset="' + remote + ' 1x,\n /b 2x"',
          "SRC = '\n" + remote + "\n'",
          'src=\n"' + remote + '"',
          'srcset="' + remote + '&#32;1x,&#10;/b?a=1&amp;b=2 2x"',
        ]) {
          const sample = ('<img ' + field + '>\n# real\n\nmore')
            .split('\n')
            .map((l) => prefix + l)
            .join(nl);
          const first = await importMarkdown(sample, opts);
          assert.equal(first.markdown, sample.replace(remote, stored));
          const second = await importMarkdown(first.markdown, opts);
          assert.equal(second.article.html, first.article.html);
          assert.equal(second.article.title, first.article.title);
        }
      }
    }
    for (const attr of [
      'src="' + remote + '#a&#124;b"',
      'srcset="' + remote + ' 1x,&#13;/b?a=1&#124;2 2x"',
    ]) {
      const source = 'a|b\n-|-\n<img ' + attr + '>|tail';
      const { article, markdown } = await importMarkdown(source, opts);
      assert.equal(markdown, source.replace(remote, stored));
      assert.match(article.html, /<td>tail<\/td>/);
      assert.equal((await importMarkdown(markdown, opts)).article.html, article.html);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('removed HTML keeps empty table cells in their original columns', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const tag of ['video', 'iframe', 'script', 'object']) {
    const removed = '<' + tag + '>hide</' + tag + '>';
    const { article } = await importMarkdown('a | ' + removed + ' | c\n-|-|-\n1|' + removed + '|3', {
      filename: 'a.md',
    });
    assert.match(article.html, /<th>a<\/th>\s*<th><\/th>\s*<th>c<\/th>/);
    assert.match(article.html, /<td>1<\/td>\s*<td><\/td>\s*<td>3<\/td>/);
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
            throw new TypeError('connection interrupted');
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
  const guard = { code: '55P03', message: 'Content maintenance in progress' };
  assert.equal(isUncertainCommit({ status: 500, error: guard }), false);
  assert.equal(isUncertainCommit({ status: 0, error: guard }), true);
  assert.equal(isUncertainCommit({ status: 500, error: { code: guard.code } }), true);
});
test('spacing before the language does not change large fenced code handling', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const code = '*'.repeat(132000);
  for (const opening of ['~~~ js', '~~~\tjs', '```   js']) {
    const source = opening + '\n' + code + '\n' + opening.slice(0, 3);
    const { article, markdown } = await importMarkdown(source, { filename: 'code.md' });
    assert.equal(markdown, source);
    assert.ok(article.html === '<pre><code class="language-js">' + code + '\n</code></pre>');
  }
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
test('title inference skips empty, invisible and image-only headings without dropping the cover', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const load = (headings) => importMarkdown(headings + '\n\nBody', { filename: 'fallback.md' });
  const cover = '# ![Cover](/assets/riverside.jpg)';
  const { article } = await load(cover + '\n\n## Introduction');
  assert.equal(article.title, 'Introduction');
  assert.match(article.html, /<img/);
  assert.equal((await load('#\n\n## Intro\n\n# Main')).article.title, 'Main');
  assert.equal((await load('##\n\n# \u200b\n\n### Subtitle')).article.title, 'Subtitle');
  assert.equal((await load(cover)).article.title, 'fallback');
  for (const omitted of ['<style>p{color:red}</style>', '<script>test()</script>', '<video>video</video>']) {
    assert.equal((await load('# ' + omitted + '\n\n## Introduction')).article.title, 'Introduction');
    const mixed = await load('# Left' + omitted + ' Right\n\nBefore' + omitted + ' after');
    assert.equal(mixed.article.title, 'Left Right');
    assert.equal(mixed.article.excerpt, 'Before after');
  }
  assert.equal(
    (await load('# <b>Hi</b> [there][x] ![photo][pic]\n\n[x]: /about\n[pic]: /a.png')).article.title,
    'Hi there',
  );
});
test('metadata only includes headings and paragraphs that survive block HTML sanitization', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const tag of ['script', 'style', 'iframe']) {
    const example = '<' + tag + '>**<b>test</b>**</' + tag + '>';
    const { article } = await importMarkdown('# ' + example + '\n\n## Good\n\nBefore ' + example + ' after', {
      filename: 'a.md',
    });
    assert.equal(article.title, 'Good');
    assert.equal(article.excerpt, 'Before after');
  }
  for (const tag of ['video', 'audio', 'object']) {
    const source =
      '<' + tag + '>\n\n# Hidden\n\nFallback\n\n</' + tag + '>\n\n## Visible[^1]\n\nBody\n\n[^1]: Note';
    const { article } = await importMarkdown(source, { filename: 'file.md' });
    assert.equal(article.title, 'Visible');
    assert.equal(article.excerpt, 'Body');
    assert.doesNotMatch(article.html, /Hidden|Fallback/);
  }
});
test('titles retain images and links while plain heading duplicates are removed', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const opt = { filename: 'post.md' };
  assert.match((await importMarkdown('# Hello ![Cover](/assets/riverside.jpg)', opt)).article.html, /<img/);
  assert.match((await importMarkdown('# [Docs](/articles)\n\nBody', opt)).article.html, /href="\/articles"/);
});

test('only a leading plain H1 is redundant, and braille blanks alone are invisible', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const load = (body) => importMarkdown('---\ntitle: First\n---\n\n' + body, { filename: 'a.md' });
  assert.match((await load('Intro\n\n# First\n\nDetails')).article.html, /<h1>First<\/h1>/);
  assert.doesNotMatch((await load('# First\n\nDetails')).article.html, /<h1>/);
  for (const body of ['\u2800', '\u2800\u200b', '~~~\n' + '\u2800'.repeat(33000) + '\n~~~'])
    await assert.rejects(load(body), /正文/);
  assert.ok((await load('\u2800\u2801')).article.html.includes('\u2801'));
});

test('large plain tables with unpiped rows still import and restore within the cell budget', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const table of [
    '|A|B|\n|-|-|\n' + '|x|y|\n'.repeat(22500),
    'A | B\n--- | ---\n' + 'x | y\n'.repeat(22500),
    'A | B\n|---|---|\n' + 'x | y\n'.repeat(22500),
    'A | B\n |---|---|\n' + '-1 | y\n'.repeat(22500),
    '  |A|B|\n   |---|---|\n' + ' | -1 | y |\n'.repeat(22500),
  ]) {
    const source = table + '-1 | y\n.25 | y\nlast | y\nnext | z|';
    for (const restoring of [true, false]) {
      const { article, markdown } = await importMarkdown(source, { filename: 'table.md', restoring });
      assert.match(article.html, /<td>last<\/td><td>y<\/td><\/tr><tr><td>next<\/td><td>z<\/td>/);
      assert.match(article.html, /<td>-1<\/td><td>y<\/td><\/tr><tr><td>\.25<\/td>/);
      assert.equal(markdown, source);
    }
  }
});

test('indented tables keep their enclosing list across the compact threshold', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const header of ['|A|B|', 'A | B']) {
    for (const size of [1, 34000]) {
      const source = '- a\n\n  ' + header + '\n  |-|-|\n  |' + 'x'.repeat(size) + '|Y|';
      const { article, markdown } = await importMarkdown(source, { filename: 'table.md' });
      assert.ok(
        article.html.indexOf('<table>') > article.html.indexOf('<li>') &&
          article.html.indexOf('</table>') < article.html.indexOf('</li>'),
      );
      assert.equal(markdown, source);
    }
  }
});
test('retried tables after Setext headings expand in source order with other large blocks', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const table = 'Title\n--\n|-|\n|-|\n' + '|a|\n'.repeat(9000);
  const code = '~~~\n' + 'b'.repeat(34000) + '\n~~~';
  for (const parts of [
    [table, code],
    [code, table, code, table],
  ]) {
    const source = parts.join('\n\n');
    const { article, markdown } = await importMarkdown(source, { filename: 'mixed.md' });
    assert.ok(markdown === source);
    assert.deepEqual(
      article.html.match(/<table>|<pre>/g),
      parts.map((part) => (part === table ? '<table>' : '<pre>')),
    );
  }
});
test('literal punctuation and multiple dashes can start an unpiped table cell', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const n of [1, 23000]) {
    const source = 'Title\n--\n|-|\n|-|\n' + '|hello|\n'.repeat(n);
    const { article, markdown } = await importMarkdown(source, { filename: 'table.md' });
    assert.ok(markdown === source);
    assert.ok(article.html.startsWith('<h2>Title</h2>'));
    assert.ok(article.html.includes('<th>-</th>'));
  }
  for (const n of [1, 33000]) {
    const body = '--\n|-|\n|' + 'x'.repeat(n) + '|';
    const standalone = await importMarkdown(body, { filename: 'table.md' });
    assert.ok(standalone.article.html.includes('<th>--</th>'));
    const heading = await importMarkdown('Title\n' + body, { filename: 'table.md' });
    assert.ok(heading.article.html.startsWith('<h2>Title</h2>'));
  }
  for (const cell of ['--', '---', '--- t', '。', '，']) {
    for (const n of [1, 22500]) {
      const source = cell + ' | y\n--- | ---\n' + (cell + ' | y\n').repeat(n);
      const { article, markdown } = await importMarkdown(source, { filename: 'table.md' });
      assert.ok(markdown === source);
      assert.ok(article.html.includes('<th>' + cell + '</th>'));
      assert.ok(article.html.includes('<td>' + cell + '</td>'));
    }
  }
});
test('large tables retain unpiped GFM rows and never promote them into excerpts', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const n of [10, 33000]) {
    const body = '|A|B|\n|-|-|\n|' + 'x'.repeat(n) + '|Y|\nfoo | bar\n\nSummary';
    const { article } = await importMarkdown(body, { filename: 'example.md' });
    assert.match(article.html, /<td>foo<\/td>\s*<td>bar<\/td>/);
    assert.equal(article.excerpt, 'Summary');
  }
});
test('invisible letters cannot bypass validation on the large literal path', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const n of [1, 131072, 131073]) {
    await assert.rejects(importMarkdown('\u3164'.repeat(n), { filename: 'file.md' }), /正文/);
  }
});
test('Unicode footnotes survive repair on import and on subsequent reads', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { repairFragments } = await import('../lib/fragments.mjs');
  for (const id of ['中文', 'é', 'hello', 'a%20b']) {
    const {
      article: { html },
    } = await importMarkdown('A[^' + id + ']\n\n[^' + id + ']: text', { filename: 'f.md' });
    assert.equal(repairFragments(html), html);
    const refs = [...html.matchAll(/href="#([^"]+)"/g)];
    assert.equal(refs.length, 2);
    for (const [, target] of refs) assert.ok(html.includes('id="' + decodeURIComponent(target) + '"'));
  }
});

test('empty tables use the same visibility policy at both sizes', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const n of [5, 33000]) {
    const table = '|\u3164|\n|-|\n|' + '\u3164'.repeat(n) + '|';
    await assert.rejects(importMarkdown(table, { filename: 'file.md' }), /正文/);
    assert.ok(
      (await importMarkdown(table + '\n\nVisible', { filename: 'file.md' })).article.html.includes('Visible'),
    );
  }
});
test('literal fences and list closers cannot consume a subsequent large code block', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const code = '*'.repeat(132000);
  for (const prefix of ['- ~~~\n  x\n  ~~~', '<div>\n~~~\n</div>', '<!--\n~~~\n-->', '<pre>\n~~~\n</pre>']) {
    const source = prefix + '\n\n~~~\n' + code + '\n~~~';
    const { article, markdown } = await importMarkdown(source, { filename: 'mixed.md' });
    assert.ok(markdown === source);
    assert.ok(article.html.endsWith('<pre><code>' + code + '\n</code></pre>'));
  }
});
test('a table example inside an indented fence cannot hide the next large code block', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const code = 'x_abc\n'.repeat(23000);
  for (const n of [32758, 33000]) {
    const example = '|A|\n|-|\n|' + 'a'.repeat(n) + '|';
    const source = '  ~~~md\n' + example + '\n~~~\n\n~~~\n' + code + '~~~';
    const { article, markdown } = await importMarkdown(source, { filename: 'mixed.md' });
    assert.ok(markdown === source);
    assert.ok(article.html.includes('<code class="language-md">' + example + '\n</code>'));
    assert.ok(article.html.endsWith('<pre><code>' + code + '</code></pre>'));
  }
});
test('short code fences and literal fence lines do not hide subsequent large tables', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { readDraftSource } = await import('../lib/validation.mjs');
  const example = 'text \x60<!-- zhishi-version: about 2026-12-14T00:00:00Z -->\x60';
  const table = '|a|b|\n|-|-|\n' + '|x|y|\n'.repeat(22500);
  for (const intro of [
    '~~~ js\na\n~~~',
    '~~~js title\na\n~~~',
    '  ~~~js\na\n~~~',
    '- ~~~\n  code\n  ~~~',
    '<div>\n~~~\n</div>',
    '<!--\n~~~\n-->',
    '\x60\x60\x60 js\na\n\x60\x60\x60',
    '<pre>\n~~~\n</pre>',
  ]) {
    for (const end of ['', '\n~~~\nb\n~~~', '\n~~~\n' + '*'.repeat(132000) + '\n~~~']) {
      const source = intro + '\n\n' + table + '\n' + example + '\n' + end;
      assert.ok(readDraftSource(source).source === source);
      const { article, markdown } = await importMarkdown(source, { filename: 'mixed.md' });
      assert.ok(markdown === source);
      assert.ok(article.html.includes('<table>'));
      if (end) assert.ok(article.html.endsWith('<pre><code>' + end.split('\n')[2] + '\n</code></pre>'));
    }
  }
});
test('HTML remains on the standard path around large literal fences and tables', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const n of [30, 33000]) {
    for (const body of ['~~~js\n' + 'x'.repeat(n) + '\n~~~', '|A|\n|-|\n|' + 'x'.repeat(n) + '|\n']) {
      const source = '<div>\n' + body + '\n</div>';
      const { article, markdown } = await importMarkdown(source, { filename: 'html.md' });
      assert.equal(markdown, source);
      assert.ok(article.html.includes(body.trimEnd()));
      assert.doesNotMatch(article.html, /<pre>|<table>/);
    }
  }
});
test('encoded and literal footnote labels point to distinct notes and backlinks', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { repairFragments } = await import('../lib/fragments.mjs');
  const {
    article: { html },
  } = await importMarkdown('a[^%61] b[^a]\n\n[^%61]: first\n[^a]: second', { filename: 'note.md' });
  assert.equal(repairFragments(html), html);
  const targets = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => decodeURIComponent(m[1]));
  assert.deepEqual(
    targets,
    ['fn-%61', 'fn-a', 'fnref-%61', 'fnref-a'].map((x) => 'user-content-user-content-' + x),
  );
  // Older imports decoded %61 before checking IDs, so both links and
  // both backlinks pointed to the literal "a" despite distinct DOM IDs.
  const historical = html.replaceAll('%2561', 'a');
  assert.notEqual(historical, html);
  assert.equal(repairFragments(historical), html);
});

test('footnote links with literal invalid percent escapes resolve in both directions', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { repairFragments } = await import('../lib/fragments.mjs');
  for (const label of ['80%CPU', '50%ab', '%FF', '章节%FF']) {
    const {
      article: { html },
    } = await importMarkdown('A[^' + label + ']\n\n[^' + label + ']: wow', { filename: 'note.md' });
    const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
    const targets = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => decodeURIComponent(m[1]));
    assert.equal(targets.length, 2);
    assert.ok(targets.every((target) => ids.has(target)));
    assert.equal(repairFragments(html), html);
  }
  const unresolved = '<a href="#%ff">missing</a><span id="user-content-other"></span>';
  assert.equal(repairFragments(unresolved), unresolved);
});
test('colliding footnote IDs and repeated reference suffixes have distinct destinations', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { repairFragments } = await import('../lib/fragments.mjs');
  for (const labels of [
    ['%', '%25'],
    ['x', 'x', 'x-2'],
    ['x-2', 'x', 'x'],
    ['x', 'x-2', 'x', 'x-2-2', 'x-2'],
  ]) {
    const notes = [...new Set(labels)];
    const source =
      labels.map((x) => 'A[^' + x + ']').join(' ') +
      '\n\n' +
      notes.map((x) => '[^' + x + ']: note').join('\n');
    const {
      article: { html },
      markdown,
    } = await importMarkdown(source, { filename: 'notes.md' });
    assert.equal(markdown, source);
    assert.equal(repairFragments(html), html);
    const refs = [...html.matchAll(/<sup><a href="#([^"]+)" id="([^"]+)"/g)];
    const defs = [...html.matchAll(/<li id="([^"]+)">([\s\S]*?)<\/li>/g)];
    assert.equal(new Set(refs.map((m) => m[2])).size, labels.length);
    assert.equal(new Set(defs.map((m) => m[1])).size, notes.length);
    for (const [i, label] of labels.entries()) {
      const def = defs[notes.indexOf(label)];
      assert.equal(decodeURIComponent(refs[i][1]), def[1]);
      const back = [...def[2].matchAll(/href="#([^"]+)"/g)];
      const index = labels.slice(0, i).filter((x) => x === label).length;
      assert.equal(decodeURIComponent(back[index][1]), refs[i][2]);
    }
  }
});
test('footnotes take precedence over similarly named HTML anchors and list items', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { repairFragments } = await import('../lib/fragments.mjs');
  for (const prefix of ['', 'user-content-']) {
    const source =
      '<div id="' +
      prefix +
      'fn-a">anchor</div>\n<div id="' +
      prefix +
      'fnref-a">ref</div>\n<ol><li id="fn-extra">other</li></ol>\n\nA[^a] B[^%] C[^%25]\n\n[^a]: one\n[^%]: two\n[^%25]: three';
    const {
      article: { html },
    } = await importMarkdown(source, { filename: 'notes.md' });
    const refs = [...html.matchAll(/<sup><a href="#([^"]+)" id="([^"]+)"/g)];
    const defs = [
      ...html.slice(html.indexOf('<section')).matchAll(/<li id="([^"]+)">[\s\S]*?<a href="#([^"]+)"/g),
    ];
    assert.equal(defs.length, 3);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length);
    for (const [i, ref] of refs.entries()) {
      assert.equal(decodeURIComponent(ref[1]), defs[i][1]);
      assert.equal(decodeURIComponent(defs[i][2]), ref[2]);
    }
    assert.equal(repairFragments(html), html);
  }
});
test('a hand-written footnote section cannot shift the generated note numbers', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { repairFragments } = await import('../lib/fragments.mjs');
  const source =
    '<section data-footnotes><ol><li id="fn-extra">Z</li></ol></section>\n\nA[^%] B[^%25]\n\n[^%]: one\n[^%25]: two';
  const {
    article: { html },
  } = await importMarkdown(source, { filename: 'notes.md' });
  const refs = [...html.matchAll(/<sup><a href="#([^"]+)" id="([^"]+)"/g)];
  const defs = [
    ...html.slice(html.lastIndexOf('<section')).matchAll(/<li id="([^"]+)">[\s\S]*?<a href="#([^"]+)"/g),
  ];
  assert.equal(refs.length, 2);
  assert.equal(defs.length, 2);
  for (const [i, ref] of refs.entries()) {
    assert.equal(decodeURIComponent(ref[1]), defs[i][1]);
    assert.equal(decodeURIComponent(defs[i][2]), ref[2]);
  }
  assert.equal(repairFragments(html), html);
});
test('hand-written references do not share the generated backlink numbering', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { repairFragments } = await import('../lib/fragments.mjs');
  const manual =
    '<sup><a data-footnote-ref id="fnref-x" href="#fn-x">1</a></sup>\n<section data-footnotes class="footnotes"><ol><li id="fn-x">other <a href="#fnref-x" data-footnote-backref aria-label="Back to reference 1">back</a></li></ol></section>';
  for (const parts of [
    [manual, 'A[^x]', 'B[^x]'],
    ['A[^x]', manual, 'B[^x]'],
  ]) {
    const source = [...parts, '[^x]: first'].join('\n\n');
    const {
      article: { html },
    } = await importMarkdown(source, { filename: 'f.md' });
    assert.equal(repairFragments(html), html);
    assert.ok(html.includes('id="user-content-fnref-x" href="#user-content-fn-x"'));
    assert.ok(html.includes('href="#user-content-fnref-x" data-footnote-backref'));
    assert.equal(html.match(/href="#user-content-user-content-fn-x"/g)?.length, 2);
    const links = [...html.slice(html.lastIndexOf('<section')).matchAll(/href="#([^"]+)"/g)];
    assert.deepEqual(
      links.map((m) => m[1]),
      ['user-content-user-content-fnref-x', 'user-content-user-content-fnref-x-2'],
    );
  }
});
test('pasted GFM footnotes keep their own references when automatic notes use the same label', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const { repairFragments } = await import('../lib/fragments.mjs');
  const manual =
    '<sup><a href="#user-content-fn-x" id="user-content-fnref-x" data-footnote-ref="" aria-describedby="footnote-label">1</a></sup>\n<section data-footnotes class="footnotes"><ol><li id="user-content-fn-x">other <a href="#user-content-fnref-x" data-footnote-backref="" aria-label="Back to reference 1">back</a></li></ol></section>';
  for (const parts of [
    [manual, 'A[^x]', 'B[^x]'],
    ['A[^x]', manual, 'B[^x]'],
  ]) {
    const source = [...parts, '[^x]: one'].join('\n\n');
    const {
      article: { html },
    } = await importMarkdown(source, { filename: 'test.md' });
    const refs = [...html.matchAll(/([AB]?)<sup><a href="#([^"]+)" id="([^"]+)"/g)];
    const notes = [...html.matchAll(/<li id="([^"]+)">([\s\S]*?)<\/li>/g)];
    assert.equal(refs.length, 3);
    assert.equal(notes.length, 2);
    for (const [, name, to, from] of refs) {
      const [, id, body] = notes[name ? 1 : 0];
      assert.equal(decodeURIComponent(to), id);
      assert.ok(body.includes('href="#' + from + '"'));
    }
    assert.equal(repairFragments(html), html);
  }
});
test('large GFM tables end before unambiguous block starts without a blank line', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const table = '|a|b|\n|-|-|\n' + '|x|y|\n'.repeat(22500);
  for (const end of ['## End\n\nSummary', '~~~js\ncode\n~~~', '---', '***', '_ _ _', '<div>End</div>']) {
    const render = async (sep) =>
      (await importMarkdown(table + sep + end, { filename: 'table.md' })).article.html;
    assert.ok((await render('')) === (await render('\n')));
  }
});

test('one pipe alone is not a GFM header, while two pipes form an empty cell', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const n of [30, 33000]) {
    const render = (header) =>
      importMarkdown(header + '\n|-|\n|' + 'x'.repeat(n) + '|', { filename: 'table.md' });
    const { article } = await render('| ');
    assert.ok(article.html.startsWith('<p>'));
    assert.ok(article.excerpt.length);
    assert.ok((await render('||')).article.html.includes('<th></th>'));
  }
});

test('one-column tables allow optional outer pipes beyond the parser complexity threshold', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const [header, delimiter, row] of [
    ['Intro|', '|---', '|hello|'],
    ['Intro', '|---', '|hello'],
    ['Intro', '---|', 'hello|'],
    ['Intro', '|---|', 'hello'],
  ]) {
    const source = header + '\n' + delimiter + '\n' + (row + '\n').repeat(25000);
    const { article, markdown } = await importMarkdown(source, { filename: 'test.md' });
    assert.equal(markdown, source);
    assert.ok(article.html.startsWith('<table><thead><tr><th>Intro</th>'));
    assert.equal(article.html.match(/<td>hello<\/td>/g).length, 25000);
  }
});

test('single column tables distinguish thematic breaks from short literal dash runs', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const n of [1, 5000, 22500]) {
    const table = 'Intro\n|---|\n' + '|hello|\n'.repeat(n);
    for (const line of ['--- ---', '-- -', '- - -', '---']) {
      const { article } = await importMarkdown(table + line + '\nend', { filename: 'one.md' });
      assert.ok(/<\/table>\s*<hr>\s*<p>end<\/p>/.test(article.html));
    }
    const { article } = await importMarkdown(table + '--\n|end|', { filename: 'one.md' });
    assert.ok(article.html.includes('<td>--</td>') && article.html.includes('<td>end</td>'));
  }
});

test('an unpiped header before consecutive delimiter rows stays part of the table', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const n of [1, 33000]) {
    for (const source of [
      'Intro\n|-|\n|-|\n|' + 'X'.repeat(n) + '|',
      'Intro\n|--\n|--\n|' + 'X'.repeat(n),
      'Intro\n---|\n--|\n' + 'X'.repeat(n) + '|',
    ]) {
      const { article } = await importMarkdown(source, { filename: 'table.md' });
      assert.ok(article.html.includes('<th>Intro</th>'));
      assert.ok(/<td>-{1,2}<\/td>/.test(article.html));
      assert.equal(article.html.match(/<tr>/g).length, 3);
      assert.equal(article.excerpt, '');
    }
  }
});

test('inline HTML immediately after a large table is still a continuation row', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const table = '|a|b|\n|-|-|\n|' + 'x'.repeat(33000) + '|y|\n';
  const { article } = await importMarkdown(table + '<i>last</i> | cell', { filename: 'table.md' });
  assert.match(article.html, /<td><i>last<\/i><\/td>\s*<td>cell<\/td>/);
});

test('large top-level tables can follow a paragraph, Setext heading or rule without a blank line', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const table = '|a|b|\n|-|-|\n' + '|x|y|\n'.repeat(22500);
  for (const start of ['Introduction', 'Intro\n---', '***']) {
    const render = async (sep) =>
      (await importMarkdown(start + sep + table, { filename: 'table.md' })).article.html;
    assert.ok((await render('\n')) === (await render('\n\n')));
  }
});

test('relative images fail explicitly, including HTML and reference destinations', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const source of [
    '![a](./photo.jpg)',
    '![a][x]\n\n[x]: folder/pic.png',
    '<img src="file:///D:/pic.png">',
    '<img srcset="small.jpg 1x">',
  ]) {
    await assert.rejects(importMarkdown('body\n\n' + source, { filename: 'test.md' }), /图片无法从本地/);
  }
});
test('image-only documents accept padded site URLs and picture sources with an image fallback', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const render = (source) => importMarkdown(source, { filename: 'photo.md' });
  const padded = '<img src="&#32; /photo.png &#9;">';
  const result = await render(padded);
  assert.match(result.article.html, /src="\/photo.png"/);
  assert.equal(result.markdown, padded);
  const source = '<source srcset="/photo.png 1x">';
  const picture = await render('<picture>' + source + '<img alt="photo"></picture>');
  assert.ok(picture.article.html.includes(source));
  await assert.rejects(render('<picture>' + source + '</picture>'), /正文为空/);
  await assert.rejects(render('<img src=" photo.png ">'), /图片无法从本地/);
});

test('image import and restore preserve non-ASCII spaces in URL paths', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const restoring of [true, false])
    for (const scheme of ['https:', '']) {
      const source = '<img src="&#32;' + scheme + '//old.test/a.png&nbsp;&#9;">';
      const seen = [];
      const { article, markdown } = await importMarkdown(source, {
        filename: 'photo.md',
        restoring,
        isStoredMedia(u) {
          seen.push(u.href);
          return true;
        },
      });
      assert.deepEqual(seen, ['https://old.test/a.png%C2%A0']);
      assert.ok(article.html.includes('/a.png\u00a0"'));
      assert.equal(markdown, source);
    }
});
test('legacy restore keeps usable images and ignores only malformed srcset candidates', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const image of [
    '<img src="/ok.jpg" srcset="/small.jpg 1x, /bad.jpg 2q, /large.jpg 2x">',
    '<picture><source srcset="/bad.jpg 2h, /small.jpg 1x, /large.jpg 2x"><img></picture>',
    '<img src="/ok.jpg" srcset="/bad.jpg calc(1,2), /small.jpg 1x, /large.jpg 2x">',
    '<img src="/ok.jpg" srcset="/small.jpg 1x, /bad.jpg min(400px, 100vw), /large.jpg 2x">',
  ]) {
    const options = { filename: 'legacy.md', isStoredMedia: () => true };
    await assert.rejects(importMarkdown(image, options), /srcset/);
    const { article, markdown } = await importMarkdown(image, { ...options, restoring: true });
    assert.equal(markdown, image);
    assert.match(article.html, /srcset="\/small.jpg 1x, \/large.jpg 2x"/);
    assert.ok(!article.html.includes('/bad.jpg'));
    if (image.startsWith('<img')) assert.ok(article.html.includes('src="/ok.jpg"'));
  }
});

test('image import preserves srcset descriptors and commas inside URLs', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const source =
    '<picture><source srcset="/a.jpg 320w 180h, /b.jpg 800w 400h">' +
    '<img srcset="/small,preview.jpg 0x, /large.jpg 2x"></picture>';
  const { article, markdown } = await importMarkdown(source, { filename: 'photos.md' });
  assert.equal(markdown, source);
  assert.ok(article.html.includes('/a.jpg 320w 180h, /b.jpg 800w 400h'));
  assert.ok(article.html.includes('/small,preview.jpg 0x, /large.jpg 2x'));
});

test('malformed image descriptors fail without logging source URLs', async (t) => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const log = t.mock.method(console, 'log', () => {});
  for (const descriptor of ['2z', '0w', '1x 2x', '2x 300w', '1x 100h', '2w 4w', '100h']) {
    const source = 'Body\n\n<img srcset="/image?private=1 ' + descriptor + ', /ok.png 2x">';
    await assert.rejects(importMarkdown(source, { filename: 'photo.md' }), /srcset/);
  }
  assert.equal(log.mock.callCount(), 0);
  await assert.rejects(importMarkdown('<img srcset="/only.png 100h">', { filename: 'photo.md' }), /srcset/);
});

test('media deadline bounds a stalled resolver', async () => {
  const { downloadImage } = await import('../lib/media.mjs');
  const controller = new AbortController();
  const operation = downloadImage('https://example.org/a.png', {
    signal: controller.signal,
    resolveMedia: () => new Promise(() => {}),
    remainingBytes: 100,
  });
  controller.abort();
  await assert.rejects(operation, { name: 'AbortError' });
});

test('literal paragraphs match standard whitespace handling while preserving the original draft', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const n of [131072, 131073]) {
    const start = 'one    two   ';
    const source = start + 'a'.repeat(n - start.length - 3) + '   ';
    const { article, markdown } = await importMarkdown(source, { filename: 'text.md' });
    assert.equal(markdown, source);
    assert.equal(article.excerpt, 'one two ' + 'a'.repeat(132));
    assert.ok(article.html === '<p>' + source.trimEnd() + '</p>');
  }
});

test('Unicode separators inside fenced code never start or end a Markdown line', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  for (const n of [32, 33000]) {
    for (const sep of ['\u2028', '\u2029']) {
      for (const middle of [sep + '~~~\n', '\n~~~' + sep + '\n']) {
        const body = 'x'.repeat(n) + middle + '# Example\n';
        const { article } = await importMarkdown('~~~js\n' + body + '~~~', { filename: 'source.md' });
        assert.equal(article.title, 'source');
        assert.ok(article.html === '<pre><code class="language-js">' + body + '</code></pre>');
      }
    }
  }
});

test('multiple compact code blocks expand in order with Unicode and entity boundaries', async () => {
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  const code = 'x'.repeat(32767) + '😀<&>';
  const source = ['one', 'two', 'three'].map((label) => '~~~js\n' + code + label + '\n~~~').join('\n\n');
  const { article, markdown } = await importMarkdown(source, { filename: 'code.md' });
  assert.equal(markdown, source);
  assert.deepEqual(
    Array.from(article.html.matchAll(/😀&lt;&amp;&gt;(\w+)/g), (m) => m[1]),
    ['one', 'two', 'three'],
  );
});

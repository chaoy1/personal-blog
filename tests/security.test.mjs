import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession, verifySession, verifyPassword, isSameOrigin } from '../lib/auth.mjs';
import { validateUpload, validatePublish, safeFilename, validInventory } from '../lib/validation.mjs';
test('inventory totals, row visibility and page must agree with the requested filter', () => {
  const updatedAt = '2026-12-01T12:00:00Z';
  const post = { id: 'post', title: 'First', date: '2026-12-01', updatedAt, archivedAt: null };
  const snapshot = {
    posts: [post],
    matches: 1,
    page: 1,
    published: 1,
    archived: 1,
    profile: { title: 'About', excerpt: '' },
  };
  const valid = (query, changes = {}) =>
    validInventory({ ...snapshot, ...changes }, new URLSearchParams(query));
  assert.equal(valid('', { published: 11, archived: 0, posts: [], matches: 0 }), false);
  assert.equal(valid('status=published'), true);
  assert.equal(valid('status=published', { capacityWarning: '接近容量上限' }), true);
  assert.equal(valid('status=published', { capacityWarning: { message: 'unexpected' } }), false);
  assert.equal(valid('status=archived'), false);
  assert.equal(valid('status=archived', { posts: [{ ...post, archivedAt: updatedAt }] }), true);
  assert.equal(valid('q=First', { published: 0 }), false);
  assert.equal(valid('q=Other'), false);
  assert.equal(valid('q=FIRST'), true);
  assert.equal(valid('q=POST&status=published'), true);
  for (const [title, q] of [
    ['ΟΣ', 'ς'],
    ['Ος', 'σ'],
  ])
    assert.equal(valid('q=' + q, { posts: [{ ...post, title }] }), false);
  for (const [title, q] of [
    ['ΟΣ', 'Σ'],
    ['İzmir', 'iz'],
  ])
    assert.equal(valid('q=' + q, { posts: [{ ...post, title }] }), true);
  assert.equal(valid('q=none', { matches: 0, posts: [] }), true);
  assert.equal(valid('status=published&q=none', { matches: 0, posts: [] }), true);
  assert.equal(valid('status=published', { published: 11, matches: 11, page: 2 }), false);
  assert.equal(valid('status=published&page=3', { published: 11, matches: 11, page: 2 }), true);
});
test('session signatures reject tampering, expired sessions and password rotation', () => {
  const token = createSession('a-long-admin-password', 1000);
  assert.equal(verifySession(token, 'a-long-admin-password', 1001), true);
  assert.equal(verifySession(token + 'x', 'a-long-admin-password', 1001), false);
  assert.equal(verifySession(token, 'different-password', 1001), false);
  assert.equal(verifySession(token, 'a-long-admin-password', 1000 + 8 * 3600), false);
  assert.equal(verifySession('', '', 1001), false);
});
test('version examples survive CR-only lines and mixed export line endings', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const example = '<!-- zhishi-version: about 2020-01-01T00:00:00Z -->';
  const version = '2026-12-01T12:00:00Z';
  const trailer =
    '<!-- zhishi-version: articles/test ' + version + ' export-v3:' + crypto.randomUUID() + ' -->';
  for (const source of [
    ['~~~', example, '~~~'].join('\r'),
    ['---', 'description: ' + example, '---', 'Body'].join('\r'),
  ]) {
    assert.deepEqual(readDraftSource(source), { source });
    for (const eol of ['\r', '\n', '\r\n'])
      assert.deepEqual(readDraftSource(source + eol + eol + trailer + eol), {
        source,
        target: 'articles/test',
        version,
      });
  }
});

test('password checks fail closed and compare exact values', () => {
  assert.equal(verifyPassword('secret', 'secret'), true);
  assert.equal(verifyPassword('secret', 'wrong'), false);
  assert.equal(verifyPassword('', ''), false);
});
test('writes require the same browser origin', () => {
  assert.equal(
    isSameOrigin(new Request('https://blog.example/api', { headers: { origin: 'https://blog.example' } })),
    true,
  );
  assert.equal(
    isSameOrigin(new Request('https://blog.example/api', { headers: { origin: 'https://evil.example' } })),
    false,
  );
  assert.equal(isSameOrigin(new Request('https://blog.example/api')), false);
});
test('uploads enforce markdown extension, valid size, target and UUIDs', () => {
  assert.equal(validateUpload({ filename: '笔记.md', size: 10, target: 'articles' }).target, 'articles');
  for (const input of [
    { filename: 'a.html', size: 10, target: 'articles' },
    { filename: 'a.md', size: 0, target: 'articles' },
    { filename: 'a.md', size: 50 * 1024 * 1024 + 1, target: 'articles' },
    { filename: 'a.md', size: 10, target: 'other' },
  ])
    assert.throws(() => validateUpload(input));
  assert.throws(() => validatePublish({ path: '../../secret', filename: 'a.md', target: 'articles' }));
  assert.doesNotMatch(safeFilename('a\r\nInjected: x.md'), /[\r\n]/);
});

test('same-origin requests accept Next.js internal host normalization', () => {
  assert.equal(
    isSameOrigin(
      new Request('http://localhost:3000/api', {
        headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
      }),
    ),
    true,
  );
  assert.equal(
    isSameOrigin(
      new Request('http://localhost:3000/api', {
        headers: { host: 'blog.example', origin: 'https://evil.example' },
      }),
    ),
    false,
  );
});

test('version equivalence never discards microseconds', async () => {
  const { sameVersion, compareVersions } = await import('../lib/validation.mjs');
  assert.ok(compareVersions('2026-12-01T00:00:00.100001Z', '2026-12-01T00:00:00.100002Z') < 0);
  assert.ok(sameVersion('2026-12-01T00:00:00.100Z', '2026-12-01T00:00:00.1+00:00'));
  assert.ok(!sameVersion('2026-12-01T00:00:00.100001Z', '2026-12-01T00:00:00.100002Z'));
  assert.ok(!sameVersion(null, '2026-12-01T00:00:00Z'));
});

test('moved and repeated version comments cannot be treated as unversioned files', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const tag = '<!-- zhishi-version: articles/my-id 2026-12-11T00:00:00Z -->';
  const text = 'Body\n\n' + tag + '\n\n' + 'x'.repeat(1500);
  const draft = readDraftSource(text);
  assert.equal(draft.target, 'articles/my-id');
  assert.ok(!draft.source.includes(tag) && draft.source.endsWith('x'.repeat(1500)));
  assert.throws(() => readDraftSource(text + tag), /重复/);
  assert.throws(() => readDraftSource('<!-- zhishi-version: broken -->'), /不完整/);
});

test('explicit export metadata survives incomplete Markdown and prevents wrong-target uploads', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const trailer = '\n\n<!-- zhishi-version: articles/first 2026-12-14T00:00:00Z export-v2 -->\n';
  for (const body of [
    '~~~js\nbody',
    '    ~~~\n    text',
    '<pre>sample',
    'Body\r',
    '~~~markdown\n' + trailer + '\n~~~',
    '\x60\x60\x60\n<!-- zhishi-version: about 2025-12-14T00:00:00Z -->\n\x60\x60\x60',
  ]) {
    assert.equal(readDraftSource(body + trailer).source, body);
    assert.equal(readDraftSource(body + trailer + 'edited').target, 'articles/first');
    assert.throws(() => readDraftSource(body + trailer + trailer), /重复/);
  }
  assert.equal(readDraftSource('~~~js\nbody' + trailer.replace(' export-v2', '')).target, 'articles/first');
  assert.throws(() => validateUpload({ filename: '.md', size: 4, target: 'articles' }), /文件名/);
});

test('closing a fence, pre or YAML after an export cannot hide the source target', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const tag =
    '\n\n<!-- zhishi-version: articles/existing 2026-12-14T00:00:00Z export-v3:12345678-1234-1234-1234-123456789abc -->\n';
  for (const [before, after] of [
    ['~~~js\ncode', '~~~'],
    ['<pre>text', '</pre>'],
    ['---\ntext', '---'],
    ['\x60\x60\x60\ncode', '\x60\x60\x60'],
  ]) {
    const draft = readDraftSource(before + tag + after);
    assert.equal(draft.target, 'articles/existing');
    assert.equal(draft.source, before + '\n' + after);
    assert.throws(() => readDraftSource(before + tag + after + tag), /重复/);
    assert.throws(
      () => readDraftSource(before + tag.replace(/export-v3:[\da-f-]+/, 'export-v2') + after),
      /旧版/,
    );
  }
});

test('wrapped v2 trailers cannot lose provenance in a closed or unfinished block', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  for (const nl of ['\n', '\r\n', '\r']) {
    const tag = '<!-- zhishi-version: articles/one 2026-12-14T00:00:00Z' + nl + 'export-v2 -->';
    const source = ['~~~', 'code', '', tag].join(nl);
    assert.throws(() => readDraftSource(source + nl + '~~~'), /旧版/);
    assert.equal(readDraftSource(source).target, 'articles/one');
    assert.throws(() => readDraftSource('> ' + source.replaceAll(nl, nl + '> ') + nl + '> ~~~'), /旧版/);
    assert.throws(() => readDraftSource(source + nl + tag), /重复/);
  }
});

test('appending Markdown preserves block separation and untouched exports round trip', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  for (const nl of ['\n', '\r\n']) {
    const tag =
      nl +
      nl +
      '<!-- zhishi-version: about 2026-12-14T00:00:00Z export-v3:12345678-1234-1234-1234-123456789abc -->' +
      nl;
    for (const suffix of ['---', 'next', '- list', '| a |', '~~~js']) {
      assert.equal(readDraftSource('body' + tag + suffix).source, 'body' + nl + nl + suffix);
    }
    assert.equal(readDraftSource('body' + tag).source, 'body');
  }
});
test('literal HTML tags in attributes and link titles cannot open or close code examples', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const old = '<!-- zhishi-version: about 2026-12-14T00:00:00Z -->';
  const trailer = '\n\n' + old.replace(' -->', ' export-v3:' + crypto.randomUUID() + ' -->') + '\n';
  for (const intro of [
    '<img alt="<code>" src="/ok.jpg">',
    '[link](https://example.com "Use <code>")',
    '[link]: https://example.com "Use <pre>"',
    '<div><code>example</code\n></div>',
    '<div><code>example</code\r\n  ></div>',
    '<pre>foo \\</pre>',
    '<pre>foo \\</pre\r>',
  ]) {
    for (const padding of ['', 'x'.repeat(131072) + '\n\n']) {
      const body = padding + intro + '\n\nBody';
      assert.ok(readDraftSource(body + trailer + '---').source === body + '\n\n---');
    }
  }
  const sample = '<code title="</code>">' + old + '</code>';
  assert.deepEqual(readDraftSource(sample), { source: sample });
  for (const tag of ['code', 'pre']) {
    const body = '<' + tag + '><' + tag + '>nested</' + tag + '>' + old + '</' + tag + '>';
    assert.deepEqual(readDraftSource(body), { source: body });
    assert.equal(readDraftSource(body + trailer).source, body);
    assert.equal(readDraftSource(body + '\n\n' + old).target, 'about');
  }
  for (const link of [
    '[link](/ok "' + old + '")',
    '[link]: /ok "' + old + '"',
    '[link]: /ok\n  "' + old + '"',
    '![image](/ok.jpg "' + old + '")',
    'Intro\n    [link](/ok\n "' + old + '")',
    'Intro\r\n\t![image](/ok.jpg\r\n "' + old + '")',
    'Intro\r    \x60example\r rest ' + old + '\x60',
    '- outer\n\n    code \x60' + old + '\x60',
    '10. outer\n\n    [link](/ok\n    "' + old + '")',
    '- outer\n  - inner\n\n    code \x60' + old + '\x60',
    'paragraph\n2. abc\n\n    ' + old + '\n\nbody',
    'paragraph\n2. abc\n\n   ~~~\n' + old + '\n   ~~~',
  ]) {
    for (const padding of ['', 'x'.repeat(131072) + '\n\n']) {
      const body = padding + link;
      assert.ok(readDraftSource(body).source === body);
      assert.ok(readDraftSource(body + trailer).source === body);
    }
  }
});
test('download metadata and CRLF do not exhaust the original Markdown parsing budget', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const old = '<!-- zhishi-version: about 2026-12-14T00:00:00Z -->';
  const example = 'a | b\n--- | ---\n\x60 | \x60' + old + '\x60';
  const tabs = 'a'.repeat(51000) + 'a\t'.repeat(41009) + '\n\n' + example;
  const tag = '\n\n' + old.replace(' -->', ' export-v3:' + crypto.randomUUID() + ' -->') + '\n';
  assert.ok(readDraftSource(tabs).source === tabs);
  assert.ok(readDraftSource(tabs + tag).source === tabs);
  for (const nl of ['\n', '\r\n', '\r']) {
    const trailer = nl + nl + old.replace(' -->', ' export-v3:' + crypto.randomUUID() + ' -->') + nl;
    for (const [letters, lines] of [
      [90950, 40000],
      [120000, 39990],
    ]) {
      const body = 'a'.repeat(letters) + nl.repeat(lines) + example.replaceAll('\n', nl);
      assert.ok(readDraftSource(body).source === body);
      const uploaded = readDraftSource(body + trailer);
      assert.equal(uploaded.target, 'about');
      assert.ok(uploaded.source === body);
    }
  }
});
test('BOM keeps first-line examples separate from genuine download metadata', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const example = '<!-- zhishi-version: about 2026-12-14T00:00:00Z -->';
  const stamp = example
    .replace('about', 'articles/real')
    .replace(' -->', ' export-v3:' + crypto.randomUUID() + ' -->');
  for (const nl of ['\n', '\r', '\r\n']) {
    for (const text of [
      '    ' + example,
      '---\ndescription: "' + example + '"\n---\n\nHello',
      '~~~\n' + example + '\n~~~',
    ]) {
      const source = '\uFEFF' + text.replaceAll('\n', nl);
      assert.deepEqual(readDraftSource(source), { source });
      const result = readDraftSource(source + nl + nl + stamp + nl);
      assert.equal(result.target, 'articles/real');
      assert.equal(result.source, source);
    }
  }
});
test('inline examples retain their source offsets after multiple large blocks', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const old = '<!-- zhishi-version: about 2026-12-14T00:00:00Z -->';
  const example = '- outer\n\n    code \x60' + old + '\x60';
  const table = '|x|y|\n|-|-|\n' + '|a|b|\n'.repeat(22500);
  const code = '~~~\n' + '*'.repeat(45000) + '\n~~~';
  for (const nl of ['\n', '\r\n', '\r']) {
    const body = ['\uFEFFIntro', table, example, code, example, table, example]
      .join('\n\n')
      .replaceAll('\n', nl);
    const trailer = nl + nl + old.replace(' -->', ' export-v3:' + crypto.randomUUID() + ' -->') + nl;
    assert.ok(readDraftSource(body).source === body);
    assert.ok(readDraftSource(body + trailer).source === body);
  }
});
test('inline backslashes and closed containers cannot change version provenance', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const old = '<!-- zhishi-version: about 2026-12-14T00:00:00Z -->';
  const trailer = '\n\n' + old.replace(' -->', ' export-v3:' + crypto.randomUUID() + ' -->') + '\n';
  const example = 'a | b\n--- | ---\n\x60 | \x60' + old + '\x60';
  const table = '|x|y|\n|-|-|\n' + '|a|b|\n'.repeat(22500);
  for (const line of [
    '---',
    '***',
    '___',
    '-- -',
    ' * * * ',
    '<!-- between tables -->',
    '<![CDATA[between]]>',
    '<?between?>',
    '<!doctype html>',
    '<pre>between</pre>',
    '<PRE class="sample">\nbetween\n</PRE>',
    '<textarea>between</textarea>',
    '<script>between</script>',
    '<style>between</style>',
    '> <!-- divider -->',
    '> ## Section',
    '> ---',
    '    code',
  ]) {
    for (const source of [example + '\n' + line + '\n' + table, table + line + '\n' + example]) {
      assert.ok(readDraftSource(source).source === source);
      assert.ok(readDraftSource(source + trailer).source === source);
    }
  }
  for (const newline of ['\n', '\r\n', '\r']) {
    for (const tag of ['pre', 'code']) {
      const source = ['<' + tag, ' class="sample">', old, '</' + tag + '>'].join(newline);
      assert.deepEqual(readDraftSource(source), { source });
      assert.equal(readDraftSource(source + trailer).source, source);
    }
  }
  for (const largeBlock of [
    '~~~\n' + '*'.repeat(132000) + '\n~~~',
    '|x|y|\n|-|-|\n' + '|a|b|\n'.repeat(22500),
  ]) {
    for (const source of [
      example + '\n## Start\n' + largeBlock,
      largeBlock + '\n## End\n' + example,
      example + '\n~~~\n' + '*'.repeat(132000) + '\n~~~',
    ]) {
      assert.ok(readDraftSource(source).source === source);
      assert.ok(readDraftSource(source + trailer).source === source);
    }
  }
  for (const padding of ['x'.repeat(131072), 'word '.repeat(27000)]) {
    for (const row of [
      padding + '\x60 | \x60' + old + '\x60',
      '\x60 | \x60' + old + '\x60\nx | ' + padding,
    ]) {
      const source = 'a | b\n--- | ---\n' + row;
      assert.ok(readDraftSource(source).source === source);
      assert.ok(readDraftSource(source + trailer).source === source);
    }
  }
  for (const sample of [
    'a | b\n--- | ---\n\x60 | \x60' + old + '\x60',
    '## title \x60\n\x60' + old + '\x60',
    '- # head \x60\n  2. \x60' + old + '\x60',
  ]) {
    const padding = 'x'.repeat(131072) + '\n\n';
    for (const source of [sample, padding + sample, sample + '\n\n' + padding]) {
      assert.deepEqual(readDraftSource(source), { source });
      assert.equal(readDraftSource(source + trailer).source, source);
    }
  }
  for (const ticks of ['\x60', '\x60\x60']) {
    const source = 'text ' + ticks + 'a\\' + ticks + ' and ' + ticks + old + ticks;
    assert.deepEqual(readDraftSource(source), { source });
    assert.equal(readDraftSource(source + trailer).source, source);
  }
  for (const prefix of ['> <pre>', '- <pre>', '> - <pre>', '- > <pre>']) {
    const body = prefix + '\n\nBody';
    assert.equal(readDraftSource(body + trailer + '---').source, body + '\n\n---');
  }
  for (const prefix of ['> ', '- ']) {
    const source = prefix + 'code \x60a\\\nrest ' + old + '\x60';
    assert.deepEqual(readDraftSource(source), { source });
    assert.equal(readDraftSource(source + trailer).source, source);
  }
  for (const prefix of ['- ', '1. ', '> - ', '> ', '## ']) {
    const source = '- \x60x\n' + prefix + '\x60' + old + '\x60';
    assert.deepEqual(readDraftSource(source), { source });
    assert.equal(readDraftSource(source + trailer).source, source);
  }
  for (const source of [
    '- text \x60x\n---\n\x60' + old + '\x60',
    '- text \x60x\n  ---\n  \x60' + old + '\x60',
    '- text \x60x\n  2. abc ' + old + '\x60',
    'text \x60x\n***\n\x60' + old + '\x60',
  ]) {
    assert.deepEqual(readDraftSource(source), { source });
    assert.equal(readDraftSource(source + trailer).source, source);
  }
});
test('draft trailers respect indented code, fenced code and block quote boundaries', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const tag = '<!-- zhishi-version: about 2026-12-14T00:00:00Z export-v3:' + crypto.randomUUID() + ' -->';
  const old = '<!-- zhishi-version: about 2026-12-14T00:00:00Z -->';
  for (const body of [
    'text\n2. ~~~\n    ' + old,
    'text\n2) ~~~\n    ' + old,
    'Body\n    ' + old + '\n\nx' + '\t'.repeat(40001) + 'x'.repeat(92000),
  ]) {
    assert.equal(readDraftSource(body).target, 'about');
    assert.throws(() => readDraftSource(body + '\n\n' + tag), /重复/);
  }
  for (const nl of ['\n', '\r\n', '\r']) {
    for (const indent of ['    ', '\t']) {
      const continued = 'body' + nl + indent + old;
      assert.equal(readDraftSource(continued).target, 'about');
      assert.throws(() => readDraftSource(continued + nl + nl + tag), /重复/);
      const literal = 'body' + nl + nl + indent + old;
      assert.deepEqual(readDraftSource(literal), { source: literal });
    }
    for (const marker of ['-', '1.']) {
      const start = ' '.repeat(marker.length + 1) + '~~~';
      const example = [marker, '', start, old, '~~~', '', 'Body'].join(nl);
      assert.deepEqual(readDraftSource(example), { source: example });
      assert.equal(readDraftSource(example + nl + nl + tag + nl).source, example);
      assert.equal(readDraftSource([marker, start, old].join(nl)).target, 'about');
    }
    for (const lines of [
      ['- - -', '', '    ' + old],
      ['* * *', '', '    ' + old],
      ['- > ~~~', '  > ' + old, '  > ~~~'],
    ]) {
      const source = lines.join(nl);
      assert.deepEqual(readDraftSource(source), { source });
    }
    for (const example of ['    ~~~', '> ~~~', '> > ~~~', '    - ~~~']) {
      const body = example + nl + nl + 'Body';
      const text = body + nl + nl + tag + nl + '---';
      assert.equal(readDraftSource(text).source, body + nl + nl + '---');
      assert.equal(readDraftSource(text.replace(tag, old)).target, 'about');
    }
    for (const prefix of [
      ['- item', '', '    ~~~'],
      ['- item', '', '  ~~~'],
      ['- item', '  - nested', '', '    ~~~'],
    ]) {
      const indent = prefix.length === 4 ? '    ' : '  ';
      const example = [...prefix, indent + old, '    ~~~', '', 'Body'].join(nl);
      assert.deepEqual(readDraftSource(example), { source: example });
      assert.equal(readDraftSource(example + nl + nl + tag + nl + '---').source, example + nl + nl + '---');
      assert.equal(readDraftSource(example + nl + nl + old + nl + '---').target, 'about');
    }
    for (const close of ['  ~~~', '\t~~~']) {
      const example = ['- ~~~', '\tcode', '  ' + old, close, '', 'Body'].join(nl);
      assert.deepEqual(readDraftSource(example), { source: example });
      assert.equal(readDraftSource(example + nl + nl + tag + nl + '---').source, example + nl + nl + '---');
    }
    // An indented fence cannot close a top-level code block.
    const body = ['~~~', '    ~~~', old, '~~~'].join(nl);
    assert.deepEqual(readDraftSource(body + nl + nl + tag + nl), {
      source: body,
      target: 'about',
      version: '2026-12-14T00:00:00Z',
    });
  }
});
test('damaged export envelopes fail closed even inside examples', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const tag =
    '<!-- zhishi-version: articles/one 2026-12-14T00:00:00Z export-v3:12345678-1234-1234-1234-123456789abc -->';
  for (let end = tag.indexOf('export') + 1; end < tag.indexOf('-->') - 1; end++) {
    const cut = tag.slice(0, end);
    assert.throws(() => readDraftSource('~~~\n' + cut + '\n~~~'), /不完整/, cut);
    assert.throws(() => readDraftSource('<pre>' + cut + ' --></pre>'), /不完整/, cut);
  }
  for (const bracket of ['<', '>']) {
    for (let i = 2; i < tag.length - 1; i++) {
      const bad = tag.slice(0, i) + bracket + tag.slice(i);
      assert.throws(() => readDraftSource('~~~\n' + bad + '\n~~~'), /不完整/, bad);
    }
  }
  for (const bad of [
    tag.replace('<!--', '<!-'),
    tag.replace('<!--', '!--'),
    tag.replace('<!--', ''),
    tag.replace('<!-- zhishi-version: ', ''),
    tag.replace('<!-- zhishi-version: articles/one', 'about'),
    tag.replace(/export-v3:.*/, 'export-v -->'),
    tag.replace(/export-v3:.*/, 'export-v'),
    tag.replace(/export-v3:.*/, 'export- -->'),
    '> ' + tag.replace('<!--', '<!-').replace(' export-', '\n> export-'),
    tag.replace('articles/', '<articles/'),
    tag.replace('abc ', 'ab '),
    tag.replace(' -->', ''),
    tag.replace('v3:', 'v3: '),
    tag.replace('1234-', '12345'),
    tag.replace('v3:', 'v2:'),
    tag.replace('v3:', 'v'),
    tag.replace('-v3:', ''),
    tag.replace('v3:', 'v:'),
    tag.replace('zhishi-version:', 'zhishi-version'),
    tag.replace('zhishi-version:', 'zhishi-versio:'),
    tag.replace('2026-12-14T00:00:00Z', '2026'),
    tag.replace('2026-12-14', '2026-02-31'),
  ]) {
    assert.throws(() => readDraftSource('body\n\n' + bad), /不完整/);
    assert.throws(() => readDraftSource('~~~\ncode\n\n' + bad + '\n~~~'), /不完整/);
  }
});

test('an article slug containing export does not turn an example into a real trailer', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  for (const slug of ['export', 'export-test', 'export-v', 'export-v2', 'export-v3']) {
    const code = '~~~\n<!-- zhishi-version: articles/' + slug + ' 2026-12-14T00:00:00Z -->\n~~~';
    assert.deepEqual(readDraftSource(code), { source: code });
  }
});

test('upload versions require a complete, real timestamp including the timezone', () => {
  const file = { filename: 'test.md', target: 'about', size: 1, expectedVersion: null };
  for (const value of ['0', '2026', '2026-01-01T00:00:00', '2026-02-29T10:00:00+08:00']) {
    assert.throws(() => validateUpload({ ...file, expectedVersion: value }), /版本/);
    assert.throws(() => validateUpload({ ...file, sourceVersion: value }), /版本/);
  }
  const sourceVersion = '2024-02-29T10:00:00.000001+08:00';
  assert.equal(validateUpload({ ...file, sourceVersion }).sourceVersion, sourceVersion);
});

test('wrapped export identity remains mandatory inside closed code fences', async () => {
  const { readDraftSource } = await import('../lib/validation.mjs');
  const tag =
    '<!-- zhishi-version: articles/one 2026-12-14T00:00:00Z export-v3:12345678-1234-1234-1234-123456789abc -->';
  const wrap = (t) => '~~~js\ncode\n\n' + t + '\n~~~';
  for (const eol of ['\n', '\r\n', '\r']) {
    for (const wrapped of [
      tag,
      tag.replace('<!-- ', '<!--' + eol),
      tag.replace('version:', 'version' + eol + ':'),
    ]) {
      for (const prefix of ['', '<!-- <code> -->' + eol, '<!--' + eol + '<pre>' + eol + '-->' + eol]) {
        const body = prefix + 'Body' + eol + eol;
        assert.equal(readDraftSource(body + wrapped + eol + '---').source, body + '---');
      }
    }
    assert.equal(readDraftSource(wrap(tag.replace(' export-', eol + 'export-'))).target, 'articles/one');
    for (const quote of ['> ', '> > ']) {
      const quoted = wrap(tag.replace(' export-', '\nexport-'))
        .split('\n')
        .map((line) => quote + line)
        .join(eol);
      assert.throws(() => readDraftSource(quoted), /不完整/);
    }
    for (const token of ['<', '<!', '<!-', 'zhishi-', 'articles/', 'export-', '12345678-']) {
      assert.throws(() => readDraftSource(wrap(tag.replace(token, token + eol))), /不完整/);
    }
  }
});

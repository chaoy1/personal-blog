import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession, verifySession, verifyPassword, isSameOrigin } from '../lib/auth.mjs';
import { validateUpload, validatePublish, safeFilename } from '../lib/validation.mjs';
test('session signatures reject tampering, expired sessions and password rotation', () => {
  const token = createSession('a-long-admin-password', 1000);
  assert.equal(verifySession(token, 'a-long-admin-password', 1001), true);
  assert.equal(verifySession(token + 'x', 'a-long-admin-password', 1001), false);
  assert.equal(verifySession(token, 'different-password', 1001), false);
  assert.equal(verifySession(token, 'a-long-admin-password', 1000 + 8 * 3600), false);
  assert.equal(verifySession('', '', 1001), false);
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
  const { sameVersion } = await import('../lib/validation.mjs');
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

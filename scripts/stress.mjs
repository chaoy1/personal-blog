import sharp from 'sharp';
const validPng = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } })
  .png()
  .toBuffer();
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { publishMarkdown } from '../lib/publish-markdown.mjs';
import { maxMarkdownBytes, readDraftSource } from '../lib/validation.mjs';
import assert from 'node:assert/strict';
const cases = {
  text: ['', 'a', ''],
  bom: ['\uFEFF', 'x', ''],
  code: ['\x60\x60\x60js\n', 'let i=1;\n', '\n\x60\x60\x60'],
  table: ['|a|b|\n|-|-|\n', '|x|y|\n', ''],
  images: ['', '![a](/assets/riverside.jpg)\n', ''],
};
const name = process.argv[2];
if (!name) {
  for (const key of [...Object.keys(cases), 'media-limit']) {
    const result = spawnSync(process.execPath, ['--max-old-space-size=768', 'scripts/stress.mjs', key], {
      stdio: 'inherit',
      timeout: 110000,
    });
    assert.equal(result.status, 0, key);
  }
} else if (name === 'media-limit') {
  const server = createServer((q, r) => r.writeHead(200, { 'content-type': 'image/png' }).end(validPng));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const prefix = '![x](http://public.example:' + port + '/image)\n\n~~~js\n',
    suffix = '\n~~~';
  const source = prefix + 'a'.repeat(maxMarkdownBytes - prefix.length - suffix.length) + suffix;
  const events = [];
  try {
    await assert.rejects(
      publishMarkdown(
        { filename: 'example.md', size: source.length, target: 'articles' },
        {
          id: 'sample',
          readDraft: async () => new Blob([source]),
          resolveMedia: async () => ({ address: '127.0.0.1', family: 4 }),
          mediaPorts: [port],
          uploadMedia: async (path) =>
            'https://media.example/storage/v1/object/public/zhishi-blog-media/' + path,
          removeMedia: async (keys) => events.push(['rollback', keys.length]),
          removeDraft: async () => events.push('draft'),
          save: async () => events.push('save'),
        },
      ),
      /超过 50 MiB/,
    );
    assert.deepEqual(events, [['rollback', 1]]);
    console.log('media-limit oversized rewrite rolled back, draft retained');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
} else {
  const [prefix, chunk, suffix] = cases[name];
  const bytes = maxMarkdownBytes - Buffer.byteLength(prefix) - Buffer.byteLength(suffix);
  const source =
    prefix + chunk.repeat(Math.floor(bytes / chunk.length)) + ' '.repeat(bytes % chunk.length) + suffix;
  const start = performance.now();
  const task = publishMarkdown(
    { filename: 'test.md', size: maxMarkdownBytes, path: 'local' },
    {
      id: 'stress',
      readDraft: async () => new Blob([source]),
      removeDraft: async () => {},
      save: async (article, markdown) => {
        assert.equal(markdown, source);
        const downloaded = markdown + '\n\n<!-- zhishi-version: articles/stress 2026-12-14T00:00:00Z -->\n';
        const parsed = readDraftSource(downloaded);
        assert.equal(parsed.target, 'articles/stress');
        assert.ok(parsed.source === source, '50 MiB draft must round trip exactly');
        assert.ok(article.html.length >= bytes);
        if (name === 'bom') assert.ok(article.html.startsWith('<p>x'));
        JSON.stringify({ html: article.html, markdown });
      },
    },
  );
  const complex = name === 'table' || name === 'images';
  if (complex) await assert.rejects(task, /结构过于复杂/);
  else await task;
  console.log(
    name,
    complex ? 'complexity guard' : 'rendered',
    Math.round(performance.now() - start) + 'ms',
    Math.round(process.resourceUsage().maxRSS / 1024) + 'MiB',
  );
}

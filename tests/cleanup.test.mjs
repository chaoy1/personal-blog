import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidates } from '../scripts/storage-cleanup.mjs';
const record = { slug: 'one', id: 1, title: 'A', markdown: '', html: '', excerpt: '', sections: null };
const oldTimes = { created_at: '2020-01-01', updated_at: '2020-01-01' };
test('storage scans stop on repeated pages and malformed object listings', async () => {
  const page = Array.from({ length: 100 }, (_, i) => ({ id: String(i), name: 'file-' + i }));
  for (const data of [
    page,
    {},
    [{ id: 'object' }],
    [{ name: 'photo.jpg' }],
    [{ name: 'photo.jpg', id: '' }],
  ]) {
    let calls = 0;
    const list = async () => {
      if (++calls > 2) throw Error('pagination stalled');
      return { data };
    };
    await assert.rejects(candidates({ storage: { from: () => ({ list }) } }), /存储清单/);
  }
});

test('cleanup ignores draft directories outside the upload naming scheme', async () => {
  const folder = '12345678-1234-1234-1234-123456789abc';
  const db = {
    storage: {
      from: (bucket) => ({
        list: async (prefix) => ({
          data: !bucket.endsWith('staging')
            ? []
            : prefix
              ? [{ name: 'content.md', id: prefix, ...oldTimes }]
              : [folder, 'a'.repeat(36), folder.replace('-', '0')].map((name) => ({ name, id: null })),
        }),
      }),
    },
  };
  assert.deepEqual(
    (await candidates(db)).map((item) => item.path),
    [folder + '/content.md'],
  );
});

test('cleanup refuses malformed or contradictory object ages in either bucket', async () => {
  const folder = '12345678-1234-1234-1234-123456789abc';
  const now = Date.parse('2026-12-27T12:00:00Z');
  const created_at = '2026-12-27T04:00:00Z';
  for (const staging of [true, false]) {
    for (const timestamps of [
      { created_at: oldTimes.created_at },
      { updated_at: oldTimes.updated_at },
      { ...oldTimes, updated_at: null },
      { ...oldTimes, created_at: null },
      { created_at, updated_at: 0 },
      { created_at, updated_at: '1' },
      { created_at, updated_at: '2020-01-01T00:00:00Z' },
      { ...oldTimes, created_at: '2020-02-31T00:00:00Z' },
      { created_at: {}, updated_at: '2020-01-01T00:00:00Z' },
      {},
    ]) {
      const name = staging ? 'content.md' : 'a'.repeat(24) + '.png';
      const db = {
        storage: {
          from: (bucket) => ({
            list: async (prefix) => ({
              data:
                bucket.endsWith('staging') !== staging
                  ? []
                  : prefix
                    ? [{ name, id: 'object', ...timestamps }]
                    : [{ name: folder, id: null }],
            }),
          }),
        },
      };
      await assert.rejects(candidates(db, now), /时间异常/);
    }
  }
});

test('storage review keeps referenced, recent and unmanaged objects', async () => {
  const folder = '12345678-1234-1234-1234-123456789abc';
  const old = { ...oldTimes, id: 'old' };
  const names = ['a', 'b', 'c'].map((x) => x.repeat(24) + '.png');
  const db = {
    storage: {
      from: (bucket) => ({
        list: async (prefix) => ({
          data: !prefix
            ? [{ name: folder, id: null }]
            : bucket.endsWith('staging')
              ? [{ ...old, name: 'content.md' }]
              : [
                  { ...old, name: names[0] },
                  { ...old, name: names[1] },
                  { ...old, name: names[2], updated_at: new Date().toISOString() },
                  { ...old, name: 'manual.png' },
                ],
        }),
      }),
    },
    from: () => ({
      select() {
        return this;
      },
      order() {
        return this;
      },
      range() {
        return { data: [{ ...record, markdown: folder + '/' + names[0] }], count: 1 };
      },
    }),
  };
  assert.deepEqual(
    (await candidates(db)).map((x) => x.path),
    [folder + '/content.md', folder + '/' + names[1]],
  );
});

test('retain partial escapes, nested URL encodings, old revisions and ambiguous references', async () => {
  const folder = '12345678-1234-1234-1234-123456789abc';
  const name = 'a'.repeat(24) + '.png';
  const key = folder + '/' + name;
  for (const path of [
    key.replace('/', '%2f'),
    key.replace('/', '%252F'),
    key.replaceAll('a', '%61'),
    key.replaceAll('a', '&#97;'),
    key.replace('/aaa', '/aa&#97'),
    key.replace('/aaa', '/aa&#37;61'),
    key.replace('/aa', '/a&#x61\n> '),
    key.replace('/aa', '/a&#x61\r\n  > > '),
    key.replace('/aa', '/aa&#9'),
    ...['\t', '\n', '\r\n', '\n> ', '\r\n  > > ', '\r  ', '&#9;', '&#xA;', '&Tab;', '&NewLine;'].map(
      (split) => key.replace('/aa', '/aa' + split),
    ),
    '%zz',
  ]) {
    for (const kind of ['markdown', 'sections']) {
      const db = {
        storage: {
          from: (b) => ({
            list: async (prefix) => ({
              data: b.endsWith('staging')
                ? []
                : !prefix
                  ? [{ name: folder, id: null }]
                  : [{ name, id: '1', ...oldTimes }],
            }),
          }),
        },
        from: (table) => ({
          select() {
            return this;
          },
          order() {
            return this;
          },
          range() {
            return {
              data: [
                {
                  ...record,
                  sections:
                    kind === 'sections' && table === 'zhishi_revisions'
                      ? [
                          {
                            heading: 'Test',
                            blocks: [{ src: 'https://example.com/zhishi-blog-media/' + path }],
                          },
                        ]
                      : null,
                  markdown:
                    kind === 'markdown' && table === 'zhishi_revisions'
                      ? '> <img src="https://example.com/zhishi-blog-media/' + path + '">'
                      : '',
                },
              ],
              count: 1,
            };
          },
        }),
      };
      assert.deepEqual(await candidates(db), [], path);
    }
  }
});

test('exact paths disambiguate names, bare hashes go to manual review only', async () => {
  const { reviewStorage } = await import('../scripts/storage-cleanup.mjs');
  const dirs = ['aaaaaaaa', 'bbbbbbbb'].map((x) => x + '-1234-1234-1234-123456789abc');
  const name = 'a'.repeat(24) + '.png';
  let ref = 'https://cdn.example/' + dirs[0] + '/' + name;
  const db = {
    storage: {
      from: (b) => ({
        list: async (prefix) => ({
          data: b.endsWith('staging')
            ? []
            : prefix
              ? [{ name, id: prefix, ...oldTimes }]
              : dirs.map((name) => ({ name, id: null })),
        }),
      }),
    },
    from: (t) => ({
      select() {
        return this;
      },
      order() {
        return this;
      },
      range() {
        return t === 'zhishi_revisions'
          ? { count: 1, data: [{ ...record, markdown: ref }] }
          : { count: 0, data: [] };
      },
    }),
  };
  assert.deepEqual(
    (await candidates(db)).map((x) => x.path),
    [dirs[1] + '/' + name],
  );
  const { importMarkdown } = await import('../lib/markdown-import.mjs');
  ref = '![image](' + ref.replace(name, 'a'.repeat(12) + '\\%61' + name.slice(13)) + ')';
  const restored = await importMarkdown(ref, {
    filename: 'legacy.md',
    restoring: true,
    isStoredMedia: () => true,
  });
  assert.ok(decodeURIComponent(restored.article.html).includes(dirs[0] + '/' + name));
  assert.deepEqual(
    (await candidates(db)).map((x) => x.path),
    [dirs[1] + '/' + name],
  );
  ref = name;
  assert.equal((await reviewStorage(db)).manual.length, 2);
  assert.deepEqual(await candidates(db), []);
});

test('cleanup stops on incomplete records, malformed columns and duplicate pages', async () => {
  let result;
  const db = {
    storage: {
      from: (b) => ({
        list: async (prefix) => ({
          data: b.endsWith('staging')
            ? []
            : prefix
              ? [{ name: 'a'.repeat(24) + '.png', id: 'old', ...oldTimes }]
              : [{ name: '12345678-1234-1234-1234-123456789abc', id: null }],
        }),
      }),
    },
    from: () => ({
      select() {
        return this;
      },
      order() {
        return this;
      },
      range() {
        return result;
      },
    }),
  };
  const incomplete = { ...record };
  delete incomplete.html;
  for (const data of [
    incomplete,
    { ...record, markdown: null },
    { ...record, sections: {} },
    { ...record, sections: [{ heading: 'photo', blocks: [{ alt: 'missing src' }] }] },
    { ...record, html: 42 },
  ]) {
    result = { count: 1, data: [data] };
    await assert.rejects(candidates(db), /停止清理/);
  }
  for (result of [
    { count: 2, data: [record] },
    { count: 1, data: [] },
    { count: 0, data: [record] },
    { count: null, data: [] },
  ]) {
    await assert.rejects(candidates(db), /停止清理/);
  }
});

test('size hints batch small posts, isolate large ones and reject reordered records', async () => {
  const ranges = [];
  const posts = ['a', 'b', 'c', 'd'].map((slug) => ({ ...record, slug }));
  const sizes = posts.map((p, i) => ({ record_key: p.slug, bytes: i === 2 ? 5000000 : 10 }));
  const db = {
    storage: {
      from: (b) => ({
        list: async (folder) => ({
          data: b.endsWith('staging')
            ? []
            : folder
              ? [{ name: 'a'.repeat(24) + '.jpg', ...oldTimes, id: 'old' }]
              : [{ name: '12345678-1234-1234-1234-123456789abc', id: null }],
        }),
      }),
    },
    rpc: async (_, args) => ({ data: args.p_table === 'zhishi_posts' ? sizes.map((x) => ({ ...x })) : [] }),
    from: (table) => ({
      select() {
        return this;
      },
      order() {
        return this;
      },
      range(start, end) {
        if (table !== 'zhishi_posts') return { data: [], count: 0 };
        ranges.push([start, end]);
        return { data: posts.slice(start, end + 1), count: posts.length };
      },
    }),
  };
  assert.equal((await candidates(db)).length, 1);
  assert.deepEqual(ranges, [
    [0, 1],
    [2, 2],
    [3, 3],
  ]);
  for (const total of [0, 2]) {
    const short = {
      ...db,
      from: (table) => {
        const query = db.from(table);
        if (table === 'zhishi_posts')
          query.range = (start, end) => ({ data: posts.slice(0, total).slice(start, end + 1), count: total });
        return query;
      },
    };
    await assert.rejects(candidates(short), /读取不完整/);
  }
  sizes[1].record_key = 'wrong';
  await assert.rejects(candidates(db), /停止清理/);
});

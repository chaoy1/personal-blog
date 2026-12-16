import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidates } from '../scripts/storage-cleanup.mjs';
test('storage review keeps referenced, recent and unmanaged objects', async () => {
  const folder = '12345678-1234-1234-1234-123456789abc';
  const old = { updated_at: '2020-01-01', id: 'old' };
  const names = ['a', 'b', 'c'].map((x) => x.repeat(24) + '.png');
  const db = {
    storage: {
      from: (bucket) => ({
        list: async (prefix) => ({
          data: !prefix
            ? [{ name: folder }]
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
        return { data: [{ markdown: folder + '/' + names[0] }], count: 1 };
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
    '%zz',
  ]) {
    const db = {
      storage: {
        from: (b) => ({
          list: async (prefix) => ({
            data: b.endsWith('staging')
              ? []
              : !prefix
                ? [{ name: folder }]
                : [{ name, id: '1', created_at: '2020-01-01' }],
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
                markdown: table === 'zhishi_revisions' ? 'https://example.com/zhishi-blog-media/' + path : '',
              },
            ],
            count: 1,
          };
        },
      }),
    };
    assert.deepEqual(await candidates(db), [], path);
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
              ? [{ name, id: prefix, updated_at: '2020-01-01' }]
              : dirs.map((name) => ({ name })),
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
        return t === 'zhishi_revisions' ? { count: 1, data: [{ markdown: ref }] } : { count: 0, data: [] };
      },
    }),
  };
  assert.deepEqual(
    (await candidates(db)).map((x) => x.path),
    [dirs[1] + '/' + name],
  );
  ref = name;
  assert.equal((await reviewStorage(db)).manual.length, 2);
  assert.deepEqual(await candidates(db), []);
});

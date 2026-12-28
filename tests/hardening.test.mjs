import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import config from '../next.config.mjs';
import { createSupabaseFixture } from './fixtures/supabase.cjs';
test('authentication keys are scoped, require a distinct root and rotate', async () => {
  const { adminKey } = await import('../lib/admin-keys.mjs');
  const env = { ADMIN_PASSWORD: 'local', ADMIN_SIGNING_KEY: randomBytes(32).toString('hex') };
  const key = adminKey('session', env);
  assert.notEqual(key, adminKey('upload', env));
  assert.notEqual(key, adminKey('limit', env));
  for (const change of [
    { ADMIN_PASSWORD: 'changed' },
    { ADMIN_SIGNING_KEY: randomBytes(32).toString('hex') },
    { ADMIN_TOTP_SECRET: 'changed' },
  ])
    assert.notEqual(key, adminKey('session', { ...env, ...change }));
  for (const value of [undefined, 'weak', env.ADMIN_PASSWORD])
    assert.throws(() => adminKey('session', { ...env, ADMIN_SIGNING_KEY: value }));
  for (const key of ['ADMIN_PASSWORD', 'ARCHIVE_KEY', 'SUPABASE_SERVICE_ROLE_KEY'])
    assert.throws(() => adminKey('session', { ...env, [key]: env.ADMIN_SIGNING_KEY.toUpperCase() }));
});
test('RFC 6238 six digit code and replay prevention', async (t) => {
  const { otpStep } = await import('../lib/admin-keys.mjs');
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(otpStep(secret, '287082', 59000), 1);
  assert.equal(otpStep(secret, '287082', 61000), 1);
  assert.equal(otpStep(secret, '287082', 120000), null);
  assert.equal(otpStep(secret, '', 59000), null);
  assert.throws(() => otpStep('bad', '123456'));
  const f = await createSupabaseFixture();
  t.after(() => f.close());
  const sql = await readFile('supabase/migrations/20261220_totp.sql', 'utf8');
  await f.db.exec(sql);
  await f.db.exec(sql);
  const use = async (n) => (await f.db.query('select zhishi_consume_totp($1) ok', [n])).rows[0].ok;
  await f.db.exec('set role service_role');
  assert.equal(await use(100), true);
  assert.equal(await use(100), false);
  assert.equal(await use(99), false);
  assert.equal(await use(101), true);
  await f.db.exec('reset role;set role anon');
  await assert.rejects(use(102), /permission denied/);
});
test('browser protections apply across routes', async () => {
  const headers = (await config.headers()).filter((h) => h.source === '/(.*)').flatMap((h) => h.headers);
  for (const name of [
    'Strict-Transport-Security',
    'Permissions-Policy',
    'Content-Security-Policy',
    'Content-Security-Policy-Report-Only',
  ])
    assert.ok(headers.some((h) => h.key === name));
});

test('damaged encrypted archives leave no output and exports stay outside the repository', async (t) => {
  const { encrypt, decrypt } = await import('../scripts/archive-crypto.mjs');
  const { mkdtemp, unlink, rmdir, writeFile, readdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'blog-backup-'));
  const archive = join(dir, 'backup.enc');
  const key = process.env.ARCHIVE_KEY;
  process.env.ARCHIVE_KEY = randomBytes(32).toString('hex');
  t.after(async () => {
    if (key === undefined) delete process.env.ARCHIVE_KEY;
    else process.env.ARCHIVE_KEY = key;
    for (const file of await readdir(dir)) await unlink(join(dir, file));
    await rmdir(dir);
  });
  const source = randomBytes(262144);
  await assert.rejects(encrypt([source], './backup.enc'), /项目外/);
  await encrypt([source], archive);
  const bytes = await readFile(archive);
  bytes[bytes.length - 1] ^= 1;
  await writeFile(archive, bytes);
  await assert.rejects(decrypt(archive, join(dir, 'output.gz')));
  assert.deepEqual(await readdir(dir), ['backup.enc']);
});

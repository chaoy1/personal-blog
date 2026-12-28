import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { open, link, unlink, realpath } from 'node:fs/promises';
import { resolve, dirname, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

function archiveKey() {
  const key = process.env.ARCHIVE_KEY;
  if (
    !key ||
    !/^[a-f0-9]{64}$/i.test(key) ||
    [process.env.ADMIN_SIGNING_KEY, process.env.ADMIN_PASSWORD, process.env.SUPABASE_SERVICE_ROLE_KEY].some(
      (value) => value?.toLowerCase() === key.toLowerCase(),
    )
  )
    throw Error('请配置独立的 ARCHIVE_KEY');
  return Buffer.from(key, 'hex');
}
// Publish only a finished file. Failed authentication never replaces the destination.
async function output(file, write) {
  const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
  const folder = await realpath(dirname(resolve(file)));
  const rel = relative(root, folder);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
    throw Error('请使用项目外的专用备份目录');
  const tmp = resolve(folder, '.zhishi-' + randomBytes(16).toString('hex') + '.tmp');
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await write(handle);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await link(tmp, file);
  } finally {
    await unlink(tmp);
  }
}
const magic = Buffer.from('ZHISHI01');
export async function encrypt(rows, file) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', archiveKey(), iv);
  cipher.setAAD(magic);
  await output(file, async (handle) => {
    await handle.writeFile(Buffer.concat([magic, iv]));
    await pipeline(rows, createGzip(), cipher, async function consume(chunks) {
      for await (const chunk of chunks) await handle.writeFile(chunk);
    });
    await handle.writeFile(cipher.getAuthTag());
  });
}
export async function decrypt(file, destination) {
  const key = archiveKey();
  const input = await open(file, 'r');
  try {
    const { size } = await input.stat();
    const header = Buffer.alloc(20),
      tag = Buffer.alloc(16);
    if (
      size <= 36 ||
      (await input.read(header, 0, 20, 0)).bytesRead !== 20 ||
      !header.subarray(0, 8).equals(magic) ||
      (await input.read(tag, 0, 16, size - 16)).bytesRead !== 16
    )
      throw Error('归档格式错误');
    const cipher = createDecipheriv('aes-256-gcm', key, header.subarray(8));
    cipher.setAAD(magic);
    cipher.setAuthTag(tag);
    await output(destination, async (handle) => {
      await pipeline(
        input.createReadStream({ start: 20, end: size - 17, autoClose: false }),
        cipher,
        async function consume(chunks) {
          for await (const chunk of chunks) await handle.writeFile(chunk);
        },
      );
    });
  } finally {
    await input.close();
  }
}

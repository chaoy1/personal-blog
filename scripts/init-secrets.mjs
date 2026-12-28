import { randomBytes } from 'node:crypto';
import { readFile, appendFile, lstat } from 'node:fs/promises';
import { parseEnv } from 'node:util';
for (const [name, key] of [
  ['.env.local', 'ADMIN_SIGNING_KEY'],
  ['.env.archive', 'ARCHIVE_KEY'],
]) {
  const path = new URL('../' + name, import.meta.url);
  const entry = await lstat(path).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (entry && !entry.isFile()) throw Error('请使用常规配置文件');
  const current = entry ? await readFile(path, 'utf8') : '';
  const value = parseEnv(current)[key];
  if (value) {
    if (!/^[0-9a-f]{64}$/i.test(value)) throw Error(key + ' 已配置但格式无效，请检查');
    continue;
  }
  await appendFile(path, '\n' + key + '=' + randomBytes(32).toString('hex') + '\n', {
    mode: 0o600,
    flag: entry ? 'a' : 'wx',
  });
  console.log(name + ' 已初始化 ' + key);
}

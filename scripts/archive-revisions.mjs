import { createClient } from '@supabase/supabase-js';
import { encrypt, decrypt } from './archive-crypto.mjs';
import { pathToFileURL } from 'node:url';
import { validRevision } from '../lib/revision.mjs';
import { sameVersion, validVersion } from '../lib/validation.mjs';

export async function* archiveCandidates(db, keep, cutoff) {
  const counts = new Map();
  // Check the total once. A truncated page must not produce a successful partial archive.
  let end, remaining;
  for (;;) {
    let query = db
      .from('zhishi_revisions')
      .select('id,target,saved_at', end ? {} : { count: 'exact' })
      .order('id', { ascending: false })
      .limit(500);
    if (end) query = query.lt('id', end);
    const { data, error, count } = await query;
    if (error) throw error;
    if (!end) remaining = count;
    if (
      !Array.isArray(data) ||
      !Number.isSafeInteger(remaining) ||
      data.length > remaining ||
      (!data.length && remaining !== 0)
    )
      throw Error('历史记录不完整');
    if (!data.length) return;
    remaining -= data.length;
    for (const row of data) {
      if (
        !Number.isSafeInteger(row?.id) ||
        row.id <= 0 ||
        (end && row.id >= end) ||
        typeof row.target !== 'string' ||
        !row.target.trim() ||
        !validVersion(row.saved_at)
      )
        throw Error('历史记录不完整');
      end = row.id;
      const count = (counts.get(row.target) ?? 0) + 1;
      counts.set(row.target, count);
      if (count > keep && Date.parse(row.saved_at) < cutoff) yield row;
    }
  }
}

async function run() {
  const [mode = 'preview', file, ...extra] = process.argv.slice(2);
  if (mode === 'decrypt' && file && extra.length === 1) return decrypt(file, extra[0]);
  const keep = Number(process.env.REVISION_KEEP || 20),
    days = Number(process.env.REVISION_DAYS || 180);
  if (
    extra.length ||
    !((mode === 'preview' && !file) || (mode === 'export' && file?.endsWith('.jsonl.gz.enc'))) ||
    ![keep, days].every((n) => Number.isSafeInteger(n) && n > 0)
  )
    throw Error('使用 preview 或 export <新文件.jsonl.gz.enc>，保留天数和份数必须为正整数');
  const db = createClient(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false } },
  );
  const rows = archiveCandidates(db, keep, Date.now() - days * 86400000);
  if (mode === 'preview') {
    for await (const row of rows) console.log(JSON.stringify(row));
    return;
  }
  async function* exportRows() {
    for await (const row of rows) {
      const { data: records, error } = await db
        .from('zhishi_revisions')
        .select('*')
        .eq('id', row.id)
        .limit(2);
      const data = Array.isArray(records) && records.length === 1 ? records[0] : null;
      if (error) throw error;
      if (!validRevision(data, row.target, row.id) || !sameVersion(data.saved_at, row.saved_at))
        throw Error('历史版本不匹配');
      yield JSON.stringify(data) + '\n';
    }
  }
  await encrypt(exportRows(), file);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();

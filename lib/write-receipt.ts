import { editSnapshot } from './content';
import { sameVersion } from './validation.mjs';

type Write = {
  writeId: string;
  id: string | null;
  updatedAt: string;
  title?: string;
  archivedAt?: string | null;
};

// PostgREST's client also reports an error for unreadable JSON on a 2xx
// response. The write may already be committed, so reconcile it by write_id.
export function writeFailed({ status, error }: { status: number; error: unknown }) {
  return !!error && !(status >= 200 && status < 300);
}

export async function confirmWrite(data: unknown, expected: Write) {
  const { id, updatedAt, title, archivedAt } = expected;
  const row = Array.isArray(data) && data.length === 1 ? data[0] : null;
  if (
    row &&
    typeof row === 'object' &&
    (id ? row.slug === id : row.id === 1) &&
    row.write_id === expected.writeId &&
    sameVersion(row.updated_at, updatedAt) &&
    (title === undefined || row.title === title) &&
    (archivedAt === undefined || sameVersion(row.archived_at, archivedAt))
  )
    return 'confirmed';

  // Even an empty array can come from a damaged acknowledgement. Read the
  // identified row before interpreting it as a concurrent edit.
  const current = await editSnapshot(id ? 'articles' : 'about', id).catch(() => null);
  if (!current || !Number.isFinite(Date.parse(current.updatedAt))) return 'unknown';
  // Concurrent requests can generate the same millisecond timestamp.
  if (current.writeId !== expected.writeId || !sameVersion(current.updatedAt, updatedAt))
    return Array.isArray(data) && !data.length ? 'conflict' : 'unknown';
  if (title !== undefined && current.title !== title) return 'unknown';
  if (archivedAt !== undefined && !sameVersion(current.archivedAt, archivedAt)) return 'unknown';
  return 'confirmed';
}

// Cleanup only manages one directory level. Legacy migration walks the entire bucket.
export async function* storageObjects(bucket, depth = Infinity, folder = '') {
  const seen = new Set();
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    const { data, error } = await bucket.list(folder, {
      offset,
      limit,
      sortBy: { column: 'name', order: 'asc' },
    });
    if (error) throw error;
    if (!Array.isArray(data) || data.length > limit) throw Error('存储清单分页异常，停止操作');
    for (const entry of data) {
      if (
        typeof entry?.name !== 'string' ||
        !entry.name ||
        entry.name === '.' ||
        entry.name === '..' ||
        entry.name.includes('/') ||
        (entry.id !== null && (typeof entry.id !== 'string' || !entry.id.trim()))
      )
        throw Error('存储清单条目异常，停止操作');
      const directory = entry.id === null;
      const key = entry.name + (directory ? '/' : '');
      if (seen.has(key)) throw Error('存储清单包含重复条目，停止操作');
      seen.add(key);
      const path = folder ? folder + '/' + entry.name : entry.name;
      if (!directory) yield { ...entry, path };
      else if (depth > 0) yield* storageObjects(bucket, depth - 1, path);
    }
    if (data.length < limit) return;
  }
}

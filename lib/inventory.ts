import type { ManagedPost } from './content-types';
import { compareVersions, matchesInventorySearch } from './validation.mjs';

// The sample API and the single-page studio both have the entire inventory.
export function filterInventory(posts: ManagedPost[], term: string, status: string, order: string) {
  return posts
    .filter((post) => {
      if (status === 'archived' && !post.archivedAt) return false;
      if (status === 'published' && post.archivedAt) return false;
      return matchesInventorySearch(post, term);
    })
    .sort((a, b) => {
      if (order === 'updated') return compareVersions(b.updatedAt, a.updatedAt) || a.id.localeCompare(b.id);
      const created =
        a.createdAt && b.createdAt
          ? compareVersions(a.createdAt, b.createdAt)
          : Number(Boolean(a.createdAt)) - Number(Boolean(b.createdAt));
      const chronological = a.date.localeCompare(b.date) || created;
      return (order === 'oldest' ? chronological : -chronological) || a.id.localeCompare(b.id);
    });
}

import { useState, useLayoutEffect, useEffect, useRef } from 'react';
import type { ManagedPost } from '@/lib/content-types';
import { filterInventory } from '@/lib/inventory';
import { request } from '@/lib/studio-client';
import { compareVersions, searchTooLong, inventoryPageSize as pageSize } from '@/lib/validation.mjs';
type ProfileSummary = { title: string; excerpt: string; updatedAt?: string };

export type Snapshot = {
  capacityWarning?: string;
  verified?: Pick<ManagedPost, 'id' | 'title' | 'updatedAt' | 'archivedAt'> | null;
  posts: ManagedPost[];
  profile: ProfileSummary;
  published: number;
  archived: number;
  latest?: string;
  page: number;
  matches: number;
};
export function useInventory(initial: Snapshot) {
  const [snapshot, setSnapshot] = useState(initial);
  const [capacityWarning, setCapacityWarning] = useState(initial.capacityWarning);
  const inventory = snapshot.posts;
  const [about, setAbout] = useState(initial.profile);
  const [filter, setFilter] = useState('');
  const [visibility, setVisibility] = useState('all');
  const [order, setOrder] = useState('recent');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [listState, setListState] = useState<'ready' | 'loading' | 'error'>('ready');
  const keyword = filter.trim();
  const remote =
    initial.published + initial.archived > pageSize || snapshot.published + snapshot.archived > pageSize;
  const tooLong = searchTooLong(filter);
  const filtered = tooLong ? [] : remote ? inventory : filterInventory(inventory, keyword, visibility, order);
  const { archived: archivedCount, published: publishedCount } = snapshot;
  const total = publishedCount + archivedCount;
  const matches = tooLong ? 0 : remote ? snapshot.matches : filtered.length;
  const latest = [snapshot.latest, about.updatedAt].filter(Boolean).sort(compareVersions).pop();
  const pageCount = Math.max(1, Math.ceil(matches / pageSize));
  const currentPage = remote ? snapshot.page : Math.min(page, pageCount);
  const isFiltered = Boolean(keyword) || visibility !== 'all';

  const query =
    remote && !tooLong
      ? '?' + new URLSearchParams({ q: filter.trim(), status: visibility, order, page: String(page) })
      : '';
  const sequence = useRef(0);
  const activeQuery = useRef(query);
  useLayoutEffect(() => {
    activeQuery.current = query;
  }, [query]);
  useEffect(() => {
    if (!query) return;
    setListState('loading');
    const key = ++sequence.current;
    const timer = setTimeout(() => {
      request<Snapshot>('/api/admin/inventory' + query, undefined, 'GET')
        .then((data) => {
          if (key === sequence.current) {
            setSnapshot(data);
            setListState('ready');
            if (remote && data.page !== page) setPage(data.page);
          }
        })
        .catch(() => {
          if (key === sequence.current) setListState('error');
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      sequence.current++;
    };
  }, [query, reload]);
  async function refreshInventory(updateProfile = false, verify?: string) {
    // The mutation may have started under an earlier search or page.
    const currentQuery = activeQuery.current;
    const key = ++sequence.current;
    const suffix = verify
      ? (currentQuery ? '&' : '?') + 'verify=' + encodeURIComponent(verify)
      : updateProfile && currentQuery
        ? '&capacity=1'
        : '';
    const data = await request<Snapshot>(
      '/api/admin/inventory' + currentQuery + suffix,
      undefined,
      'GET',
    ).catch((error) => {
      // A different search may already have settled before the mutation committed.
      // Its actions are stale even if the list was no longer loading.
      if (key === sequence.current && currentQuery === activeQuery.current)
        setListState((state) =>
          state === 'loading' || (currentQuery && currentQuery !== query) ? 'error' : state,
        );
      throw error;
    });
    if (key === sequence.current && currentQuery === activeQuery.current) {
      setSnapshot(data);
      setListState('ready');
      if (currentQuery) setPage(data.page);
    }
    // Filtering and paging skip the capacity check. Keep the last measured value.
    if (verify || updateProfile || !currentQuery) setCapacityWarning(data.capacityWarning);
    if (updateProfile) setAbout(data.profile);
    return data;
  }

  return {
    capacityWarning,
    setSnapshot,
    inventory,
    about,
    filter,
    setFilter,
    visibility,
    setVisibility,
    order,
    setOrder,
    setPage,
    setReload,
    listState,
    setListState,
    remote,
    tooLong,
    filtered,
    archivedCount,
    publishedCount,
    total,
    matches,
    latest,
    pageCount,
    currentPage,
    isFiltered,
    query,
    activeQuery,
    refreshInventory,
  };
}

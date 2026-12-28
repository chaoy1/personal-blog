'use client';
import { useState, useRef } from 'react';
import { request } from '@/lib/studio-client';

type Revision = { id: number; title: string; updated_at: string };
export function RevisionDownloads({
  url,
  busy,
  restore,
}: {
  url: string;
  busy: boolean;
  restore: (revision: number) => Promise<void>;
}) {
  const [items, setItems] = useState<Revision[]>([]);
  const [message, setMessage] = useState('');
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const sequence = useRef(0);
  async function load(older = false) {
    const seq = ++sequence.current;
    setLoading(true);
    setMessage('正在读取…');
    if (!older) {
      setItems([]);
      setMore(false);
    }
    try {
      const suffix = older ? '&before=' + items[items.length - 1].id : '';
      const data = await request<{ items: Revision[]; more: boolean }>(
        url + '&history=1' + suffix,
        undefined,
        'GET',
      );
      if (seq !== sequence.current) return;
      setItems(older ? [...items, ...data.items] : data.items);
      setMore(data.more && !!data.items.length);
      setMessage(older || data.items.length ? '恢复会保留当前版本及上下架状态。' : '还没有历史版本。');
    } catch {
      if (seq === sequence.current) setMessage('历史记录读取失败，请检查数据库迁移。');
    } finally {
      if (seq === sequence.current) setLoading(false);
    }
  }
  return (
    <details
      className="revision-downloads"
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
      }}
    >
      <summary>历史版本</summary>
      <p role="status">{message}</p>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <a download href={url + '&revision=' + item.id}>
              {new Date(item.updated_at).toLocaleString('zh-CN')} · {item.title}
            </a>
            <button
              type="button"
              className="studio-secondary"
              disabled={busy}
              onClick={() => {
                if (window.confirm('确认恢复《' + item.title + '》的这个版本？当前内容将保存为历史版本。'))
                  void restore(item.id);
              }}
            >
              恢复此版本
            </button>
          </li>
        ))}
      </ul>
      {more && (
        <button
          type="button"
          className="studio-secondary"
          disabled={busy || loading}
          onClick={() => void load(true)}
        >
          加载更早版本
        </button>
      )}
    </details>
  );
}

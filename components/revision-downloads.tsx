'use client';
import { useState } from 'react';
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
  return (
    <details
      className="revision-downloads"
      onToggle={async (e) => {
        if (!e.currentTarget.open) return;
        setMessage('正在读取…');
        try {
          const data = await request<{ items: Revision[] }>(url + '&history=1', undefined, 'GET');
          setItems(data.items);
          setMessage(
            data.items.length
              ? '恢复会保留当前版本及上下架状态。最多显示最近 20 个版本。'
              : '还没有历史版本。',
          );
        } catch {
          setItems([]);
          setMessage('历史记录读取失败，请检查数据库迁移。');
        }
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
    </details>
  );
}

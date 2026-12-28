import { displayDate } from '@/lib/content-types';
export function StudioOverview({
  warning,
  busy,
  view,
  visibility,
  quickFilter,
  publishedCount,
  archivedCount,
  latest,
}: {
  warning: string;
  busy: boolean;
  view: string;
  visibility: string;
  quickFilter: (status: 'published' | 'archived') => void;
  publishedCount: number;
  archivedCount: number;
  latest?: string;
}) {
  return (
    <section className="studio-overview" aria-label="站点概览">
      <div className="studio-heading">
        <h1>内容管理</h1>
        <p className="studio-connection" data-warning={warning ? '' : undefined}>
          <span className="status-dot" aria-hidden="true" />
          <span>{warning || '内容数据库已连接'}</span>
        </p>
      </div>
      <dl className="studio-stats">
        <div className="stat-item">
          <button
            type="button"
            className="stat-button"
            disabled={busy}
            data-active={view === 'posts' && visibility === 'published' ? '' : undefined}
            onClick={() => quickFilter('published')}
          >
            <dt>已发布</dt>
            <dd>{publishedCount}</dd>
          </button>
        </div>
        <div className="stat-item">
          <button
            type="button"
            className="stat-button"
            disabled={busy}
            data-active={view === 'posts' && visibility === 'archived' ? '' : undefined}
            onClick={() => quickFilter('archived')}
          >
            <dt>已下架</dt>
            <dd>{archivedCount}</dd>
          </button>
        </div>
        <div className="stat-item stat-static">
          <dt>最近更新</dt>
          <dd className="stat-date">{latest ? displayDate(latest.slice(0, 10)) : '—'}</dd>
        </div>
      </dl>
    </section>
  );
}

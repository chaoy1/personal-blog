import { StudioDropdown } from './studio-dropdown';
type SelectOption = { value: string; label: string };
const visibilityOptions: SelectOption[] = [
  { value: 'all', label: '全部状态' },
  { value: 'published', label: '已发布' },
  { value: 'archived', label: '已下架' },
];
const orderOptions: SelectOption[] = [
  { value: 'recent', label: '最新发布' },
  { value: 'oldest', label: '最早发布' },
  { value: 'updated', label: '最近更新' },
];
export function ArticleFilters({
  filter,
  visibility,
  order,
  setPage,
  setFilter,
  setOrder,
  setVisibility,
}: {
  filter: string;
  visibility: string;
  order: string;
  setPage: (n: number) => void;
  setFilter: (v: string) => void;
  setOrder: (v: string) => void;
  setVisibility: (v: string) => void;
}) {
  return (
    <div className="studio-filters">
      <div className="search-field">
        <svg className="search-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.6" />
          <path d="M13.2 13.2L16.5 16.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <input
          type="search"
          placeholder="搜索文章标题…"
          aria-label="搜索文章"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setPage(1);
          }}
        />
        {filter && (
          <button
            type="button"
            className="search-clear"
            aria-label="清空搜索"
            onClick={() => {
              setFilter('');
              setPage(1);
            }}
          >
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M4.5 4.5l7 7M11.5 4.5l-7 7"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
      </div>
      <StudioDropdown
        label="发布状态"
        value={visibility}
        options={visibilityOptions}
        onChange={(next) => {
          setVisibility(next);
          setPage(1);
        }}
      />
      <StudioDropdown
        label="文章排序"
        value={order}
        options={orderOptions}
        onChange={(next) => {
          setOrder(next);
          setPage(1);
        }}
      />
    </div>
  );
}

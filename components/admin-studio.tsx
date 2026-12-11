'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { articlePath, displayDate, type ManagedPost } from '@/lib/content-types';

type ProfileSummary = { title: string; excerpt: string; updatedAt?: string };
type Props = { posts: ManagedPost[]; profile: ProfileSummary; warning: string };
type View = 'posts' | 'about';
type Notice = { text: string; error?: boolean; href?: string; label?: string };
type SelectOption = { value: string; label: string };

const pageSize = 10;
const maxMarkdownBytes = 128 * 1024 * 1024;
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
const download = (id?: string) => '/api/admin/markdown?' + (id ? 'id=' + encodeURIComponent(id) : 'target=about');

async function request<T>(url: string, body?: object, method = 'POST'): Promise<T> {
 const response = await fetch(url, body ? {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
 } : { method });
 const data = await response.json().catch(() => null);
 if (!response.ok) throw new Error(data?.error ?? '请求失败，请稍后重试。');
 return data;
}

function StudioDropdown({
 label,
 value,
 options,
 onChange,
}: {
 label: string;
 value: string;
 options: SelectOption[];
 onChange: (value: string) => void;
}) {
 const [open, setOpen] = useState(false);
 const [activeIndex, setActiveIndex] = useState(() => Math.max(0, options.findIndex(item => item.value === value)));
 const rootRef = useRef<HTMLDivElement>(null);
 const triggerRef = useRef<HTMLButtonElement>(null);
 const listboxId = useId();
 const selected = options.find(item => item.value === value) ?? options[0];

 useEffect(() => {
  if (!open) return;
  function handlePointerDown(event: MouseEvent) {
   if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
    setOpen(false);
   }
  }
  function handleKeyDown(event: globalThis.KeyboardEvent) {
   if (event.key === 'Escape') {
    setOpen(false);
    triggerRef.current?.focus();
   }
  }
  document.addEventListener('mousedown', handlePointerDown);
  document.addEventListener('keydown', handleKeyDown);
  return () => {
   document.removeEventListener('mousedown', handlePointerDown);
   document.removeEventListener('keydown', handleKeyDown);
  };
 }, [open]);

 function toggle() {
  setOpen(prev => {
   const next = !prev;
   if (next) setActiveIndex(Math.max(0, options.findIndex(item => item.value === value)));
   return next;
  });
 }

 function commit(nextValue: string) {
  onChange(nextValue);
  setOpen(false);
  triggerRef.current?.focus();
 }

 function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
   event.preventDefault();
   if (!open) {
    setActiveIndex(Math.max(0, options.findIndex(item => item.value === value)));
    setOpen(true);
    return;
   }
   setActiveIndex(prev => (prev + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
  } else if ((event.key === 'Enter' || event.key === ' ') && open) {
   event.preventDefault();
   commit(options[activeIndex].value);
  } else if (event.key === 'Tab' && open) {
   setOpen(false);
  }
 }

 return (
  <div className="studio-dropdown" ref={rootRef} data-open={open ? '' : undefined}>
   <button
    ref={triggerRef}
    type="button"
    className="dropdown-trigger"
    aria-label={label}
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-controls={listboxId}
    onClick={toggle}
    onKeyDown={handleTriggerKeyDown}
   >
    <span className="dropdown-label">{selected.label}</span>
    <svg className="dropdown-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">
     <path d="M4.5 6.25L8 9.75L11.5 6.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
   </button>
   {open && (
    <ul className="dropdown-menu" id={listboxId} role="listbox" aria-label={label}>
     {options.map((option, index) => {
      const isSelected = option.value === value;
      return (
       <li
        key={option.value}
        role="option"
        aria-selected={isSelected}
        className="dropdown-option"
        data-active={index === activeIndex ? '' : undefined}
        onMouseEnter={() => setActiveIndex(index)}
        onMouseDown={event => event.preventDefault()}
        onClick={() => commit(option.value)}
       >
        <span>{option.label}</span>
        {isSelected && (
         <svg className="option-check" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3.5 8.2L6.5 11.2L12.5 5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
         </svg>
        )}
       </li>
      );
     })}
    </ul>
   )}
  </div>
 );
}

export function AdminStudio({ posts, profile, warning }: Props) {
 const [view, setView] = useState<View>('posts');
 const [inventory, setInventory] = useState(posts);
 const [about, setAbout] = useState(profile);
 const [uploadOpen, setUploadOpen] = useState(false);
 const [replacement, setReplacement] = useState<ManagedPost | null>(null);
 const [file, setFile] = useState<File | null>(null);
 const [ticket, setTicket] = useState<string | null>(null);
 const [busy, setBusy] = useState(false);
 const [dragging, setDragging] = useState(false);
 const [notice, setNotice] = useState<Notice | null>(null);
 const [modalNotice, setModalNotice] = useState<Notice | null>(null);
 const [filter, setFilter] = useState('');
 const [visibility, setVisibility] = useState('all');
 const [order, setOrder] = useState('recent');
 const [page, setPage] = useState(1);
 const [confirmation, setConfirmation] = useState<ManagedPost | null>(null);
 const fileInput = useRef<HTMLInputElement>(null);
 const main = useRef<HTMLDivElement>(null);
 const uploadDialog = useRef<HTMLDialogElement>(null);
 const archiveDialog = useRef<HTMLDialogElement>(null);

 useEffect(() => {
  const dialog = uploadDialog.current;
  if (!dialog) return;
  if (uploadOpen && !dialog.open) {
   dialog.showModal();
  } else if (!uploadOpen && dialog.open) {
   dialog.close();
  }
 }, [uploadOpen]);

 const keyword = filter.trim().toLocaleLowerCase();
 const filtered = inventory.filter(post =>
  (visibility === 'all' || (visibility === 'archived') === Boolean(post.archivedAt)) &&
  (post.title.toLocaleLowerCase().includes(keyword) || post.id.toLocaleLowerCase().includes(keyword))
 ).sort((a, b) => {
  const dateOrder = order === 'updated' ? Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
   : order === 'oldest' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date);
  return dateOrder || a.id.localeCompare(b.id);
 });
 const archivedCount = inventory.filter(post => post.archivedAt).length;
 const publishedCount = inventory.length - archivedCount;
 const latest = [...inventory.map(post => post.updatedAt), about.updatedAt]
  .reduce<string | undefined>((newest, date) => date && (!newest || Date.parse(date) > Date.parse(newest)) ? date : newest, undefined);
 const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
 const currentPage = Math.min(page, pageCount);
 const isFiltered = Boolean(keyword) || visibility !== 'all';

 function clearUpload() {
  setFile(null);
  setTicket(null);
  setDragging(false);
  if (fileInput.current) fileInput.current.value = '';
 }

 function navigate(next: View) {
  clearUpload();
  setNotice(null);
  setModalNotice(null);
  setUploadOpen(false);
  setReplacement(null);
  setView(next);
  main.current?.focus();
 }

 function openUploadModal(post: ManagedPost | null = null) {
  clearUpload();
  setModalNotice(null);
  setReplacement(post);
  setUploadOpen(true);
 }

 function closeUploadModal() {
  if (busy) return;
  clearUpload();
  setModalNotice(null);
  setReplacement(null);
  setUploadOpen(false);
 }

 function quickFilter(next: 'published' | 'archived') {
  if (view !== 'posts') navigate('posts');
  setVisibility(current => current === next ? 'all' : next);
  setPage(1);
 }

 function resetFilters() {
  setFilter('');
  setVisibility('all');
  setPage(1);
 }

 function select(files: FileList | null, inModal: boolean) {
  if (busy || !files?.length) return;
  const selectedFiles = Array.from(files);
  const report = inModal ? setModalNotice : setNotice;
  clearUpload();
  report(null);
  const selected = selectedFiles[0];
  if (selectedFiles.length !== 1 || !/\.md$/i.test(selected.name)) {
   report({ text: '请选择一个 .md 文件。', error: true });
  } else if (selected.size < 1 || selected.size > maxMarkdownBytes) {
   report({ text: 'Markdown 文件须为 1 字节至 128 MB。', error: true });
  } else {
   setFile(selected);
  }
 }

 async function refreshInventory() {
  const snapshot = await request<{ posts: ManagedPost[]; profile: ProfileSummary }>('/api/admin/inventory', undefined, 'GET');
  setInventory(snapshot.posts);
  setAbout(snapshot.profile);
 }

 async function submit(event: FormEvent, target: 'articles' | 'about') {
  event.preventDefault();
  if (busy || !file || warning) return;
  const inModal = target === 'articles';
  const report = inModal ? setModalNotice : setNotice;
  setBusy(true);
  report({ text: '正在上传…' });
  try {
   let current = ticket;
   if (!current) {
    const upload = await request<{ signedUrl: string; ticket: string }>('/api/admin/uploads', {
     filename: file.name, size: file.size, target, id: inModal ? replacement?.id : undefined,
    });
    const response = await fetch(upload.signedUrl, {
     method: 'PUT', headers: { 'Content-Type': 'text/markdown', 'Cache-Control': 'max-age=0' }, body: file,
    });
    if (!response.ok) throw new Error('Markdown 文件上传失败，请重试。');
    current = upload.ticket;
    setTicket(current);
   }
   report({ text: '正在保存…' });
   const result = await request<{ href: string; mediaCount: number }>('/api/admin/publish', { ticket: current });
   const label = target === 'about' ? '查看介绍' : '查看文章';
   const message = target === 'about' ? '介绍已更新' : replacement ? '文章已更新' : '文章已发布';
   const wasArchived = Boolean(replacement?.archivedAt);
   clearUpload();
   setReplacement(null);
   setModalNotice(null);
   if (inModal) setUploadOpen(false);
   try {
    await refreshInventory();
    setNotice({
     text: message + (result.mediaCount ? ' · 已保存 ' + result.mediaCount + ' 张图片' : ''),
     ...(wasArchived ? {} : { href: result.href, label }),
    });
   } catch {
    setNotice({ text: message + '，刷新页面可查看最新清单。' });
   }
  } catch (error) {
   report({ text: error instanceof Error ? error.message : '保存失败，请稍后重试。', error: true });
  } finally {
   setBusy(false);
  }
 }

 async function updateVisibility(post: ManagedPost) {
  setBusy(true);
  const archived = !post.archivedAt;
  try {
   const updated = await request<Pick<ManagedPost, 'id' | 'archivedAt' | 'updatedAt'>>('/api/admin/posts/status', {
    id: post.id, updatedAt: post.updatedAt, archived,
   });
   setInventory(current => current.map(item => item.id === updated.id ? { ...item, ...updated } : item));
   setNotice({ text: archived ? '文章已下架' : '文章已恢复发布' });
  } catch (error) {
   await refreshInventory().catch(() => {});
   setNotice({ text: error instanceof Error ? error.message : '状态更新失败。', error: true });
  } finally {
   setBusy(false);
  }
 }

 async function logout() {
  setBusy(true);
  try {
   await request('/api/admin/session', undefined, 'DELETE');
   location.assign('/about');
  } catch (error) {
   setNotice({ text: error instanceof Error ? error.message : '退出失败。', error: true });
   setBusy(false);
  }
 }

 return <>
  <header className="studio-header">
   <div className="studio-header-inner">
    <div className="studio-brand-group">
     <a className="studio-brand" href="/" aria-label="知世首页">知世</a>
     <span className="studio-badge">后台</span>
    </div>
    <nav className="studio-nav" aria-label="站点操作">
     <button className="studio-nav-link" type="button" onClick={logout} disabled={busy}>退出</button>
    </nav>
   </div>
  </header>

  <main className="studio-main">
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

   <nav className="studio-tabs" aria-label="管理分区">
    <button
     type="button"
     aria-current={view === 'posts' ? 'page' : undefined}
     disabled={busy}
     onClick={() => { if (view !== 'posts') navigate('posts'); }}
    >
     文章管理
    </button>
    <button
     type="button"
     aria-current={view === 'about' ? 'page' : undefined}
     disabled={busy}
     onClick={() => { if (view !== 'about') navigate('about'); }}
    >
     关于页面
    </button>
   </nav>

   <div className="studio-panel" tabIndex={-1} ref={main}>
    {notice && <div className="studio-notice" role="status" data-error={notice.error ? '' : undefined}>
     <span className="notice-dot" aria-hidden="true" />
     <span>{notice.text}</span>
     {notice.href && <a href={notice.href}>{notice.label}</a>}
    </div>}

    <div className="panel-body" key={view}>
     {view === 'posts' && <section aria-labelledby="posts-heading">
      <div className="panel-head">
       <div className="panel-title-group">
        <h2 id="posts-heading">文章清单</h2>
        <span className="panel-count" aria-live="polite">
         {isFiltered ? `匹配 ${filtered.length} / ${inventory.length} 篇` : `共 ${inventory.length} 篇`}
        </span>
       </div>
       <button className="studio-primary" type="button" disabled={busy} onClick={() => openUploadModal()}>
        <svg className="btn-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
         <path d="M8 3.25v9.5M3.25 8h9.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <span>上传新文章</span>
       </button>
      </div>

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
         onChange={event => { setFilter(event.target.value); setPage(1); }}
        />
        {filter && (
         <button
          type="button"
          className="search-clear"
          aria-label="清空搜索"
          onClick={() => { setFilter(''); setPage(1); }}
         >
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
           <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
         </button>
        )}
       </div>
       <StudioDropdown
        label="发布状态"
        value={visibility}
        options={visibilityOptions}
        onChange={next => { setVisibility(next); setPage(1); }}
       />
       <StudioDropdown
        label="文章排序"
        value={order}
        options={orderOptions}
        onChange={next => { setOrder(next); setPage(1); }}
       />
      </div>

      <ul id="post-records" role="list">
       {filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((post, index) =>
        <li
         key={post.id}
         data-archived={post.archivedAt ? '' : undefined}
         style={{ animationDelay: `${Math.min(index, 9) * 45}ms` }}
        >
         <div className="record-details">
          <h3>{post.title}</h3>
          <div className="record-meta">
           <time dateTime={post.date.slice(0, 10)}>{displayDate(post.date.slice(0, 10))}</time>
           <span className="record-status" data-archived={post.archivedAt ? '' : undefined}>
            {post.archivedAt ? '已下架' : '已发布'}
           </span>
          </div>
         </div>
         <div className="record-actions">
          <div className="action-group">
           {!post.archivedAt && <a className="action-link" href={articlePath(post.id)}>查看</a>}
           <a className="action-link" href={download(post.id)} download>下载 .md</a>
          </div>
          <span className="action-divider" aria-hidden="true" />
          <div className="action-group">
           <button className="action-edit" type="button" disabled={busy} onClick={() => openUploadModal(post)}>更新</button>
           <button
            className={post.archivedAt ? 'action-restore' : 'action-archive'}
            type="button"
            disabled={busy || Boolean(warning)}
            onClick={() => {
             if (post.archivedAt) { void updateVisibility(post); return; }
             setConfirmation(post);
             archiveDialog.current?.showModal();
            }}
           >
            {post.archivedAt ? '恢复发布' : '下架'}
           </button>
          </div>
         </div>
        </li>
       )}
      </ul>

      {!filtered.length && (
       <div className="studio-empty">
        <p>{inventory.length ? '没有匹配的文章。' : '暂无文章。'}</p>
        {isFiltered && <button type="button" className="studio-secondary" onClick={resetFilters}>重置筛选</button>}
       </div>
      )}

      {pageCount > 1 && <nav className="studio-pagination" aria-label="文章分页">
       <button type="button" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>上一页</button>
       <span>第 {currentPage} / {pageCount} 页</span>
       <button type="button" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>下一页</button>
      </nav>}
     </section>}

     {view === 'about' && <>
      <section className="about-section" aria-labelledby="about-heading">
       <div className="panel-head">
        <div className="panel-title-group">
         <h2 id="about-heading">当前介绍</h2>
         {about.updatedAt && <span className="panel-count">更新于 {displayDate(about.updatedAt.slice(0, 10))}</span>}
        </div>
       </div>
       <div className="about-entry">
        <div className="record-details">
         <h3>{about.title}</h3>
         <p>{about.excerpt}</p>
        </div>
        <div className="record-actions">
         <a className="action-link" href="/about">查看</a>
         <a className="action-link" href={download()} download>下载 .md</a>
        </div>
       </div>
      </section>

      <form className="upload-form" data-inline="" onSubmit={event => submit(event, 'about')} aria-labelledby="about-upload-title">
       <div className="panel-head">
        <div className="panel-title-group">
         <h2 id="about-upload-title">更新介绍</h2>
        </div>
       </div>

       <label
        className="drop-zone"
        htmlFor="markdown-file"
        data-selected={file ? '' : undefined}
        data-dragging={dragging ? '' : undefined}
        data-busy={busy ? '' : undefined}
        onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => { event.preventDefault(); setDragging(false); select(event.dataTransfer.files, false); }}
       >
        <input
         ref={fileInput}
         id="markdown-file"
         type="file"
         accept=".md,text/markdown"
         aria-label="Markdown 文件"
         aria-describedby="file-hint"
         disabled={busy}
         onChange={event => select(event.target.files, false)}
        />
        <span className="file-mark" aria-hidden="true"><span>.MD</span></span>
        <strong className="drop-title">{file?.name ?? '拖放 Markdown 文件到此处'}</strong>
        <span className="drop-action">{file ? '更换文件' : '选择文件'}</span>
        <span className="file-hint" id="file-hint">
         {file ? Math.max(1, Math.ceil(file.size / 1024)) + ' KB' : 'UTF-8 · .md · 最大 128 MB'}
        </span>
       </label>

       <div className="upload-actions">
        {file && <button className="studio-secondary" type="button" disabled={busy} onClick={() => { clearUpload(); setNotice(null); }}>移除文件</button>}
        <button className="studio-primary" type="submit" disabled={busy || !file || Boolean(warning)}>
         更新介绍
        </button>
       </div>
      </form>
     </>}
    </div>
   </div>
  </main>

  <footer className="studio-footer">知世 · 内容管理台</footer>

  <dialog
   ref={uploadDialog}
   className="studio-dialog studio-upload-dialog"
   aria-labelledby="upload-modal-title"
   onCancel={event => {
    event.preventDefault();
    closeUploadModal();
   }}
   onClick={event => {
    if (event.target === event.currentTarget) closeUploadModal();
   }}
  >
   {uploadOpen && (
    <form className="upload-modal-form" onSubmit={event => submit(event, 'articles')}>
     <div className="dialog-head">
      <h2 id="upload-modal-title">{replacement ? '上传替换文件' : '上传新文章'}</h2>
      <button type="button" className="dialog-close" aria-label="关闭" disabled={busy} onClick={closeUploadModal}>
       <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
       </svg>
      </button>
     </div>

     {replacement && (
      <p className="replacement">
       正在替换《{replacement.title}》{replacement.archivedAt && ' · 继续保持下架'}
      </p>
     )}

     {modalNotice && (
      <div className="studio-notice" role="status" data-error={modalNotice.error ? '' : undefined}>
       <span className="notice-dot" aria-hidden="true" />
       <span>{modalNotice.text}</span>
      </div>
     )}

     {warning && !modalNotice && (
      <div className="studio-notice" data-error="">
       <span className="notice-dot" aria-hidden="true" />
       <span>{warning}</span>
      </div>
     )}

     <label
      className="drop-zone"
      htmlFor="markdown-file"
      data-selected={file ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      data-busy={busy ? '' : undefined}
      onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={event => { event.preventDefault(); setDragging(false); select(event.dataTransfer.files, true); }}
     >
      <input
       ref={fileInput}
       id="markdown-file"
       type="file"
       accept=".md,text/markdown"
       aria-label="Markdown 文件"
       aria-describedby="file-hint"
       disabled={busy}
       onChange={event => select(event.target.files, true)}
      />
      <span className="file-mark" aria-hidden="true"><span>.MD</span></span>
      <strong className="drop-title">{file?.name ?? '拖放 Markdown 文件到此处'}</strong>
      <span className="drop-action">{file ? '更换文件' : '选择文件'}</span>
      <span className="file-hint" id="file-hint">
       {file ? Math.max(1, Math.ceil(file.size / 1024)) + ' KB' : 'UTF-8 · .md · 最大 128 MB'}
      </span>
     </label>

     <div className="dialog-actions">
      {file && (
       <button className="studio-ghost" type="button" disabled={busy} onClick={() => { clearUpload(); setModalNotice(null); }}>
        移除文件
       </button>
      )}
      <div className="dialog-actions-end">
       <button className="studio-secondary" type="button" disabled={busy} onClick={closeUploadModal}>取消</button>
       <button className="studio-primary" type="submit" disabled={busy || !file || Boolean(warning)}>
        {replacement ? '更新文章' : '发布文章'}
       </button>
      </div>
     </div>
    </form>
   )}
  </dialog>

  <dialog ref={archiveDialog} className="studio-dialog" aria-labelledby="archive-title">
   <h2 id="archive-title">下架文章</h2>
   <p>《{confirmation?.title}》将从前台隐藏，之后可以随时恢复发布。</p>
   <form method="dialog">
    <button className="studio-secondary" type="submit" autoFocus>取消</button>
    <button className="studio-danger" type="submit" onClick={() => { if (confirmation) void updateVisibility(confirmation); }}>确认下架</button>
   </form>
  </dialog>
 </>;
}

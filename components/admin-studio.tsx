'use client';

import { useRef, useState, type FormEvent } from 'react';
import { articlePath, displayDate, type ManagedPost } from '@/lib/content-types';

type ProfileSummary = { title: string; excerpt: string; updatedAt?: string };
 type Props = { posts: ManagedPost[]; profile: ProfileSummary; warning: string };
type View = 'posts' | 'upload' | 'about';
type Notice = { text: string; error?: boolean; href?: string; label?: string };

const pageSize = 10;
const views = { posts: '文章管理', upload: '上传发布', about: '关于页面' } as const;
const download = (id?: string) => '/api/admin/markdown?' + (id ? 'id=' + encodeURIComponent(id) : 'target=about');

async function request<T>(url: string, body?: object, method = 'POST'): Promise<T> {
 const response = await fetch(url, body ? {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
 } : { method });
 const data = await response.json().catch(() => null);
 if (!response.ok) throw new Error(data?.error ?? '请求失败，请稍后重试。');
 return data;
}

export function AdminStudio({ posts, profile, warning }: Props) {
 const [view, setView] = useState<View>('posts');
 const [inventory, setInventory] = useState(posts);
 const [about, setAbout] = useState(profile);
 const [replacement, setReplacement] = useState<ManagedPost | null>(null);
 const [file, setFile] = useState<File | null>(null);
 const [ticket, setTicket] = useState<string | null>(null);
 const [busy, setBusy] = useState(false);
 const [dragging, setDragging] = useState(false);
 const [notice, setNotice] = useState<Notice | null>(null);
 const [filter, setFilter] = useState('');
 const [visibility, setVisibility] = useState('all');
 const [order, setOrder] = useState('recent');
 const [page, setPage] = useState(1);
 const [confirmation, setConfirmation] = useState<ManagedPost | null>(null);
 const fileInput = useRef<HTMLInputElement>(null);
 const main = useRef<HTMLDivElement>(null);
 const archiveDialog = useRef<HTMLDialogElement>(null);

 const keyword = filter.trim().toLocaleLowerCase();
 const filtered = inventory.filter(post =>
  (visibility === 'all' || (visibility === 'archived') === Boolean(post.archivedAt)) &&
  (post.title.toLocaleLowerCase().includes(keyword) || post.id.includes(keyword))
 ).sort((a, b) => {
  const dateOrder = order === 'updated' ? Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
   : order === 'oldest' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date);
  return dateOrder || a.id.localeCompare(b.id);
 });
 const archivedCount = inventory.filter(post => post.archivedAt).length;
 const latest = [...inventory.map(post => post.updatedAt), about.updatedAt]
  .reduce<string | undefined>((newest, date) => date && (!newest || Date.parse(date) > Date.parse(newest)) ? date : newest, undefined);
 const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
 const currentPage = Math.min(page, pageCount);
 const target = view === 'about' ? 'about' : 'articles';

 function clearUpload() {
  setFile(null);
  setTicket(null);
  setDragging(false);
  if (fileInput.current) fileInput.current.value = '';
 }

 function navigate(next: View, post: ManagedPost | null = null) {
  clearUpload();
  setNotice(null);
  setReplacement(post);
  setView(next);
  main.current?.focus();
 }

 function select(files: FileList | null) {
  if (busy || !files?.length) return;
  const selectedFiles = Array.from(files);
  clearUpload();
  setNotice(null);
  const selected = selectedFiles[0];
  if (selectedFiles.length !== 1 || !/\.md$/i.test(selected.name)) {
   setNotice({ text: '请选择一个 .md 文件。', error: true });
  } else if (selected.size < 1 || selected.size > 32 * 1024 * 1024) {
   setNotice({ text: 'Markdown 文件须为 1 字节至 32 MB。', error: true });
  } else {
   setFile(selected);
  }
 }

 async function refreshInventory() {
  const snapshot = await request<{ posts: ManagedPost[]; profile: ProfileSummary }>('/api/admin/inventory', undefined, 'GET');
  setInventory(snapshot.posts);
  setAbout(snapshot.profile);
 }

 async function submit(event: FormEvent) {
  event.preventDefault();
  if (busy || !file || warning) return;
  setBusy(true);
  setNotice({ text: '正在上传…' });
  try {
   let current = ticket;
   if (!current) {
    const upload = await request<{ signedUrl: string; ticket: string }>('/api/admin/uploads', {
     filename: file.name, size: file.size, target, id: replacement?.id,
    });
    const response = await fetch(upload.signedUrl, {
     method: 'PUT', headers: { 'Content-Type': 'text/markdown', 'Cache-Control': 'max-age=0' }, body: file,
    });
    if (!response.ok) throw new Error('Markdown 文件上传失败，请重试。');
    current = upload.ticket;
    setTicket(current);
   }
   setNotice({ text: '正在保存…' });
   const result = await request<{ href: string; mediaCount: number }>('/api/admin/publish', { ticket: current });
   const label = target === 'about' ? '查看介绍' : '查看文章';
   const message = target === 'about' ? '介绍已更新' : replacement ? '文章已更新' : '文章已发布';
   clearUpload();
   setReplacement(null);
   try {
    await refreshInventory();
    setNotice({ text: message + (result.mediaCount ? ' · 已保存 ' + result.mediaCount + ' 张图片' : ''),
     ...(replacement?.archivedAt ? {} : { href: result.href, label }),
    });
   } catch {
    setNotice({ text: message + '，刷新页面可查看最新清单。' });
   }
  } catch (error) {
   setNotice({ text: error instanceof Error ? error.message : '保存失败，请稍后重试。', error: true });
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
  <header className="studio-header"><div className="studio-header-inner">
   <a className="studio-brand" href="/" aria-label="知世首页">知<span>世</span></a>
   <nav className="studio-nav" aria-label="站点操作">
    <a href="/">返回前台</a>
    <button type="button" onClick={logout} disabled={busy}>退出</button>
   </nav>
  </div></header>
  <main className="studio-main">
   <div className="studio-intro"><h1>内容管理</h1>
    <p className="studio-connection" data-warning={warning ? '' : undefined}>{warning || '内容数据库已连接'}</p>
   </div>
   <dl className="studio-stats">
    <div><dt>已发布</dt><dd>{inventory.length - archivedCount}</dd></div>
    <div><dt>已下架</dt><dd>{archivedCount}</dd></div>
    <div><dt>最近更新</dt><dd>{latest ? displayDate(latest.slice(0, 10)) : '—'}</dd></div>
   </dl>
   <nav className="studio-sections" aria-label="管理分区">
    {(Object.keys(views) as View[]).map(item =>
     <button key={item} type="button" aria-current={view === item ? 'page' : undefined}
      disabled={busy} onClick={() => { if (view !== item) navigate(item); }}>{views[item]}</button>
    )}
   </nav>
   <div className="studio-panel" tabIndex={-1} ref={main}>
    {notice && <div className="studio-notice" role="status" data-error={notice.error ? '' : undefined}>
     <span>{notice.text}</span>{notice.href && <a href={notice.href}>{notice.label}</a>}
    </div>}
    {view === 'posts' && <section aria-labelledby="posts-heading">
     <div className="panel-head"><h2 id="posts-heading">文章清单</h2>
      <button className="studio-primary" type="button" disabled={busy || Boolean(warning)} onClick={() => navigate('upload')}>上传新文章</button>
     </div>
     <div className="studio-filters">
      <input type="search" placeholder="搜索标题或文章标识" aria-label="搜索文章" value={filter}
       onChange={event => { setFilter(event.target.value); setPage(1); }} />
      <select aria-label="发布状态" value={visibility} onChange={event => { setVisibility(event.target.value); setPage(1); }}>
       <option value="all">全部状态</option><option value="published">已发布</option><option value="archived">已下架</option>
      </select>
      <select aria-label="文章排序" value={order} onChange={event => { setOrder(event.target.value); setPage(1); }}>
       <option value="recent">最新发布</option><option value="oldest">最早发布</option><option value="updated">最近更新</option>
      </select>
     </div>
     <ul id="post-records" role="list">
      {filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize).map(post => <li key={post.id}>
       <div className="record-details"><h3>{post.title}</h3>
        <div className="record-meta"><time dateTime={post.date.slice(0, 10)}>{displayDate(post.date.slice(0, 10))}</time>
         <span className="record-status" data-archived={post.archivedAt ? '' : undefined}>{post.archivedAt ? '已下架' : '已发布'}</span>
        </div>
       </div>
       <div className="record-actions">
        {!post.archivedAt && <a href={articlePath(post.id)}>查看</a>}
        <a href={download(post.id)} download>下载 .md</a>
        <button type="button" disabled={busy || Boolean(warning)} onClick={() => navigate('upload', post)}>更新</button>
        <button type="button" disabled={busy || Boolean(warning)} onClick={() => {
         if (post.archivedAt) { void updateVisibility(post); return; }
         setConfirmation(post);
         archiveDialog.current?.showModal();
        }}>{post.archivedAt ? '恢复发布' : '下架'}</button>
       </div>
      </li>)}
     </ul>
     {!filtered.length && <p className="studio-empty">{inventory.length ? '没有匹配的文章。' : '暂无文章。'}</p>}
     {pageCount > 1 && <nav className="studio-pagination" aria-label="文章分页">
      <button type="button" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>上一页</button>
      <span>第 {currentPage} / {pageCount} 页</span>
      <button type="button" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>下一页</button>
     </nav>}
    </section>}
    {view === 'about' && <section aria-labelledby="about-heading">
     <div className="panel-head"><h2 id="about-heading">当前介绍</h2></div>
     <div className="about-entry">
      <div className="record-details"><h3>{about.title}</h3><p>{about.excerpt}</p></div>
      <div className="record-actions"><a href="/about">查看</a><a href={download()} download>下载 .md</a></div>
     </div>
    </section>}
    {view !== 'posts' && <form className="upload-form" onSubmit={submit} aria-labelledby="upload-title">
     <div className="panel-head"><h2 id="upload-title">{target === 'about' ? '更新介绍' : replacement ? '上传替换文件' : '上传新文章'}</h2>
     {replacement && <button type="button" disabled={busy} onClick={() => navigate('posts')}>取消更新</button>}</div>
     {replacement && <p className="replacement">正在替换《{replacement.title}》{replacement.archivedAt && ' · 继续保持下架'}</p>}
     <label className="drop-zone" htmlFor="markdown-file" data-selected={file ? '' : undefined} data-dragging={dragging ? '' : undefined}
      onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={event => { event.preventDefault(); setDragging(false); select(event.dataTransfer.files); }}>
      <input ref={fileInput} id="markdown-file" type="file" accept=".md,text/markdown" aria-label="Markdown 文件"
       aria-describedby="file-hint" disabled={busy} onChange={event => select(event.target.files)} />
      <strong>{file?.name ?? '拖放 Markdown 文件'}</strong><span className="drop-action">{file ? '更换文件' : '选择文件'}</span>
      <span className="file-hint" id="file-hint">{file ? Math.ceil(file.size / 1024) + ' KB' : 'UTF-8 · .md · 最大 32 MB'}</span>
     </label>
     <div className="upload-actions">
      {file && <button type="button" disabled={busy} onClick={() => { clearUpload(); setNotice(null); }}>移除文件</button>}
      <button className="studio-primary" type="submit" disabled={busy || !file || Boolean(warning)}>
       {target === 'about' ? '更新介绍' : replacement ? '更新文章' : '发布文章'}
      </button>
     </div>
    </form>}
   </div>
  </main>
  <dialog ref={archiveDialog} className="studio-dialog" aria-labelledby="archive-title">
   <h2 id="archive-title">下架文章</h2>
   <p>《{confirmation?.title}》将从前台隐藏，之后可以恢复发布。</p>
   <form method="dialog">
    <button type="submit" autoFocus>取消</button>
    <button type="submit" className="studio-primary" onClick={() => { if (confirmation) void updateVisibility(confirmation); }}>确认下架</button>
   </form>
  </dialog>
 </>;
}

'use client';

import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { articlePath, displayDate, type ManagedPost } from '@/lib/content-types';

import { useInventory, type Snapshot } from './use-inventory';
import { StudioOverview } from './studio-overview';
import { ArticleFilters } from './article-filters';
type Props = { initial: Snapshot; warning: string };
type View = 'posts' | 'about';
type Notice = { text: string; error?: boolean; href?: string; label?: string };

import {
  searchLimit,
  sameVersion,
  compareVersions,
  maxMarkdownBytes,
  trailerAllowance,
} from '@/lib/validation.mjs';
const download = (id?: string) =>
  '/api/admin/markdown?' + (id ? 'id=' + encodeURIComponent(id) : 'target=about');

import { RevisionDownloads } from './revision-downloads';
import {
  PublicationPrompt,
  pruneReceipts,
  type PublicationOperation,
  request,
  uploadDraft,
  publicationOperation,
  type PublishResult,
} from '@/lib/studio-client';
export function AdminStudio({ initial, warning }: Props) {
  const {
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
  } = useInventory(initial);
  const [view, setView] = useState<View>('posts');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [replacement, setReplacement] = useState<ManagedPost | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [prompt, setPrompt] = useState<PublicationPrompt | null>(null);
  useEffect(pruneReceipts, []);
  const [attempt, setAttempt] = useState<{
    operation: PublicationOperation | null;
    ticket: string | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [modalNotice, setModalNotice] = useState<Notice | null>(null);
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

  function clearUpload() {
    setPrompt(null);
    setFile(null);
    setAttempt(null);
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
    setVisibility((current) => (view === 'posts' && current === next ? 'all' : next));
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
    } else if (selected.size < 1 || selected.size > maxMarkdownBytes + trailerAllowance) {
      report({ text: 'Markdown 文件须为 1 字节至 50 MiB。', error: true });
    } else {
      setFile(selected);
    }
  }

  async function submit(event: SyntheticEvent, target: 'articles' | 'about', choice?: 'resume' | 'new') {
    event.preventDefault();
    if (busy || !file || warning) return;
    const inModal = target === 'articles';
    const expectedVersion = (inModal ? replacement?.updatedAt : about.updatedAt) ?? null;
    const report = inModal ? setModalNotice : setNotice;
    setBusy(true);
    report({ text: choice === 'resume' ? '正在核对原发布结果…' : '正在上传…' });
    try {
      const operation =
        attempt?.operation ??
        (inModal && !replacement ? await publicationOperation(file, prompt, choice) : null);
      let result: PublishResult;
      if (operation?.verifyOnly) {
        result = await request<PublishResult>(
          '/api/admin/publish?verify=' + encodeURIComponent(operation.id),
          undefined,
          'GET',
        );
        if (!result.replayed) throw new Error('核对结果不完整，请刷新清单。');
      } else {
        setPrompt(null);
        // Keep an operation and its signed ticket together until the file changes.
        let current = attempt?.ticket;
        if (!current) {
          setAttempt({ operation, ticket: null });
          current = await uploadDraft(
            file,
            target,
            inModal ? replacement?.id : undefined,
            expectedVersion,
            operation?.id,
          );
          setAttempt({ operation, ticket: current });
        }
        report({ text: '正在保存…' });
        result = await request<PublishResult>('/api/admin/publish', { ticket: current });
      }
      const expectedHref = target === 'about' ? '/about' : '/articles/' + (replacement?.id ?? operation?.id);
      if (result.href !== expectedHref || (result.replayed && !operation))
        throw new Error('返回的发布目标不符，请核对清单后重试。');
      if (expectedVersion && compareVersions(result.updatedAt, expectedVersion) <= 0)
        throw new Error('返回的发布版本不符，请刷新清单核对保存结果。');
      operation?.complete();
      const label = target === 'about' ? '查看介绍' : '查看文章';
      const message = result.replayed
        ? result.archived
          ? '此前已发布，文章现已下架，未重新发布。'
          : result.edited
            ? '此前已发布，文章已有更新，已保留最新内容。'
            : '此前已发布，已核对原记录。'
        : target === 'about'
          ? '介绍已更新'
          : replacement
            ? '文章已更新'
            : '文章已发布';
      const wasArchived = result.replayed ? result.archived : Boolean(replacement?.archivedAt);
      clearUpload();
      setReplacement(null);
      setModalNotice(null);
      if (inModal) setUploadOpen(false);
      try {
        const articleId = target === 'articles' ? result.href.slice('/articles/'.length) : undefined;
        const snapshot = await refreshInventory(target === 'about', articleId);
        const saved = articleId ? snapshot.verified : snapshot.profile;
        if (!saved || (articleId && snapshot.verified?.id !== articleId)) {
          setNotice({ text: '已收到保存回执，暂时无法核对当前状态，请刷新清单。' });
          return;
        }
        if (
          !sameVersion(saved.updatedAt, result.updatedAt) ||
          saved.title !== result.title ||
          (articleId && Boolean(snapshot.verified?.archivedAt) !== wasArchived)
        ) {
          setNotice({
            text:
              articleId && snapshot.verified?.archivedAt
                ? '保存后文章已被下架，请核对最新清单。'
                : '保存后内容已再次变化，请核对最新清单。',
          });
          return;
        }
        setNotice({
          text: message + (result.mediaCount ? ' · 已保存 ' + result.mediaCount + ' 张图片' : ''),
          ...(wasArchived ? {} : { href: result.href, label }),
        });
      } catch {
        setNotice({ text: message + '，刷新页面可查看最新清单。' });
      }
    } catch (error) {
      if (error instanceof PublicationPrompt) setPrompt(error);
      if (error instanceof Error && 'code' in error && error.code === 'INVALID_TICKET')
        setAttempt((prev) => (prev ? { ...prev, ticket: null } : null));
      report({
        text:
          error instanceof TypeError
            ? '连接中断，保存结果尚未确认，请再次提交同一文件核对。'
            : error instanceof Error
              ? error.message
              : '保存失败，请稍后重试。',
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }

  async function restoreRevision(revision: number, post?: ManagedPost) {
    if (busy) return;
    const report = post ? setModalNotice : setNotice;
    setBusy(true);
    try {
      const target = post ? 'articles/' + post.id : 'about';
      const expectedVersion = post?.updatedAt ?? about.updatedAt;
      const receipt = await request<{ target: string; revision: number; updatedAt: string; title: string }>(
        '/api/admin/restore',
        { target, revision, expectedVersion },
      );
      if (
        receipt.target !== target ||
        receipt.revision !== revision ||
        !expectedVersion ||
        Date.parse(receipt.updatedAt) <= Date.parse(expectedVersion)
      )
        throw new Error('恢复结果与所选版本不符，请刷新核对。');
      clearUpload();
      setReplacement(null);
      setUploadOpen(false);
      setModalNotice(null);
      const latest = await refreshInventory(!post, post?.id).catch(() => null);
      const saved = post ? latest?.verified : latest?.profile;
      if (
        !saved ||
        (post && latest?.verified?.id !== post.id) ||
        saved.title !== receipt.title ||
        !sameVersion(saved.updatedAt, receipt.updatedAt)
      ) {
        setNotice({
          text: '已收到恢复回执，暂时无法确认最新内容，请刷新清单核对。',
          href: '/admin',
          label: '刷新清单',
        });
        return;
      }
      setNotice({ text: '已恢复历史版本' });
    } catch (error) {
      report({ text: error instanceof Error ? error.message : '恢复失败', error: true });
    } finally {
      setBusy(false);
    }
  }

  async function updateVisibility(post: ManagedPost) {
    setBusy(true);
    const archived = !post.archivedAt;
    try {
      const result = await request<{ id: string; archivedAt: string | null; updatedAt: string }>(
        '/api/admin/posts/status',
        {
          id: post.id,
          updatedAt: post.updatedAt,
          archived,
        },
      );
      if (
        result.id !== post.id ||
        Boolean(result.archivedAt) !== archived ||
        Date.parse(result.updatedAt) <= Date.parse(post.updatedAt) ||
        (archived && result.archivedAt !== result.updatedAt)
      )
        throw new Error('返回的文章或状态不符，操作结果尚未确认，请核对清单。');
      const text = archived ? '文章已下架' : '文章已恢复发布';
      const sameQuery = activeQuery.current === query;
      const delta = archived ? 1 : -1;
      const lastOnPage =
        remote &&
        visibility !== 'all' &&
        (visibility === 'archived') !== archived &&
        currentPage > 1 &&
        inventory.length === 1;
      if (sameQuery)
        setSnapshot((old) => {
          // The search may have returned to the same URL with a newer snapshot.
          const current = old.posts.find((item) => item.id === post.id);
          if (!current || !sameVersion(current.updatedAt, post.updatedAt)) return old;
          const hidden = remote && visibility !== 'all' && (visibility === 'archived') !== archived;
          return {
            ...old,
            latest: result.updatedAt,
            published: old.published - delta,
            archived: old.archived + delta,
            matches: old.matches - Number(hidden),
            posts: old.posts.flatMap((item) =>
              item.id !== post.id ? [item] : hidden ? [] : [{ ...item, ...result }],
            ),
          };
        });
      if (lastOnPage && sameQuery) setListState('loading');
      try {
        const { verified } = await refreshInventory(false, post.id);
        if (
          !verified ||
          verified.id !== post.id ||
          !sameVersion(verified.updatedAt, result.updatedAt) ||
          !sameVersion(verified.archivedAt, result.archivedAt)
        ) {
          setNotice({ text: '文章状态已在其他窗口再次变化或无法确认，请核对最新清单。', error: true });
        } else setNotice({ text });
      } catch {
        setNotice({ text: text + '，清单刷新失败，请刷新页面核对其他记录。' });
      }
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

  return (
    <>
      <header className="studio-header">
        <div className="studio-header-inner">
          <div className="studio-brand-group">
            <a className="studio-brand" href="/" aria-label="知世首页">
              知世
            </a>
            <span className="studio-badge">后台</span>
          </div>
          <nav className="studio-nav" aria-label="站点操作">
            <button className="studio-nav-link" type="button" onClick={logout} disabled={busy}>
              退出
            </button>
          </nav>
        </div>
      </header>

      <main className="studio-main">
        {capacityWarning && <p role="alert">{capacityWarning}</p>}
        <StudioOverview
          warning={warning}
          busy={busy}
          view={view}
          visibility={visibility}
          quickFilter={quickFilter}
          publishedCount={publishedCount}
          archivedCount={archivedCount}
          latest={latest}
        />
        <nav className="studio-tabs" aria-label="管理分区">
          <button
            type="button"
            aria-current={view === 'posts' ? 'page' : undefined}
            disabled={busy}
            onClick={() => {
              if (view !== 'posts') navigate('posts');
            }}
          >
            文章管理
          </button>
          <button
            type="button"
            aria-current={view === 'about' ? 'page' : undefined}
            disabled={busy}
            onClick={() => {
              if (view !== 'about') navigate('about');
            }}
          >
            关于页面
          </button>
        </nav>

        <div className="studio-panel" tabIndex={-1} ref={main}>
          {notice && (
            <div className="studio-notice" role="status" data-error={notice.error ? '' : undefined}>
              <span className="notice-dot" aria-hidden="true" />
              <span>{notice.text}</span>
              {notice.href && <a href={notice.href}>{notice.label}</a>}
            </div>
          )}

          <div className="panel-body" key={view}>
            {view === 'posts' && (
              <section aria-labelledby="posts-heading">
                <div className="panel-head">
                  <div className="panel-title-group">
                    <h2 id="posts-heading">文章清单</h2>
                    <span className="panel-count" aria-live="polite">
                      {isFiltered ? `匹配 ${matches} / ${total} 篇` : `共 ${total} 篇`}
                    </span>
                  </div>
                  <button
                    className="studio-primary"
                    type="button"
                    disabled={busy}
                    onClick={() => openUploadModal()}
                  >
                    <svg className="btn-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M8 3.25v9.5M3.25 8h9.5"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                      />
                    </svg>
                    <span>上传新文章</span>
                  </button>
                </div>

                <ArticleFilters
                  filter={filter}
                  order={order}
                  visibility={visibility}
                  setPage={setPage}
                  setFilter={setFilter}
                  setOrder={setOrder}
                  setVisibility={setVisibility}
                />
                <ul id="post-records" role="list">
                  {(remote && listState !== 'ready' ? [] : filtered).map((post, index) => (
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
                          {!post.archivedAt && (
                            <a className="action-link" href={articlePath(post.id)}>
                              查看
                            </a>
                          )}
                          <a className="action-link" href={download(post.id)} download>
                            下载 .md
                          </a>
                        </div>
                        <span className="action-divider" aria-hidden="true" />
                        <div className="action-group">
                          <button
                            className="action-edit"
                            type="button"
                            disabled={busy}
                            onClick={() => openUploadModal(post)}
                          >
                            更新
                          </button>
                          <button
                            className={post.archivedAt ? 'action-restore' : 'action-archive'}
                            type="button"
                            disabled={busy || Boolean(warning)}
                            onClick={() => {
                              if (post.archivedAt) {
                                void updateVisibility(post);
                                return;
                              }
                              setConfirmation(post);
                              archiveDialog.current?.showModal();
                            }}
                          >
                            {post.archivedAt ? '恢复发布' : '下架'}
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>

                {tooLong ? (
                  <div className="studio-empty" role="alert">
                    搜索关键词最多 {searchLimit} 个字符，请缩短后重试。
                  </div>
                ) : remote && listState !== 'ready' ? (
                  <div className="studio-empty" role="status">
                    {listState === 'loading' ? (
                      '正在读取清单…'
                    ) : (
                      <>
                        <p>清单读取失败，请重试。</p>
                        <button
                          type="button"
                          className="studio-secondary"
                          onClick={() => setReload((n) => n + 1)}
                        >
                          重新读取
                        </button>
                      </>
                    )}
                  </div>
                ) : (
                  !filtered.length && (
                    <div className="studio-empty">
                      <p>{total ? '没有匹配的文章。' : '暂无文章。'}</p>
                      {isFiltered && (
                        <button type="button" className="studio-secondary" onClick={resetFilters}>
                          重置筛选
                        </button>
                      )}
                    </div>
                  )
                )}

                {pageCount > 1 && listState === 'ready' && (
                  <nav className="studio-pagination" aria-label="文章分页">
                    <button
                      type="button"
                      disabled={currentPage === 1}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      上一页
                    </button>
                    <span>
                      第 {currentPage} / {pageCount} 页
                    </span>
                    <button
                      type="button"
                      disabled={currentPage === pageCount}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      下一页
                    </button>
                  </nav>
                )}
              </section>
            )}

            {view === 'about' && (
              <>
                <section className="about-section" aria-labelledby="about-heading">
                  <div className="panel-head">
                    <div className="panel-title-group">
                      <h2 id="about-heading">当前介绍</h2>
                      {about.updatedAt && (
                        <span className="panel-count">
                          更新于 {displayDate(about.updatedAt.slice(0, 10))}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="about-entry">
                    <div className="record-details">
                      <h3>{about.title}</h3>
                      <p>{about.excerpt}</p>
                    </div>
                    <div className="record-actions">
                      <a className="action-link" href="/about">
                        查看
                      </a>
                      <a className="action-link" href={download()} download>
                        下载 .md
                      </a>
                    </div>
                  </div>
                </section>

                <form
                  className="upload-form"
                  data-inline=""
                  onSubmit={(event) => submit(event, 'about')}
                  aria-labelledby="about-upload-title"
                >
                  <div className="panel-head">
                    <div className="panel-title-group">
                      <h2 id="about-upload-title">更新介绍</h2>
                      <RevisionDownloads
                        key={about.updatedAt}
                        url={download()}
                        busy={busy}
                        restore={restoreRevision}
                      />
                    </div>
                  </div>

                  <label
                    className="drop-zone"
                    htmlFor="markdown-file"
                    data-selected={file ? '' : undefined}
                    data-dragging={dragging ? '' : undefined}
                    data-busy={busy ? '' : undefined}
                    onDragOver={(event) => {
                      event.preventDefault();
                      if (!busy) setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(event) => {
                      event.preventDefault();
                      setDragging(false);
                      select(event.dataTransfer.files, false);
                    }}
                  >
                    <input
                      ref={fileInput}
                      id="markdown-file"
                      type="file"
                      accept=".md,text/markdown"
                      aria-label="Markdown 文件"
                      aria-describedby="file-hint"
                      disabled={busy}
                      onChange={(event) => select(event.target.files, false)}
                    />
                    <span className="file-mark" aria-hidden="true">
                      <span>.MD</span>
                    </span>
                    <strong className="drop-title">{file?.name ?? '拖放 Markdown 文件到此处'}</strong>
                    <span className="drop-action">{file ? '更换文件' : '选择文件'}</span>
                    <span className="file-hint" id="file-hint">
                      {file ? Math.max(1, Math.ceil(file.size / 1024)) + ' KB' : 'UTF-8 · .md · 最大 50 MiB'}
                    </span>
                  </label>

                  <div className="upload-actions">
                    {file && (
                      <button
                        className="studio-secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          clearUpload();
                          setNotice(null);
                        }}
                      >
                        移除文件
                      </button>
                    )}
                    <button
                      className="studio-primary"
                      type="submit"
                      disabled={busy || !file || Boolean(warning)}
                    >
                      更新介绍
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        </div>
      </main>

      <footer className="studio-footer">知世 · 内容管理台</footer>

      <dialog
        ref={uploadDialog}
        className="studio-dialog studio-upload-dialog"
        aria-labelledby="upload-modal-title"
        onCancel={(event) => {
          event.preventDefault();
          closeUploadModal();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeUploadModal();
        }}
      >
        {uploadOpen && (
          <form className="upload-modal-form" onSubmit={(event) => submit(event, 'articles')}>
            <div className="dialog-head">
              <h2 id="upload-modal-title">{replacement ? '上传替换文件' : '上传新文章'}</h2>
              <button
                type="button"
                className="dialog-close"
                aria-label="关闭"
                disabled={busy}
                onClick={closeUploadModal}
              >
                <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>

            {replacement && (
              <p className="replacement">
                正在替换《{replacement.title}》{replacement.archivedAt && ' · 继续保持下架'}
              </p>
            )}

            {replacement && (
              <RevisionDownloads
                key={replacement.id}
                url={download(replacement.id)}
                busy={busy}
                restore={(revision) => restoreRevision(revision, replacement)}
              />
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
              onDragOver={(event) => {
                event.preventDefault();
                if (!busy) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                select(event.dataTransfer.files, true);
              }}
            >
              <input
                ref={fileInput}
                id="markdown-file"
                type="file"
                accept=".md,text/markdown"
                aria-label="Markdown 文件"
                aria-describedby="file-hint"
                disabled={busy}
                onChange={(event) => select(event.target.files, true)}
              />
              <span className="file-mark" aria-hidden="true">
                <span>.MD</span>
              </span>
              <strong className="drop-title">{file?.name ?? '拖放 Markdown 文件到此处'}</strong>
              <span className="drop-action">{file ? '更换文件' : '选择文件'}</span>
              <span className="file-hint" id="file-hint">
                {file ? Math.max(1, Math.ceil(file.size / 1024)) + ' KB' : 'UTF-8 · .md · 最大 50 MiB'}
              </span>
            </label>

            {prompt ? (
              <div className="dialog-actions" style={{ flexWrap: 'wrap' }}>
                <button
                  type="button"
                  disabled={busy}
                  className="studio-secondary"
                  onClick={(event) => submit(event, 'articles', 'resume')}
                >
                  核对原发布结果
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="studio-secondary"
                  onClick={(event) => submit(event, 'articles', 'new')}
                >
                  放弃旧记录并新建
                </button>
                <button type="button" disabled={busy} className="studio-ghost" onClick={closeUploadModal}>
                  取消
                </button>
              </div>
            ) : (
              <div className="dialog-actions">
                {file && (
                  <button
                    className="studio-ghost"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      clearUpload();
                      setModalNotice(null);
                    }}
                  >
                    移除文件
                  </button>
                )}
                <div className="dialog-actions-end">
                  <button
                    className="studio-secondary"
                    type="button"
                    disabled={busy}
                    onClick={closeUploadModal}
                  >
                    取消
                  </button>
                  <button
                    className="studio-primary"
                    type="submit"
                    disabled={busy || !file || Boolean(warning)}
                  >
                    {replacement ? '更新文章' : '发布文章'}
                  </button>
                </div>
              </div>
            )}
          </form>
        )}
      </dialog>

      <dialog ref={archiveDialog} className="studio-dialog" aria-labelledby="archive-title">
        <h2 id="archive-title">下架文章</h2>
        <p>《{confirmation?.title}》将从前台隐藏，之后可以随时恢复发布。</p>
        <form method="dialog">
          <button className="studio-secondary" type="submit" autoFocus>
            取消
          </button>
          <button
            className="studio-danger"
            type="submit"
            onClick={() => {
              if (confirmation) void updateVisibility(confirmation);
            }}
          >
            确认下架
          </button>
        </form>
      </dialog>
    </>
  );
}

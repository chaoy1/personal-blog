import { PublicShell } from '@/components/public-shell';
export default function MissingArticle() {
  return (
    <PublicShell>
      <main className="reading-column" id="main-content" tabIndex={-1}>
        <article>
          <h1>未能找到文章</h1>
          <p className="article-lede">这篇文章可能已被移动或删除。</p>
          <footer className="article-end">
            <a href="/articles">← 返回全部文章</a>
          </footer>
        </article>
      </main>
    </PublicShell>
  );
}

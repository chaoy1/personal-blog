import type { Metadata } from 'next';
import { PublicShell } from '@/components/public-shell';
export const metadata: Metadata = { title: '未能找到页面' };
export default function NotFound() {
  return (
    <PublicShell>
      <main className="page-column" id="main-content" tabIndex={-1}>
        <h1>没有找到这一页</h1>
        <p className="page-intro">你访问的页面可能已被移动、重命名或暂时不可用。</p>
        <div className="about-actions">
          <a className="back-link" href="/">
            ← 返回首页
          </a>
          <a className="back-link" href="/articles">
            浏览全部文章
          </a>
        </div>
      </main>
    </PublicShell>
  );
}

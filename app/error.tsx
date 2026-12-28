'use client';
import { PublicShell } from '@/components/public-shell';
export default function ErrorPage() {
  return (
    <PublicShell>
      <main className="page-column" id="main-content" tabIndex={-1}>
        <h1>暂时无法读取内容</h1>
        <p className="page-intro">请稍后重试。如果你是站点管理员，请检查 Supabase 配置和建表脚本。</p>
        <div className="about-actions">
          {/* A failed server render needs a fresh request for the current URL. */}
          <button
            type="button"
            className="back-link back-link-button"
            onClick={() => window.location.reload()}
          >
            重新加载
          </button>
          <a className="back-link" href="/">
            返回首页
          </a>
        </div>
      </main>
    </PublicShell>
  );
}

'use client';
import { PublicShell } from '@/components/public-shell';
export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <PublicShell>
      <main className="page-column" id="main-content" tabIndex={-1}>
        <h1>暂时无法读取内容</h1>
        <p className="page-intro">请稍后重试。如果你是站点管理员，请检查 Supabase 配置和建表脚本。</p>
        <div className="about-actions">
          <button type="button" className="back-link back-link-button" onClick={reset}>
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

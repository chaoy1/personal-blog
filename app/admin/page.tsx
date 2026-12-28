import { AdminStudio } from '@/components/admin-studio';
import { LoginForm } from '@/components/admin-login';
import { authorizeRead } from '@/lib/admin-server';
import { database, inventory, profileTitle, profileIntro } from '@/lib/content';
export const dynamic = 'force-dynamic';
export const metadata = { title: '内容管理', robots: { index: false, follow: false } };
export default async function Admin() {
  const denied = await authorizeRead();
  if (denied?.status === 503) return <main role="alert">会话服务暂不可用，请稍后刷新重试。</main>;
  if (denied)
    return (
      <>
        <link rel="stylesheet" href="/styles/about.css" />
        <main className="admin-modal active">
          <div className="admin-modal-content">
            <LoginForm otpRequired={Boolean(process.env.ADMIN_TOTP_SECRET)} />
          </div>
        </main>
      </>
    );
  let warning = '',
    initial = {
      posts: [],
      profile: { title: profileTitle, excerpt: profileIntro },
      published: 0,
      archived: 0,
      page: 1,
      matches: 0,
    };
  try {
    if (!database()) warning = '请先配置 Supabase，完成后可上传并发布内容。';
    initial = await inventory();
  } catch {
    warning = '暂时无法读取 Supabase 内容，请检查环境变量和数据库迁移。';
  }
  return (
    <>
      <link rel="stylesheet" href="/styles/admin-studio.css" />
      <AdminStudio initial={initial} warning={warning} />
    </>
  );
}

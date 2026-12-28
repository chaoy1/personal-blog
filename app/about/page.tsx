import { prepareHeadings } from '@/lib/headings';
import { AboutLogin } from '@/components/admin-login';
import { PublicShell } from '@/components/public-shell';
import { legacyTitle, getProfile, profileCopy } from '@/lib/content';
export const dynamic = 'force-dynamic';
export const metadata = {
  alternates: { canonical: '/about', types: { 'application/rss+xml': '/feed.xml' } },
  title: '关于',
  description: '关于 Zhouc 和个人博客知世。',
};
export default async function About() {
  const profile = await getProfile();
  return (
    <PublicShell
      current="/about"
      stylesheet="/styles/about.css"
      footer={
        <>
          © 2024–2026 <AboutLogin otpRequired={Boolean(process.env.ADMIN_TOTP_SECRET)} />
        </>
      }
    >
      <main className="page-column" id="main-content" tabIndex={-1}>
        <h1 id="page-title">{profile.title}</h1>
        {profile.html ? (
          <div
            className="about-copy markdown-content"
            dangerouslySetInnerHTML={{
              __html: (
                await prepareHeadings(profile.html, profile.title, () =>
                  legacyTitle(null, profile.title, profile.updatedAt),
                )
              ).html,
            }}
          />
        ) : (
          <>
            <p className="page-intro">
              你好，我是 Zhouc。一个设计师，也是<span className="about-intro-phrase">开发者。</span>
            </p>
            <div className="about-banner" aria-hidden="true" />
            <div className="about-copy">
              {profileCopy.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
          </>
        )}
      </main>
    </PublicShell>
  );
}

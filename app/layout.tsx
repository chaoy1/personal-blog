import type { Metadata } from 'next';
import { siteUrl } from '@/lib/site';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: { default: '知世', template: '%s · 知世' },
  description: '知世，Zhouc 的个人随笔。',
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    siteName: '知世',
    title: '知世',
    description: '知世，Zhouc 的个人随笔。',
    images: [{ url: '/assets/riverside.jpg', width: 1440, height: 900, alt: '知世' }],
  },
  alternates: {
    types: { 'application/rss+xml': '/feed.xml' },
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <head>
        <link
          rel="preload"
          href="/assets/wenkai-core.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link rel="stylesheet" href="/styles/site-theme.css?v=5" />
      </head>
      <body>{children}</body>
    </html>
  );
}

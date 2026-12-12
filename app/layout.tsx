import type { Metadata } from 'next';
export const metadata: Metadata = { title: { default:'知世 · 最近文章',template:'%s · 知世' },description:'知世，Zhouc 的个人随笔。' };
export default function RootLayout({children}:{children:React.ReactNode}) {
 return <html lang="zh-CN"><head><link rel="preload" href="/assets/wenkai.woff2" as="font" type="font/woff2" crossOrigin="anonymous" /><link rel="stylesheet" href="/styles/site-theme.css" /></head><body>{children}</body></html>;
}

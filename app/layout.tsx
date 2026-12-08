import type { Metadata } from 'next';
export const metadata: Metadata = { title: { default:'思迹 · 最近文章',template:'%s · 思迹' },description:'思迹，Zhouc 的个人随笔。' };
export default function RootLayout({children}:{children:React.ReactNode}) {
 return <html lang="zh-CN"><head><link rel="stylesheet" href="/styles/site-theme.css" /></head><body>{children}</body></html>;
}

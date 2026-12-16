export function siteUrl() {
  const raw = process.env.NEXT_PUBLIC_SITE_URL;
  if (raw) {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol)) throw new Error('站点地址须使用 HTTP 或 HTTPS');
    return url.origin;
  }
  return process.env.VERCEL_URL ? 'https://' + process.env.VERCEL_URL : 'http://localhost:3000';
}

/** @type {import('next').NextConfig} */
const config = {
 poweredByHeader: false,
 devIndicators: false,
 async redirects() { return [
  {source:'/assets/siji-riverside.jpg',destination:'/assets/riverside.jpg',permanent:true},
  {source:'/assets/siji-wenkai.ttf',destination:'/assets/wenkai.ttf',permanent:true},
  {source:'/blog-a-refined.html',destination:'/',permanent:true},
  {source:'/articles.html',destination:'/articles',permanent:true},
  {source:'/about.html',destination:'/about',permanent:true},
  {source:'/admin.html',destination:'/admin',permanent:true},
  {source:'/article.html',has:[{type:'query',key:'post',value:'(?<slug>[a-z0-9-]+)'}],destination:'/articles/:slug',permanent:true},
  {source:'/article.html',destination:'/articles',permanent:true}
 ]; },
 async headers() { return [
  {source:'/(.*)',headers:[{key:'X-Content-Type-Options',value:'nosniff'},{key:'Referrer-Policy',value:'strict-origin-when-cross-origin'},{key:'X-Frame-Options',value:'DENY'}]},
  {source:'/assets/(.*)',headers:[{key:'Cache-Control',value:'public, max-age=86400, must-revalidate'}]},
 ]; }
};
export default config;

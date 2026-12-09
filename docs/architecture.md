# 知世代码组织

## 请求与数据

公共页面是 Next.js App Router 服务端页面。lib/content.ts 是唯一的数据库读取入口，用 server-only 隔离服务端密钥；列表查询只取标题、日期、slug 和更新时间，全文在详情页单独读取。

未配置数据库的本地环境读取 data/seed-posts.json；正式 Vercel 环境配置缺失会报错。配置数据库后绝不将内置文章重新混入数据库结果，避免已经更新的内容被默认数据覆盖。

## 发布流程

1. 管理员向 /api/admin/uploads 提交文件名、大小、类型与更新目标。服务器检查会话和 Origin，签发 Storage 上传 URL 和绑定上传参数的签名凭证。
2. 浏览器将 Markdown 直接 PUT 到私有暂存 bucket。32 MB 内容不经过 Next.js HTTP 函数入口。
3. /api/admin/publish 验证凭证，读取暂存文件并核对实际字节数，解析 frontmatter 与 Markdown。
4. 逐张下载公开 HTTP(S) 图片，校验地址、重定向、类型、大小与期限，再保存到公开媒体 bucket。图片引用与 srcset、reference Markdown 同步换成永久 URL。
5. 通过 updated_at 条件进行乐观并发控制。只有内容提交成功后才清理暂存 Markdown；已确认失败的发布清理本次新增媒体。网络导致提交状态不明时保留媒体，避免正文已经保存但图片被删。
6. 页面刷新/重新读取时从数据库加载最新内容，无需重新部署。

更新时保留旧媒体，确保以前导出的 Markdown 不失效。长时间未使用的暂存对象，以及未确认提交留下的媒体，可由管理员在 Storage 中按实际引用和时间清理；应用不自动删除未知归属的对象。

## 访问控制

会话为 HMAC 签名、8 小时有效的 HttpOnly + SameSite=Strict cookie，在 HTTPS 部署设置 Secure。ADMIN_PASSWORD 修改后旧会话和上传凭证立即失效。写接口还校验浏览器 Origin；密钥不传到客户端。登录使用 PostgreSQL 原子计数，每个来源 10 分钟最多尝试 10 次；来源通过 HMAC 散列后保存。限流数据库不可用时不放行登录。本地未配置数据库时仅使用进程内计数。

zhishi_posts 与 zhishi_profile 都启用 RLS，对 anon/authenticated 撤销表权限。公开读取由 Next.js 服务端执行，写入也只在登录后的服务端接口执行；私有暂存 Storage 仅通过短期签名授权单个文件直传。

## 视觉保持

原始颜色 token、字体、图片、页面 CSS、DOM 类名沿用。React 负责替代原先重复的事件监听和 localStorage 数据源。针对减少动态效果的可见性修复不改变正常模式的布局。

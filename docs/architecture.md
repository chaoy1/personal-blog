# 知世代码组织

## 请求与数据

公共页面是 Next.js App Router 服务端页面。lib/content.ts 集中管理数据库客户端和常用内容查询，用 server-only 隔离服务端密钥；列表查询只取标题、日期、slug 和更新时间，全文在详情页单独读取。

未配置数据库的本地环境读取 data/seed-posts.json；正式 Vercel 环境配置缺失会报错。配置数据库后绝不将内置文章重新混入数据库结果，避免已经更新的内容被默认数据覆盖。

## 发布流程

1. 管理员向 /api/admin/uploads 提交文件名、大小、类型、更新目标与编辑时的 updatedAt，并提供下载原稿自带的目标与版本。服务器检查会话、编辑版本和 Origin，签发 Storage 上传 URL 和绑定上传参数的签名凭证。
   新建文章使用浏览器生成的 UUID 作为发布标识及文章主键，上传路径另行随机生成。浏览器仅保存待确认文件的 SHA-256 摘要与 UUID，服务端通过签名凭证绑定标识。提交成功但响应丢失时，重试可按主键识别先前结果。浏览器确认成功后清除对应记录。
2. 浏览器将 Markdown 直接 PUT 到私有暂存 bucket。50 MiB 内容不经过 Next.js HTTP 函数入口。
3. /api/admin/publish 验证凭证，读取暂存文件并核对实际字节数。若文件含版本注释，服务端复核更新目标和凭证中的原稿版本，再移除注释并解析 frontmatter 与 Markdown。
4. 逐张下载公开 HTTP(S) 图片，校验地址、重定向、类型、实际图像内容、大小与期限，再保存到公开媒体 bucket。图片引用与 srcset、reference Markdown 同步换成永久 URL。
5. 通过 updated_at 条件进行乐观并发控制。只有内容提交成功后才清理暂存 Markdown；已确认失败的发布清理本次新增媒体。网络导致提交状态不明时保留媒体，避免正文已经保存但图片被删。
6. /api/admin/restore 按目标和历史记录 ID 读取快照，以当前 updated_at 为条件恢复内容，保留上下架状态。数据库触发器在同一事务中保存被替换的版本。
7. 页面刷新/重新读取时从数据库加载最新内容，无需重新部署。

更新时保留旧媒体，确保以前导出的 Markdown 不失效。长时间未使用的暂存对象，以及未确认提交留下的媒体，可由管理员在 Storage 中按实际引用和时间清理；应用不自动删除未知归属的对象。清理预览与恢复流程见[维护手册](operations.md)。

## 访问控制

会话为 HMAC 签名、8 小时有效的 HttpOnly + SameSite=Strict cookie，在 HTTPS 部署设置 Secure。ADMIN_PASSWORD 修改后旧会话和上传凭证立即失效。退出时服务端撤销对应会话并保留令牌摘要 8 小时。数据库触发器在 zhishi_audit 记录内容变更，在 zhishi_revisions 保留被替换的 Markdown、标题、日期及旧模板章节。历史记录只在后台登录后可下载。写接口还校验浏览器 Origin；密钥不传到客户端。登录使用 PostgreSQL 原子计数，每个来源 10 分钟最多尝试 10 次；来源通过 HMAC 散列后保存。限流数据库不可用时不放行登录。本地未配置数据库时仅使用进程内计数。

zhishi_posts 与 zhishi_profile 都启用 RLS，对 anon/authenticated 撤销表权限。公开读取由 Next.js 服务端执行，写入也只在登录后的服务端接口执行；私有暂存 Storage 仅通过短期签名授权单个文件直传。

## 视觉保持

原始颜色 token、字体、图片、页面 CSS、DOM 类名沿用。React 负责替代原先重复的事件监听和 localStorage 数据源。针对减少动态效果的可见性修复不改变正常模式的布局。

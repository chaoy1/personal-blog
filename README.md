# 知世 · 个人博客

知世沿用原模板的中文字体、河景图片和阅读布局，使用 **Next.js 15 / React 19 / TypeScript + Supabase PostgreSQL / Storage + Vercel**。

## 已实现

- 首页最近五篇文章；归档按年分组，每页 15 篇。
- 文章详情、插图、阅读时长、章节目录与锚点跳转。
- 关于页及原有页脚后台入口；也可直接访问 /admin。
- 管理员密码登录，可选动态验证码，独立密钥签名的 HttpOnly 会话。
- Markdown 拖放/选择上传，发布文章、原文更新、关于页更新。
- 后台分为文章管理、上传发布和关于页面。支持搜索、状态筛选、排序、分页、原稿下载和下架后恢复。搜索关键词去掉首尾空白后最多 180 个字符，超长会提示缩短。
- 正文在本地编辑后上传 Markdown。并发更新会提示冲突，上传失败时可重试。
- 外部图片归档到 Supabase Storage，正文与下载的 Markdown 使用同一永久地址。
- 原有旧 HTML 地址自动重定向到新页面；robots.txt 与 sitemap.xml。

## 本地运行

需要 Node.js 22 或更新版本。

~~~powershell
npm ci
if (!(Test-Path .env.local)) { Copy-Item .env.example .env.local }
node scripts/init-secrets.mjs
npm run dev
~~~

打开 http://localhost:3000。未填写 Supabase 配置时，本地可浏览五篇内置文章及默认介绍；不会把上传假装保存到浏览器。

要验证真实发布，按以下步骤配置自己的 Supabase 项目：

1. 在 Supabase SQL Editor 中完整运行 [supabase/schema.sql](supabase/schema.sql)，创建文章表、个人介绍表和两个 Storage bucket。
2. 填写 .env.local：

| 变量 | 用途 |
|---|---|
| SUPABASE_URL | 服务端在运行时读取的 Supabase 项目地址，优先于旧变量 NEXT_PUBLIC_SUPABASE_URL |
| SUPABASE_SERVICE_ROLE_KEY | 服务端 service_role 密钥；不得使用公开 anon key 代替 |
| NEXT_PUBLIC_SITE_URL | 正式域名，包含 https://；本地可留空 |
| ADMIN_PASSWORD | 自己设置的强管理密码 |
| ADMIN_SIGNING_KEY | 后台必填。独立生成的 32 字节随机值，用 64 个十六进制字符表示 |
| ADMIN_TOTP_SECRET | 可选。配对验证器后设置，具体步骤见[维护手册](docs/operations.md) |

3. 执行 npm run seed，将五篇初始文章导入数据库。已有同 slug 的文章保持不变；该命令可以重复执行。配置数据库后前台以数据库为准，不再合并内置文章。
4. 重启 npm run dev，打开 /admin 登录。

前台通过服务端查询数据库，因此不需要暴露 Supabase anon key。service_role 密钥只出现在服务端模块中；数据库对 anon 和 authenticated 不开放表访问，公开图片由 Storage 的 public bucket 提供。

## 部署到 Vercel

1. 把此目录中的源代码推送到自己的 GitHub 仓库。不要上传 .env.local、node_modules 或 .next。
2. 在 Vercel 中导入仓库，框架选择自动识别的 Next.js，保留默认构建命令 npm run build。
3. 在 Project Settings → Environment Variables 配置站点、数据库、管理密码与 ADMIN_SIGNING_KEY。生产和预览使用不同密钥。不要把离线归档密钥上传到 Vercel。
4. 新项目运行建表脚本和 npm run seed。已有项目先按下方说明迁移。已经改名为 zhishi 的项目按顺序补齐 20261211 容量、20261214 管理、20261214 历史版本、快照字段和 [20261218 写入回执迁移](supabase/migrations/20261218_write_receipts.sql)，然后执行 [排序、维护锁与容量告警迁移](supabase/migrations/20261219_operations.sql)、[归档元数据迁移](supabase/migrations/20261221_revision_metadata.sql) 和 [长文分页迁移](supabase/migrations/20261222_reading_pages.sql)，勿重新运行旧版改名脚本。
5. 部署后打开首页、文章和 /admin，上传一篇测试 Markdown，再刷新前台检查结果。

升级前请将独立的 ADMIN_SIGNING_KEY 存入部署平台的私密环境变量。缺少该密钥时后台会返回 503。启用动态验证码前需先在旧库运行 [TOTP 迁移](supabase/migrations/20261220_totp.sql)。已有会话与上传凭证在首次切换新签名方式后失效。

如果正式域名是在首次部署后确定的，补填 NEXT_PUBLIC_SITE_URL 后重新部署，以更新 sitemap 和 robots 中的绝对地址。Vercel 云端缺少数据库配置时会明确显示读取错误，避免误把内置样例当作上线内容。

Markdown 上传上限为 50 MiB（52,428,800 字节），由浏览器通过短期签名 URL 直接上传到私有 Storage bucket，再以很小的请求触发发布。发布及恢复函数均配置 120 秒，网络操作共享 110 秒预算；图片处理总时限为 45 秒，发布时的文件和写入请求超时为 25 秒，普通查询为 10 秒。单张外部图片最大 20 MB，每篇最多 60 张、合计 100 MB。图片越多，发布时间越长；失败时页面显示原因，可重试或重新选择文件。

同日发布按首次入库时间倒序排列，旧记录缺少创建时间时保留原标识顺序。站点地图超过 500 篇后自动分段。后台历史记录每页显示 20 条，可继续加载更早版本。已有数据库可在完成上述迁移后执行 [清理分批查询迁移](supabase/migrations/20261218_cleanup_sizes.sql)，以便清理脚本按内容大小合并查询。历史容量检查和保留建议见 [运维说明](docs/operations.md)。

### 从旧版本升级到知世

已有数据库使用 [改名迁移](supabase/migrations/20261209_rename_to_zhishi.sql)。建议在切换窗口暂停后台写入。旧部署可继续通过兼容视图读取文章和个人介绍。

1. 备份应用表，确认现有发布已完成并暂停后台写入。将下面命令的 Supabase 环境变量指向待升级的项目。
2. 运行 `node --env-file=.env.local scripts/migrate-storage.mjs copy`。脚本通过 Storage API 创建新桶、复制历史公开图片，并保留原始对象。
3. 依次执行改名迁移、[上传容量迁移](supabase/migrations/20261211_raise_markdown_limit_to_50mb.sql)、[管理功能迁移](supabase/migrations/20261214_admin.sql)、[历史版本迁移](supabase/migrations/20261214_revisions.sql)、[快照字段迁移](supabase/migrations/20261214_snapshot_fields.sql)、[写入回执迁移](supabase/migrations/20261218_write_receipts.sql)，然后执行 [排序、维护锁与容量告警迁移](supabase/migrations/20261219_operations.sql)、[归档元数据迁移](supabase/migrations/20261221_revision_metadata.sql) 和 [长文分页迁移](supabase/migrations/20261222_reading_pages.sql)。脚本保留现有行、权限和限流记录，并为后台新增 `archived_at`。已有文章仍为公开状态。
4. 运行 `node --env-file=.env.local scripts/migrate-storage.mjs preview` 检查影响范围，确认后改用 rewrite 更新原稿、HTML 和章节中的旧媒体地址。只替换已核对文件的图片引用。普通链接、代码示例、与链接共用的 Markdown 引用定义和历史快照仍可能依赖旧桶。该步骤可重复执行。
5. 切换到新部署，检查首页、归档、历史图片、上传发布及下架和恢复。管理员需重新登录，切换前未发布的暂存文件需重新上传。

旧公开桶继续提供以前分享的图片直链。旧表名的兼容视图及旧限流 RPC 仅供旧部署回退使用。确定旧部署与历史直链可以退役后，再清理兼容对象和旧桶。

## 编辑与恢复

新建文章时，如果网络中断或响应不完整导致保存结果未知，可在同一浏览器、同一站点重新提交文件名和内容均相同的原稿。文件名可能决定文章标题，因此改名后会视为另一篇新文章。后台在同一站点最多保留最近 500 条发布完成记录，每条有效期 24 小时，跨窗口重试时会核对同名同内容的文件。遇到近期已发布的文件或旧版后台遗留的同内容待确认稿时，可选择“核对原发布结果”“放弃旧记录并新建”或“取消”。核对只读取弹窗所对应的原记录，不会重新上传或新建文章。记录已变化、已过期或无法找到时，请先检查清单。放弃旧记录只解除浏览器内的重试关联，已有文章会保留。后台会核对已有发布结果，并提示文章是否已被更新或下架。更换浏览器、清除站点数据、存储写满或禁用后刷新或更改文件内容前，请先在清单核对是否已发布。

从后台下载的 .md 文件末尾有一行 zhishi-version 注释，新版含 export-v3 标识和每次下载生成的随机编号。编辑时保留这行，允许在其后追加正文。后台会移除该标记，重复或损坏的标记会被拒绝。标记字段间可换行，请勿拆分目标、时间和编号。即使后续编辑将新版标记包进代码块，后台仍会核对其来源。旧版 export-v2 标记若与代码示例无法区分，请重新下载最新稿并合并修改。文件版本过期或没有标记时，覆盖已有内容前会要求确认。更新时选错文章会被拦截。如果打开后台后其他窗口修改过同一篇文章，先刷新并核对新内容，再决定是否覆盖。

在更新文章对话框或关于页面展开“历史版本”，核对目标和日期后选择“恢复此版本”并确认。也可单独下载旧稿。更新不会改变文章的上下架状态。历史记录从执行迁移后的首次内容替换开始生成。

## Markdown 格式

~~~markdown
---
title: 我的第一篇文章
date: 2026-12-08
description: 一段简短的介绍。
---

# 我的第一篇文章

## 第一节

正文支持 **加粗**、表格、代码块、引用和图片。

![配图](https://你的图床.example/photo.jpg)
~~~

旧章节文章导出的文件通过 description 保留摘要，通过 reading_time 保留手动阅读时间（例如“6 分钟”）。删除 reading_time 后，系统会重新估算。文章与关于页面都支持指向普通标题的页内链接，同名标题按原稿出现顺序追加 -1、-2 等后缀。自动提取的页面标题不占用正文章节的编号。

目录和正文链接按去掉脚注编号的标题匹配。已有目录书签仍可用，带脚注编号的旧正文链接在没有同名标题时也能匹配。若同一篇文章里同时有 `Section[^note]` 和 `Section1`，请用 `#section` 跳到前者，`#section1` 跳到后者。旧稿如有歧义，可直接复制目录中的章节链接。

未填写标题时依次使用一级标题、其他标题、文件名。日期建议填写 YYYY-MM-DD，非法日期会提示修正，更新时省略日期可保留原日期。图片地址替换后的原稿也须在 50 MiB 以内。远程图片会先保存到 Storage，再提交正文。SVG、音视频 HTML 和脚本不会作为可执行内容发布。发布时会提示修正本地图片路径。请使用 HTTPS 图片地址，或已放在 public/ 下、以 / 开头的站内路径。普通音视频和 PDF 链接不会自动上传或检查可用性，请提前把本地文件链接换成读者能访问的网址。

## 常用命令

| 命令 | 用途 |
|---|---|
| npm run dev | 开发服务 |
| npm run typecheck | TypeScript 类型检查 |
| npm test | 认证、上传、Markdown、PostgreSQL schema 与权限测试 |
| npm run build | 生产构建 |
| npm start | 启动已构建的生产服务 |
| npm run test:e2e | 使用真实 Next.js 生产服务和本地 Supabase 接口替身测试页面及发布流程；需先构建 |
| npm run seed | 向自己的 Supabase 导入初始文章 |

首次在新机器跑浏览器测试前，执行 npx playwright install chromium。端到端测试使用 PGlite 中的 PostgreSQL 和内存对象存储，不需要云端账号；这不能替代真实 Supabase 与 Vercel 上线后的检查。

## 目录

~~~text
app/             Next.js 页面、后台接口、站点地图
components/      保留模板结构的 React 组件
lib/             数据读取、认证、Markdown 与媒体处理
public/assets/   最终版使用的插图、字体与字体许可证
public/styles/   从最终版模板迁移的样式
supabase/        PostgreSQL 建表与 Storage 配置
scripts/         初始文章导入
data/           五篇原有样例内容
tests/          单元、SQL 和端到端回归
docs/           迁移、验证与清理说明
~~~

参见 [迁移记录](docs/implementation.md)、[验证记录](docs/verification.md) 与 [清理说明](docs/cleanup.md)。

详见[维护手册](docs/operations.md)，包括存储清理、备份、恢复、容量限制与压力测试。

## 授权范围

项目按私有仓库维护，未授予代码及文章的公开再许可。第三方组件和字体沿用各自许可证，详见[字体授权](public/assets/wenkai-OFL.txt)。

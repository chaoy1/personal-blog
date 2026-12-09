# 知世 · 个人博客

知世沿用原模板的中文字体、河景图片和阅读布局，使用 **Next.js 15 / React 19 / TypeScript + Supabase PostgreSQL / Storage + Vercel**。

## 已实现

- 首页最近五篇文章；归档按年分组，每页 15 篇。
- 文章详情、插图、阅读时长、章节目录与锚点跳转。
- 关于页及原有页脚后台入口；也可直接访问 /admin。
- 管理员密码登录、退出，HttpOnly 签名会话。
- Markdown 拖放/选择上传，发布文章、原文更新、关于页更新。
- 后台分为文章管理、上传发布和关于页面。支持搜索、状态筛选、排序、分页、原稿下载和下架后恢复。
- 正文在本地编辑后上传 Markdown。并发更新会提示冲突，上传失败时可重试。
- 外部图片归档到 Supabase Storage，正文与下载的 Markdown 使用同一永久地址。
- 原有旧 HTML 地址自动重定向到新页面；robots.txt 与 sitemap.xml。

## 本地运行

需要 Node.js 22 或更新版本。

~~~powershell
npm ci
Copy-Item .env.example .env.local
npm run dev
~~~

打开 http://localhost:3000。未填写 Supabase 配置时，本地可浏览五篇内置文章及默认介绍；不会把上传假装保存到浏览器。

要验证真实发布，按以下步骤配置自己的 Supabase 项目：

1. 在 Supabase SQL Editor 中完整运行 [supabase/schema.sql](supabase/schema.sql)，创建文章表、个人介绍表和两个 Storage bucket。
2. 填写 .env.local：

| 变量 | 用途 |
|---|---|
| NEXT_PUBLIC_SUPABASE_URL | Supabase 项目 URL |
| SUPABASE_SERVICE_ROLE_KEY | 服务端 service_role 密钥；不得使用公开 anon key 代替 |
| NEXT_PUBLIC_SITE_URL | 正式域名，包含 https://；本地可留空 |
| ADMIN_PASSWORD | 自己设置的强管理密码 |

3. 执行 npm run seed，将五篇初始文章导入数据库。已有同 slug 的文章保持不变；该命令可以重复执行。配置数据库后前台以数据库为准，不再合并内置文章。
4. 重启 npm run dev，打开 /admin 登录。

前台通过服务端查询数据库，因此不需要暴露 Supabase anon key。service_role 密钥只出现在服务端模块中；数据库对 anon 和 authenticated 不开放表访问，公开图片由 Storage 的 public bucket 提供。

## 部署到 Vercel

1. 把此目录中的源代码推送到自己的 GitHub 仓库。不要上传 .env.local、node_modules 或 .next。
2. 在 Vercel 中导入仓库，框架选择自动识别的 Next.js，保留默认构建命令 npm run build。
3. 在 Project Settings → Environment Variables 设置上述四个变量，Production 和需要的 Preview 环境都要设置。
4. 新项目运行建表脚本和 npm run seed。已有项目按下面的步骤迁移后再切换部署。
5. 部署后打开首页、文章和 /admin，上传一篇测试 Markdown，再刷新前台检查结果。

如果正式域名是在首次部署后确定的，补填 NEXT_PUBLIC_SITE_URL 后重新部署，以更新 sitemap 和 robots 中的绝对地址。Vercel 云端缺少数据库配置时会明确显示读取错误，避免误把内置样例当作上线内容。

Markdown 最大 32 MB，由浏览器通过短期签名 URL 直接上传到私有 Storage bucket，再以很小的请求触发发布。发布函数最长配置 120 秒；图片处理总时限为 45 秒，每次 Supabase 请求最多等待 10 秒。单张外部图片最大 20 MB，每篇最多 60 张、合计 100 MB。图片越多，发布时间越长；失败时页面显示原因，可重试或重新选择文件。

### 从旧版本升级到知世

已有数据库使用 [改名迁移](supabase/migrations/20261209_rename_to_zhishi.sql)。建议在切换窗口暂停后台写入。旧部署可继续通过兼容视图读取文章和个人介绍。

1. 备份应用表，确认现有发布已完成并暂停后台写入。将下面命令的 Supabase 环境变量指向待升级的项目。
2. 运行 `node --env-file=.env.local scripts/migrate-storage.mjs copy`。脚本通过 Storage API 创建新桶、复制历史公开图片，并保留原始对象。
3. 执行改名迁移。脚本保留现有行、权限和限流记录，并为后台新增 `archived_at`。已有文章仍为公开状态。
4. 运行 `node --env-file=.env.local scripts/migrate-storage.mjs rewrite`，更新已保存内容内的旧站名和媒体地址。该步骤可重复执行。
5. 切换到新部署，检查首页、归档、历史图片、上传发布及下架和恢复。管理员需重新登录，切换前未发布的暂存文件需重新上传。

旧公开桶继续提供以前分享的图片直链。旧表名的兼容视图及旧限流 RPC 仅供旧部署回退使用。确定旧部署与历史直链可以退役后，再清理兼容对象和旧桶。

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

未填写标题时依次使用一级标题、其他标题、文件名；日期使用 frontmatter 的有效日期，更新文章时可保留原日期。远程图片会先保存到 Storage，再提交正文；SVG、音视频 HTML 和脚本不会作为可执行内容发布。普通音视频/PDF 链接可保留为链接。Markdown 中的本地相对图片不会从你的电脑自动上传；请使用 HTTPS 图片地址，或已放在 public/ 下的绝对路径。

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

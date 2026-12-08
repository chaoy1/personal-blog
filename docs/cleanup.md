# 文件清理说明

## 保留依据

最终模板以迁移前根目录的 blog-a-refined.html、articles.html、article.html、about.html、admin.html 及其实际引用样式和素材为准。页面已迁移至 app/ 和 components/；样式保留在 public/styles/。清理旧文件前已在项目目录之外保存完整源文件备份，并截取桌面与手机基准图。

## 已移出项目的范围

- 多方案切换用的 blog-preview.html、配套 styles.css 与旧预览测试。
- 已迁移的五个根目录 HTML 及其旧共享脚本、重复 CSS。
- 原有 server.mjs 磁盘文件服务、旧 MySQL 设计草案与过时 SITE_ARCHITECTURE.md。
- .design、artifacts/current-preview、.firecrawl、.agent-teams 中的过往截图、设计草案与临时记录。
- 根目录重复 assets/；public/assets/ 中未被最终页面使用的旧配图。
- 提取 CSS 时的临时 styles/*.ts 副本；实际样式统一为 public/styles/*.css。

## 保留内容

- 河景图、文章中的设计系统插图、霞鹜文楷字体及 OFL 许可证。
- 五篇默认文章及各自正文、章节、日期与插图信息。
- 当前生产代码、Supabase SQL、初始化脚本、环境变量示例、回归测试与文档。
- node_modules 和 .next 为当前依赖/运行构建产物，已被 .gitignore 排除。

2026 年 12 月 8 日，旧模板和冗余素材已移至项目外的备份目录。

## 备份

原始 ZIP 和验收截图保存在项目外的本机备份目录。

旧书签路径通过 Next.js redirects 保留兼容：首页、归档、关于、后台及带 post 参数的文章 HTML 地址均重定向至新路由。

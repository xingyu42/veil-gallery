# Veil Gallery

基于 [veil.ortlinde.com](https://veil.ortlinde.com) 公开 API 的图集浏览站，使用 Next.js App Router、Neon Postgres 和 Upstash Redis，适合直接部署在 Vercel。

## 做什么的

- 首页瀑布流浏览、分类筛选与无限滚动，支持暗色 / 亮色主题
- 基于 Postgres 的关键词搜索、繁简兼容与标签云（`/search`、`/tags`）
- 图集详情页瀑布流、灯箱看图与图片元数据面板（`/gallery/[id]`）
- 按热度排序的排行榜（`/popular`）
- 自建账号与互动：收藏、点赞、浏览历史及个人中心（`/me`）
- 图片经 `/api/image/[id]` 代理并由 Vercel CDN 长期缓存，减少源站回源

## 本地开发

```bash
npm install
cp .env.example .env.local
# 按需填写 DATABASE_URL 和 Upstash Redis 配置
npm run db:migrate
npm run dev
```

启动后访问 `http://localhost:3000`。

### 常用命令

```bash
npm test                     # 运行 Vitest 单测
npm run lint                 # ESLint 检查
npm run build                # 生产构建
npm run db:migrate           # 初始化 / 同步数据库表结构
npm run sync:galleries       # 同步图集目录索引
npm run sync:tags            # 同步标签表
npm run sync:enrichment      # 补全图集详情元数据
npm run admin:reset-password # 重置管理员密码
```

## 环境变量

完整注释见 [.env.example](.env.example)，常见配置如下：

- **数据库（搜索、目录索引与账号系统）**：`DATABASE_URL`（或 `POSTGRES_URL`），Vercel 挂载 Neon 集成时会自动注入。
- **Redis（限流、热度排行、会话缓存与边界共享）**：`UPSTASH_REDIS_REST_URL`、`UPSTASH_REDIS_REST_TOKEN`（兼容 `KV_REST_API_URL` / `KV_REST_API_TOKEN`）。未配置时限流和部分缓存会降级，仅适合本地试跑。
- **邮件验证与找回密码（可选）**：`RESEND_API_KEY`、`EMAIL_FROM`。
- **图片反代与限流（可选）**：`RESIN_IMAGE_PROXY_BASE_URL`、`IMAGE_PROXY_RATE_LIMIT`。若走 Resin，前缀里的 Token 按 Secret 管理并关闭访问日志；未配置则由部署节点直连源站。
- **代理与边界兜底（可选）**：自托管且前方无反代覆写转发头时设 `TRUST_PROXY=none`；手工触发 `/api/calibrate-offset?key=...` 需配置 `CRON_SECRET`；`GALLERY_START_OFFSET` 仅作极端兜底。

## 几点说明

- 上游接口限流较紧（约 100 次 / 5 分钟 / IP），缓存时间不要随意改短；日常搜索和目录浏览尽量走已同步的 Postgres 索引。
- 源站部分图集封面可能 404（通常为未上传完成），前端已做兜底占位。
- 上游内容包含成人向写真，部署与使用时请自行遵守所在地区法规。

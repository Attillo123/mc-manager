# React 默认入口切换

本次只改变前端默认入口。`/` 重定向到 `/react/`，`/login` 重定向到 `/react/login` 并保留原查询参数。Vue 页面仍可通过 `/dashboard`、`/servers` 等原历史路由打开；`/login?legacy=vue` 保留旧 Vue 登录页，用于手动回退和旧页面会话流程。

React 和 Vue 继续共用 `/api/v1` 与 `mc_manager_session` Cookie。默认 Docker Compose API 后端现由 TypeScript/Fastify 提供；本地 SQLite/Vite 开发仍由 FastAPI 提供 API。数据库及 MCSManager 连接方式不变。

## 验收

- [x] `/` 重定向到 React 首页。
- [x] `/login` 重定向到 React 登录并保留 `redirect` 参数。
- [x] `/login?legacy=vue` 可打开现有 Vue 登录页。
- [x] React 接受已迁移 Vue 历史路径的站内登录跳转，并转到对应 React 路由。
- [x] Vue 旧页面路径继续提供原 Vue 应用。
- [x] React 单测 10 项、Vue 单测 45 项、两套 TypeScript 检查和生产构建通过。
- [x] React Playwright 预览 5 项通过，7 项因本机没有 Docker/Nginx 或专用所有权夹具而跳过。
- [ ] Nginx 根入口重定向、旧 Vue 路由和静态资源浏览器合同由本 PR 的 Linux CI 验证。

回退时移除 Nginx 中 `/` 和 `/login` 两条重定向配置并重建前端镜像。API 后端和数据不需要回退。

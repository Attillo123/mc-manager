# React 1B：仪表盘页面

## 本页范围

本 PR 只将现有 Vue 仪表盘迁到 `/react/dashboard`。React 默认根入口仍为 Vue，其他未迁页面继续从 React 入口跳回 Vue。本页没有后端或数据库改动。

仪表盘继续读取现有 `/api/v1/health`、`/api/v1/nodes`、`/api/v1/servers`，沿用当前会话 Cookie。卡片的实例总数、最近运行实例数、最近连接成功节点数及 API/数据库状态与 Vue 页面一致。各请求独立处理，部分失败显示提示和重试；服务器列表成功返回空数组时才显示空状态。受保护 API 返回 401 时结束当前会话并回到登录。

快捷入口中的仪表盘、服务器列表和备份使用已迁入的 React 页面。节点、玩家、工具、图鉴等尚未迁入的页面仍链接到 Vue，并在有已选实例时保留 `server` 查询参数。

## 验收条件与结果

- [x] `/react/dashboard` 可通过现有 React 登录态打开，未登录时保留返回目标。
- [x] 成功数据下显示三个计数及后端和数据库状态。
- [x] 空服务器列表显示空状态；请求失败不伪装成零计数，并提供重试。
- [x] 未迁页面链接返回 Vue，相关实例查询参数保留。
- [x] React 前端测试通过。
- [x] React TypeScript 检查和生产构建通过。
- [x] 本地真实 FastAPI/Vue/React 浏览器回归：5 项通过、7 项按环境跳过；仪表盘登录、统计和 React/Vue 快捷链接验收通过。
- [x] `bf8a147` 的 Linux Push Verify 与 PR Verify 全部 job 通过，包含 React/Nginx 浏览器预览回归。[Push Verify 49072796428](https://github.com/Attillo123/mc-manager/actions/runs/49072796428) · [PR Verify 49072801168](https://github.com/Attillo123/mc-manager/actions/runs/49072801168)

本页完成后停止。下一页另建独立 PR，不在本变更中迁移节点、生命周期或其他管理页面。

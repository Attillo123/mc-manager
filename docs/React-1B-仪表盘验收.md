# React 页面迁移：仪表盘及管理页面

## 本页范围

PR #15 最初将 Vue 仪表盘迁到 `/react/dashboard`。按后续确认的集中迁移范围，本次继续把其余现有 Vue 管理页面集中迁入同一个 React 预览，入口仍位于 `/react/`，默认根入口仍为 Vue。本批只改 React 前端，不改后端或数据库。

仪表盘继续读取现有 `/api/v1/health`、`/api/v1/nodes`、`/api/v1/servers`，沿用当前会话 Cookie。卡片的实例总数、最近运行实例数、最近连接成功节点数及 API/数据库状态与 Vue 页面一致。各请求独立处理，部分失败显示提示和重试；服务器列表成功返回空数组时才显示空状态。受保护 API 返回 401 时结束当前会话并回到登录。

React 当前提供仪表盘、节点设置、实例列表与详情、玩家管理、管理工具、物品与效果图鉴、世界规则、白名单和备份页面。导航和页面快捷入口在支持的页面间留在 React，并保留选中的 `server` 查询参数。底层管理仍依赖现有 MCSManager 节点与 API。

## 验收条件与结果

- [x] `/react/dashboard` 可通过现有 React 登录态打开，未登录时保留返回目标。
- [x] 成功数据下显示三个计数及后端和数据库状态。
- [x] 空服务器列表显示空状态；请求失败不伪装成零计数，并提供重试。
- [x] 仪表盘、节点、实例详情、玩家、工具、图鉴、世界规则、白名单和备份可由 React 入口打开。
- [x] React 页面使用现有 FastAPI API、共享登录 Cookie，并保留管理员写入确认及 viewer 只读限制。
- [x] React 单元测试、API 类型检查和生产构建通过。
- [x] 本地浏览器预览 5 项通过，7 项因需要 Docker/Nginx 或独立模块所有权夹具而跳过；React 登录、仪表盘、详情页链接、移动导航和会话共享通过。
- [x] 原仪表盘提交 `bf8a147` 的 Linux Push Verify 与 PR Verify 全部 job 通过。[Push Verify 49072796428](https://github.com/Attillo123/mc-manager/actions/runs/49072796428) · [PR Verify 49072801168](https://github.com/Attillo123/mc-manager/actions/runs/49072801168)
- [ ] 本批管理页面代码的 Linux Verify 等本次更新推送后完成。
- [ ] 用户在本机预览体验后反馈。

代码和本记录在同一 PR 更新，避免单独提交文档触发另一轮 CI。用户本机体验后根据反馈修正；本次不切换默认入口、不合并、不部署。

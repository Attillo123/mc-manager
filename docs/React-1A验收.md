# React 阶段 1A 验收记录

2026-12-11，分支 `feat/react-preview-1a`，文档基线 `8184e5d`，文档 PR #3 已合入 main（`919cd53`）。首个实现保存提交为 `8420726`；[实现 PR #4](https://github.com/Attillo123/mc-manager/pull/4) 直接面向 main。预览操作见 [README](../README.md#react-阶段-1a-预览)。

## 已实现范围

- `/react/login`、会话恢复、退出、`/react/servers`、`/react/servers/:id` 与手动 `/status` 刷新，含加载、空态、403、其他错误和请求编号。API 使用相对 `/api/v1`、Cookie 和原有状态/错误语义，没有管理写操作。
- 使用现有主题 CSS 和导航。详情管理链接返回 Vue `/servers/:id`；玩家、工具、世界规则、白名单、备份及图鉴入口保留 `server` 查询参数。Vue 保持根入口；两边登录/退出共享同源 Cookie。
- `scripts/export_openapi.py` 直接导出现有 `app.openapi()`；固定 `openapi-typescript` 7.6.1，提交 `openapi.json` 与生成类型，`api:check` 比较实际后端再生成结果，兼容 Windows 换行。
- Vite dev/preview 均代理 API 和未迁 Vue 路由；镜像使用 Node 22 构建两套前端，Nginx `/react/` history fallback、缺失资源 404、HTML 禁缓存、资源长缓存及既有安全头。Compose 预览覆盖只绑定本机并使用独立项目卷。
- 详情首次进入一次 GET，手动刷新一次 GET，没有轮询、焦点刷新、自动重试或 StrictMode 重放；切换 ID 会中断旧请求并忽略迟到结果。现有 FastAPI 的远端查询与缓存更新行为保持原样。

## 可重复验证

本机 Windows、Python 3.12.4、Node 24.14.1；CI 固定 Node 22 / Python 3.12。

| 检查 | 结果与证据 |
| --- | --- |
| React 组件/API 回归 | 6 项通过，含深链登录、一次详情/刷新、加载/空态/权限、过期、退出失败、迟到响应、错误字段与安全 redirect |
| React 类型与生产构建 | `npm --prefix frontend-react run build` 通过 |
| OpenAPI 再生成 | `npm --prefix frontend-react run api:check` 通过；不连接数据库 |
| Vue 原回归 | 45 项通过，类型检查与生产构建通过 |
| 后端会话新增回归 | 5 项通过，同一 Cookie 角色变更/停用、缺失/过期/伪造/不存在用户；拒绝请求不能调用远端适配器 |
| 原后端全量与 Ruff | 418 项通过、1 项 PostgreSQL 专用用例跳过，Ruff 通过；本机默认 pytest 临时目录权限异常已恢复：先建 `backend/.test-tmp/` 并使用 `--basetemp=.test-tmp/react-1a-final` |
| 真实 FastAPI + Chromium | 本机 4 项通过（含 390px 导航开关及 Vue 参数）；Nginx 专用用例本机跳过。Linux Node 22 已通过，见下方 CI 证据 |
| 新 React 依赖审计 | `npm --prefix frontend-react audit --registry=https://registry.npmjs.org`：0 个漏洞 |
| 容器 / Nginx / PostgreSQL | Linux Verify 已通过镜像构建、`docker compose config --quiet`、`nginx -t`、实际 Nginx 浏览器回归；后端含 PostgreSQL 共 419 项通过，Vue 45 项通过；Windows 本机 Docker 引擎不可用 |

浏览器用例在 `frontend-react/e2e/session.spec.ts`，自动启动真实 FastAPI HTTP 服务，使用临时目录中的 SQLite 和测试账号 `preview-admin` / `preview-viewer`。仅替换 MCSManager 远端 `get_instance_detail`：一个实例返回 0 玩家/未知版本，另一个返回 `REMOTE_AUTH_FAILED`，验证 HTTP 200 缓存故障提示。未访问开发库、用户账号或真实节点。

用例逐一核对 admin/viewer 登录、直接打开详情和刷新页面、首次一次详情调用/点击一次刷新调用、viewer 原生命周期 API 403、返回列表、Vue 详情、Vue 与 React 两标签共享登录、任一前端退出后另一前端下次请求回登录、有效签名的过期 JWT、拒绝外站 redirect。另检查 390px 移动布局的菜单开关、无水平溢出和回 Vue 的 `server` 参数。Linux Nginx 模式重复上述用例，并检查两套深链 HTML、安全头、缓存、资源子路径、缺失 JS 404 和 API 请求编号；`/react` 使用相对跳转，保留外层 HTTPS 代理的来源。

[Linux CI 运行 48809259866](https://github.com/Attillo123/mc-manager/actions/runs/48809259866) 已在 `b35240d` 上完整通过：React 6 项组件测试/类型/构建/OpenAPI、Vite 模式 3 项浏览器测试、Nginx 模式 4 项浏览器测试、后端 419 项和 Vue 45 项。随后新增的移动导航用例在本机通过，并由同一 CI 路径接续；最终提交的全部检查以 [PR #4 Checks](https://github.com/Attillo123/mc-manager/pull/4/checks) 为准。最初 `ubuntu-latest` 升至 26.04 导致 Playwright 安装失败，已固定 React job 到受支持的 Ubuntu 24.04 后恢复。

Linux CI 的可复验 Nginx 路径：构建 `docker build -f frontend/Dockerfile -t mc-react-preview .`，启动 `E2E_API_PORT=8000 python frontend-react/scripts/e2e_backend.py`，使用 host 网络和 `--add-host backend:127.0.0.1` 运行镜像，再设置 `E2E_BASE_URL=http://127.0.0.1:8080` 运行 `npm --prefix frontend-react run test:e2e`。详细环境/清理命令固定在 [Verify](../.github/workflows/verify.yml)，失败保存截图与 trace。

## 证据边界与后续

远端使用可控 Panel 替身，没有真实 Minecraft/JVM、游戏节点或生产 HTTPS 联调；本次不宣称这些验收已完成。生产 Secure Cookie 属性由现有后端 HTTPS 合同测试覆盖，实际 HTTPS 反向代理部署仍需环境冒烟。Nginx CI 使用真实前端容器和宿主隔离 FastAPI/SQLite；PostgreSQL schema 与约束由独立后端 CI 验证，未冒充完整生产 Compose 栈部署。

1B 页面、管理写操作、数据库/业务 API/运行层迁移均未实施。1A 审查就绪后可以接续阶段二 `GET /api/v1/servers` 只读 Fastify 试点；详情/status GET 仍由 FastAPI 独占远端查询与缓存写入。PR #1/#2 保持原状，没有合并或部署。

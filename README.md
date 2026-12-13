# Minecraft 服务器管理面板

既有功能与验收见 [开发阶段文档](./开发阶段文档.md)。后续技术迁移按 [TypeScript + React 分阶段迁移计划](./docs/TypeScript-React迁移计划.md) 执行，文档中的迁移设计与已实现功能分别记录。

阶段 4 已新增“玩家”和“管理工具”入口。功能、接口、校验范围、版本数据导入及联调限制见 [阶段 4 使用说明](./docs/阶段4-玩家与管理工具.md)。当前工作区已导入用户的 26.3 注册表，物品/方块/效果可用，结构和群系仍待补充。

阶段 6 已接通“物品图鉴 / Buff”页面，增加同版本客户端资源补充、错误脱敏与请求编号、生产配置检查、异步 PostgreSQL 迁移和 Docker Compose 发布配置。部署、升级、数据补充与验收限制见 [阶段 6 说明](./docs/阶段6-兼容性与发布.md)。现有注册表缺少名称和图标时先显示 ID 和占位图，不影响浏览与资源选择。

阶段 5 已新增“世界规则”“白名单”“备份”。首次运行本阶段代码前，在 `backend` 执行 `python -m alembic upgrade head`，创建备份任务表。规则导入、停服 ZIP 备份、状态含义和联调步骤见 [阶段 5 使用说明](./docs/阶段5-世界规则白名单与备份.md)。世界规则需要精确版本的 `gamerules.json`；备份保存在远端实例根目录。

## 本地开发

### 后端

```powershell
cd backend
# 使用 Python 3.12 或更新版本
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e .
Copy-Item .env.example .env
New-Item -ItemType Directory -Force data
python -m alembic upgrade head
uvicorn app.main:app --reload
```

后端健康检查：`http://127.0.0.1:8000/api/v1/health`。

### 前端

```powershell
cd frontend
npm install
npm run dev
```

默认前端地址：`http://127.0.0.1:5173`。

本地访问时请保持前后端主机名一致：使用 `http://localhost:5173` 就让前端访问 `localhost:8000`，使用 `http://127.0.0.1:5173` 就让前端访问 `127.0.0.1:8000`。这是浏览器 Cookie 同站策略的要求。

生产环境使用 PostgreSQL，将 `DATABASE_URL` 设置为 `postgresql+asyncpg://...`；本地默认使用 SQLite。

忘记管理员密码时，密码不能从数据库中查看，只能在 `backend` 目录执行以下命令重置：

```powershell
python -m app.cli reset-admin-password --username admin
```

命令会隐藏输入新密码，并要求输入两次确认。

## React 分页迁移预览

默认入口现在由 `/` 和 `/login` 重定向到 React `/react/` 和 `/react/login`。React 当前提供登录、会话恢复、退出、仪表盘、节点设置、实例列表与详情、玩家管理、管理工具、物品与效果图鉴、世界规则、白名单和备份页面。旧 Vue 路由仍可通过 `/dashboard`、`/servers` 等原路径访问，便于回退和兼容。两套前端共用 `mc_manager_session` Cookie 和 `/api/v1`，管理 API 仍由 FastAPI 提供，面板节点仍依赖 MCSManager。详情 GET 会沿用后端的远端查询与缓存更新，页面不轮询，也不自动重试。页面迁移范围与验收状态见 [React 页面迁移记录](./docs/React-1B-仪表盘验收.md)，首批登录、列表、详情验收见 [React 1A 验收记录](./docs/React-1A验收.md)。

默认入口切换规则和回退路径见 [React 默认入口验收](./docs/React-默认入口验收.md)。

使用 Node 22、npm 锁文件和已启动的开发 FastAPI（`127.0.0.1:8000`）。如果需要从 React 预览打开 Vue 根入口或使用显式的返回 Vue 链接，先在独立终端启动 Vue：

```powershell
$env:VITE_API_BASE_URL='/api/v1'
npm --prefix frontend ci
npm --prefix frontend run dev -- --host 127.0.0.1
```

另开终端运行 React：

```powershell
npm --prefix frontend-react ci
npm --prefix frontend-react run dev
# http://127.0.0.1:5174/react/dashboard
```

从 React 返回 Vue 时，页面仍使用 `5174` 同源入口，例如 `http://127.0.0.1:5174/servers`；Vite 将 Vue 页面/资源代理到 `5173`，将 `/api` 原样代理到 `8000`。在这个预览模式下请统一从 `5174` 进入两套页面。也可以先执行 `npm --prefix frontend-react run build`，再执行 `npm --prefix frontend-react run preview`，使用 `http://127.0.0.1:4174/react/servers`；preview 同样具有 API/Vue 代理。后端地址不同时可设置 `API_PROXY_TARGET`。请统一使用 `127.0.0.1`，开发 HTTP 使用 development 配置。

Linux / Docker 可用时，从仓库根目录启动独立 Compose 项目，数据库卷与已有项目隔离：

```powershell
$env:POSTGRES_PASSWORD='react-preview-only'
$env:APP_SECRET_KEY='react-preview-fixture-secret-key-at-least-32'
$env:APP_ENCRYPTION_KEY=(python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())")
$env:PUBLIC_ORIGIN='http://127.0.0.1:18080'
docker compose -p mc-react-1a -f compose.yaml -f compose.react-preview.yaml config --quiet
docker compose -p mc-react-1a -f compose.yaml -f compose.react-preview.yaml up --build -d
```

访问 `http://127.0.0.1:18080/react/servers`，Vue 为同源 `/servers`。独立空库的预览管理员为 `preview-admin` / `preview-only-password`，固定测试凭据仅用于此回环开发预览。初始列表为空；请只连接测试节点。覆盖配置使用 Compose `!override`，需要 Docker Compose 2.24.4 或更新版本。结束时运行同参数的 `down`；默认保留此项目的数据库卷。生产仍按原配置使用 HTTPS 和 Secure Cookie，此覆盖文件不用于生产。

OpenAPI 类型从当前 FastAPI 导出，固定生成器版本，不需要启动后端或连接数据库；先安装后端 Python 依赖，再在 React 目录执行：

```powershell
npm --prefix frontend-react run api:generate
npm --prefix frontend-react run api:check
npm --prefix frontend-react test
npm --prefix frontend-react run build
```

真实 FastAPI 浏览器回归使用临时 SQLite、独立 admin/viewer 与远端 Panel 替身，不访问开发库或真实节点。安装 `pip install -e './backend[dev]'`、两套前端的 `npm ci` 后运行：

```powershell
cd frontend-react
npx playwright install chromium
npm run build
npm run test:e2e
```

它自动启动 `18001`（FastAPI）、`5173`（Vue）、`4174`（React preview），端口需空闲；失败截图和 trace 在 `frontend-react/test-results/`。Linux CI 还构建实际 Nginx 镜像，重复同组浏览器用例并核对历史路由、资源 404、缓存与安全头。Windows 本机没有可用 Docker 引擎时无需为此改变生产配置。

## Fastify 阶段二只读列表试点

默认 Nginx 仍将所有 `/api/` 请求发给 FastAPI。只有显式挂载 `frontend/fastify-pilot/` 配置并提供隔离的 `backend-ts` 服务时，精确 `GET /api/v1/servers`（含 query）才改由 Fastify 处理；尾斜杠、HEAD、非 GET、编码路径、详情/status、auth、用户、备份和其他路由继续到 FastAPI。移除该配置挂载并重建/重载 Nginx 即回退。Fastify 实时转发原 Cookie 到固定的内部 FastAPI `/api/v1/auth/me`，认证失败关闭；数据库账户只允许读取 `server_instances` 的列表字段。不要将试点开到生产或复用数据库 owner 凭据。

合同验证需要 Docker Engine、Python 3.12、Node 22 和 Playwright Chromium。它创建随机名称的临时 PostgreSQL 数据库和 SELECT-only 角色，执行现有 Alembic schema，在测试数据库中插入夹具并清理；`--nginx` 还构建真实前后端镜像，检查代理精确选路、React/Vue 页面及关闭试点后的 FastAPI 回退：

```sh
pip install -e './backend[dev]'
npm --prefix backend-ts ci
npm --prefix backend-ts run build
npm --prefix backend-ts test
npm --prefix frontend ci && npm --prefix frontend-react ci
cd frontend-react && npx playwright install --with-deps chromium && cd ..
npm --prefix backend-ts run test:contract -- --nginx
```

不带 `--nginx` 可只跑真实 PostgreSQL、FastAPI、Fastify 的 HTTP 合同。Windows 本机没有可用 Docker Linux 引擎时，这两个真实服务编排合同尚未在本机执行；Linux Verify 的 `fastify-readonly-pilot` job 运行完整命令。本机可分别运行 `npm --prefix backend-ts run build`、`npm --prefix backend-ts test`、现有前端测试/构建，作为不依赖容器的证据。试点仅验证列表，不迁移 schema、业务数据或其他 API。

## MCSManager 节点连接说明

面板当前连接的是 MCSManager **Panel API**。节点设置里的地址应填写 Panel 的地址，例如：

```text
http://81.70.33.81:23333
```

不要填写 Docker 默认的 Daemon 端口 `24444`。`24444` 是 Panel 连接 Daemon 时使用的节点端口，不是本项目调用的 Panel API 入口。API Key 需要在 MCSManager Panel 的 API 使用页面生成，不能使用仅用于 Daemon 节点配置的密钥。

### 实例可发现，但 Minecraft 版本未识别

Panel API 连接成功说明可以管理实例；Minecraft 版本来自实例响应的 `info.version`。官方 API 允许该字段为空，例如文档中的 `mcPingOnline=false`、`currentPlayers=-1`、`version=""`；此时面板显示“未识别”，仍可打开实例详情查看其他状态。

请确认游戏服务器已完成启动，在 MCSManager 实例控制台的功能组打开“Minecraft 状态获取”（API 中为 `config.pingConfig` 的 `ip`、`port`、`type`）。该入口仅对 Minecraft Java / MCDR 类型显示；若创建时选了通用控制台，应在“应用实例设置”里将实例类型改为实际 Minecraft 类型。查询地址与**实际游戏端口**需要能从 Daemon 所在环境访问；Docker 容器中的 `127.0.0.1` 指向该容器自身，应按实际网络选择容器名、容器地址或映射后的宿主机地址与端口。Panel 的 `23333`、Daemon 的 `24444` 不是 Minecraft 游戏查询端口。

修正查询配置后，在实例详情点击“刷新状态”，或在节点设置中重新同步实例。版本仍为空时，需要进一步核对 MCSManager 的查询结果；面板不会根据目标测试版本或服务端 JAR 文件名猜填版本号。

## TypeScript 用户认证 3A 可选预览

阶段 3D 已通过 [PR #12/#13](https://github.com/Attillo123/mc-manager/pull/13) 的旧基线合入与后续 SHA Linux Verify，提交和证据见[共享协调进度](docs/阶段3D-共享协调进度.md)。3E 当前在独立 `feat/ts-backups-3e` 分支实现，默认仍 Python，Linux 集成验收未完成，未迁真实数据或生产归档。

默认部署仍为 FastAPI。3A 的 auth/users 同批接管、独立角色、管理员工具、启动互斥与回退步骤见 [3A 交接运行手册](docs/阶段3A-交接运行手册.md)，现有 API 与 PostgreSQL schema 见 [用户认证基线](docs/阶段3A-用户认证基线.md)。代码 `c209f1b` 的 Linux Verify [48828620359](https://github.com/Attillo123/mc-manager/actions/runs/48828620359) 已通过真实 PostgreSQL/Nginx、React/Vue 和写方回退合同。不组合阶段二列表 override；3A 使用 `compose.auth-users-preview.yaml`，仅在独立测试数据库验证，生产和真实节点未部署。

## TypeScript 节点与实例 3B 可选预览

节点与实例的 3B 可选预览见 [3B 交接手册](docs/阶段3B-交接运行手册.md) 和 [路由/schema 基线](docs/阶段3B-节点与实例基线.md)。代码 d416b63 的 Linux Verify [48837023014](https://github.com/Attillo123/mc-manager/actions/runs/48837023014) 已通过真实 PostgreSQL、Panel 替身、Nginx、Vue 节点管理、React 发现和回退合同。使用 `compose.nodes-preview.yaml` 叠加 3A 隔离配置，生命周期、玩家工具和备份继续由 Python 执行；默认仍为 FastAPI，本阶段不合并或部署，生产与真实节点未验收。

## TypeScript 生命周期 3C 子片可选预览

八个有限工具/玩家写动作见 [PR #11](https://github.com/Attillo123/mc-manager/pull/11) 与 [有限指令交接](docs/阶段3C-有限指令交接.md)，基于 #10/563f960。代码 5711cfa 的 Linux Verify [48863206529](https://github.com/Attillo123/mc-manager/actions/runs/48863206529)、[48863192581](https://github.com/Attillo123/mc-manager/actions/runs/48863192581) 八项全绿，真实 PostgreSQL/Panel 替身/Nginx 差分和启用/回退各 7 个 React/Vue 浏览器用例通过。隔离预览在 3A/3B/catalog 后叠加 `compose.commands-preview.yaml`，`COMMANDS_OWNER=typescript` 同批接管 give/effect/teleport/fill 和 kick/ban/pardon/message；默认继续 FastAPI，名单 GET、locate、世界规则/白名单日志查询仍共同由 Python 执行并留到 3D，不新增任意控制台命令。

阶段 3C 的图鉴与工具选项独立切片见 [PR #10](https://github.com/Attillo123/mc-manager/pull/10) 和 [图鉴交接](docs/阶段3C-图鉴与工具选项交接.md)，基于 #9/390f998，使用 `compose.catalog-preview.yaml` 叠加 3A/3B；只接管精确版本 options 与批准 PNG，默认仍 FastAPI。玩家、结构化工具动作和共享日志查询继续 Python，不能将此切片视为剩余 3C 完成；真实服务验收进度见手册。

[PR #9](https://github.com/Attillo123/mc-manager/pull/9) 在 #8/398817e 之上接管现有 start/stop/restart/save 四个 POST 动作，保留旧 Vue 确认入口及 React 返回链接。隔离环境在 3A/3B 配置之后叠加 `compose.lifecycle-preview.yaml`，使四动作和详情缓存由同一 TS 执行方处理；默认仍为 FastAPI。备份创建和生命周期共用实例锁，start/restart 保留活动/未知备份的 `BACKUP_BUSY`，没有新任务表或通用远程命令。代码 fa8b1d7 的 Linux Verify [48842139758](https://github.com/Attillo123/mc-manager/actions/runs/48842139758) 全部通过，真实 PostgreSQL、Panel 替身、Nginx 和三种模式各 7 个 React/Vue 浏览器用例已验收；仅生命周期/完整回退步骤见 [3C 生命周期交接](docs/阶段3C-生命周期交接.md)。玩家、工具、图鉴与共享日志查询继续归 Python，生产与真实 JVM 未验收。

## TypeScript 备份任务 3E 可选预览

3E 使用 `compose.backups-preview.yaml` 叠加已经验证的 3A/3B/3C/3D 模块；唯一新增配置 `BACKUPS_OWNER=typescript` 默认仍为 Python。状态机继续存于 Alembic 已建 `backup_jobs`，并发/恢复、远端回执、安全及回退步骤见[3E 接管手册](docs/阶段3E-备份接管手册.md)。代码 SHA `67f5868eeecd12314596eb217aac508e6b262e4e` 的 Push Verify [48963928714](https://github.com/Attillo123/mc-manager/actions/runs/48963928714) 与 PR Verify [48963933931](https://github.com/Attillo123/mc-manager/actions/runs/48963933931) 全部通过，PR #14 已 ready for review 且未合并。生产数据、真实 Panel/Minecraft、EULA 和生产归档未触碰。


# Minecraft 服务器管理面板

项目开发严格按照 [开发阶段文档](./开发阶段文档.md) 进行。

新增可选的 [Go 运行时与 CLI 基础切片](./docs/Go运行时基础切片.md)，并继续提供 [单 Linux 主机原生 Java 运行时](./docs/原生Java运行时.md)：独立的认证 API 和 `mcctl native` 支持持久登记、启停、状态、增量日志、游戏控制台、玩家查询及停服备份/恢复，无需 MCSManager。原有数字 ID 的服务器接口和 CLI 玩家命令仍保留 MCSManager 兼容路径；实际 Java/JAR、版本、EULA 和部署要求见说明。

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


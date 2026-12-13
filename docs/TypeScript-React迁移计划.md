# TypeScript + React 分阶段迁移计划

本文是 mc-manager 后续技术迁移的执行入口，记录已确认的长期方向：管理前端采用 **React + TypeScript + Vite**，业务 API 分阶段迁往 **TypeScript + Fastify**，复用 PostgreSQL，ORM 拟采用 Drizzle。Minecraft 运行层的 Go / Node.js 选择独立调查。先交付本文，再按阶段实施；实现可以从本文分支接续，**不用等待文档 PR 合并或增加一轮选型审批**。

本文最初提交只交付设计；后续实现按下表和各阶段验收记录更新。阶段一 1A 已新增 React 预览，详见 [React 1A 验收记录](./React-1A验收.md)；Fastify、Drizzle 和原生运行层仍为待实现设计。没有执行数据库迁移、生产切流或部署。

## 1. 基线、证据与当前进度

核对日期：2026-12-11。启动时与 `git fetch origin main` 后，`HEAD`、`origin/main` 均为 `d7c732211e262fb3ae3b5da3ff5d17ea5149966f`。本工作树启动时无已修改或未跟踪文件；实施中继续保留其他工作区、未跟踪文件和用户导入资源。

- [PR #1](https://github.com/Attillo123/mc-manager/pull/1) 是 `feature/go-runtime-foundation → main` 的 Go 实验，核对时仍打开；[PR #2](https://github.com/Attillo123/mc-manager/pull/2) 已合入该实验分支，其合并提交为 `e3a7eab01aa3a13ec46d38579663fb50a3dacc68`，不是合入 main。本计划不合并、摘取或改写它们；其中的成果只能在阶段四另行评估，不能当作当前 main 的能力。
- 仓库及适用父目录未发现 `AGENTS.md`，按实际存在的 [README](../README.md)、[开发文档](../开发文档.md)、[原开发阶段文档](../开发阶段文档.md)、阶段 4–6 使用说明和 CI 执行约定核对。原文档的产品行为继续作为回归依据；技术演进顺序以本文为准。
- 已阅读个人开发文档 `01 · 个人项目 Git 与 PR 极简协作流程（5 分钟上手）.md`、`04 · 常用与推荐技术栈（演进活页 · 持续补充）.md`。采用短分支、小 PR、自查和 CI、Compose 交付；04 是选型参考，本文已确认使用轻量 Fastify，无需引入 NestJS、Next.js、Redis 或 BullMQ 才能开始。

| 核对项 | main 中的事实与证据 | 对迁移的约束 |
| --- | --- | --- |
| 前端 | [package.json](../frontend/package.json) 为 Vue 3 + TS + Vite，已有 npm 锁文件；[路由](../frontend/src/router/index.ts) 使用 history 模式 | 保留 `frontend/` 可构建；先新增隔离的 React 工程，延用 Node 22 与 npm，暂不同时更换包管理器 |
| API 与会话 | [main.py](../backend/app/main.py) 注册 `/api/v1`；[auth.py](../backend/app/api/auth.py)、[security.py](../backend/app/core/security.py)、[dependencies.py](../backend/app/api/dependencies.py) 提供 JWT Cookie 和实时用户查询 | 浏览器保持 Cookie 认证；无服务端 sessions / refresh_tokens 表，不能按原草案假定已存在 |
| 实例 | [servers.py](../backend/app/api/servers.py)、[响应模型](../backend/app/schemas/server.py) | 列表只读本地库；详情和 status GET 都会访问远端并提交本地状态更新，不能用 HTTP 方法判断有无写入 |
| 数据库 | [模型](../backend/app/models/__init__.py)、[Alembic](../backend/alembic/versions)、[数据库配置](../backend/app/core/database.py) | 本地默认 SQLite；Compose 为 PostgreSQL 18；迁移头是 `0003_backup_jobs`，不是一套待新建的空库 |
| 凭据 | [crypto.py](../backend/app/core/crypto.py) 使用 Fernet；[config.py](../backend/app/core/config.py) 校验生产密钥 | 保持旧密文可解密，签名密钥与加密密钥分工不能混淆 |
| 部署 | [compose.yaml](../compose.yaml)、[Nginx](../frontend/nginx.conf)、[后端 Dockerfile](../backend/Dockerfile)、[前端 Dockerfile](../frontend/Dockerfile) | 前端仅绑定宿主 `127.0.0.1:8080`，Nginx `/api/` 代理 FastAPI；后端单 worker 且启动时运行 Alembic |
| 自动化 | [Verify 工作流](../.github/workflows/verify.yml)、[后端测试](../backend/tests)、[前端测试](../frontend/tests) | 现有 CI 为 Ruff、pytest（含 PostgreSQL 服务）、Vitest、Vue 类型检查和构建；尚无 React / Fastify 合同检查 |
| 联调边界 | [阶段 4](./阶段4-玩家与管理工具.md)、[阶段 5](./阶段5-世界规则白名单与备份.md)、[阶段 6](./阶段6-兼容性与发布.md) | 既有文档仍记录部分真实节点、26.3 数据及容器验收待完成；历史测试数字不能当成本次执行结果 |

| 本迁移阶段 | 本文交付时状态 | 下一项可执行工作 |
| --- | --- | --- |
| 文档准备 | 完成设计与代码证据核对，检查结果见文档 PR | 从文档提交创建实现短分支 |
| 阶段一 React 前端 | 1A 登录、列表、详情/状态和备份，加上 PR #15 的仪表盘及管理页面迁移，均在 `/react/` 提供。当前 PR 将 `/`、`/login` 设为 React 默认入口，旧 Vue 路由保留。见 [1A 验收记录](./React-1A验收.md)、[React 页面迁移记录](./React-1B-仪表盘验收.md) 和 [默认入口验收](./React-默认入口验收.md) | PR 合并后由用户本机体验；FastAPI 后端保持默认，TypeScript API 和运行层不随本次切换 |
| 阶段二 Fastify 试点 | PR #5、#6 已合入；`main` 的 `113751eabbfc2fcc08a9eb441fc0498b032f5837` 在 Linux Verify [48819514573](https://github.com/Attillo123/mc-manager/actions/runs/48819514573) 全部通过，含隔离 PostgreSQL、真实 FastAPI/Fastify、Nginx 精确选路、React/Vue 与回退合同；本机 Docker Linux 引擎不可用 | 阶段三 3A 在独立分支实施；生产切流与真实 Minecraft 部署未执行 |
| 阶段三业务 API | 3A/3B 的 PR #7/#8、3C PR #9/#10/#11 已验收；3D PR #12/#13 已合入 `feat/ts-commands-3c`，详见 [共享协调记录](./阶段3D-共享协调进度.md) | 3A–3D 代码已在堆叠功能基线；本分支 3E 接管现有 backup_jobs 任务与恢复，独立短 PR，仍由 Alembic 管 DDL |
| 阶段四运行层决策 | 待实测，语言未决定 | 独立记录 Go / Node.js 对照实验，不作为前三阶段前置条件 |

每个实现 PR 更新此表及对应验收记录，写清“代码已实现 / 自动化已通过 / 真实环境已验证 / 未验证项”。小切片先交付，后续阶段按依赖接续；这是执行和回归清单，无需为每个条目另设人工审批。

## 2. 全程保持的兼容边界

1. 浏览器、未来 CLI / MCP / ACP 都通过共同管理 API 接入。浏览器不直接调用 MCSManager，不取得节点 Key；命令行和智能体也不能绕过管理 API 直连数据库或 JVM。CLI / MCP / ACP 目前是接入边界设计，main 尚无相应适配器，令牌扩展届时单独设计。
2. 外部契约保持 `/api/v1` 的 URL、HTTP 方法、状态码、字段命名和可空性。用现有 FastAPI OpenAPI 生成 TS 类型并固定快照；[前端 api.ts](../frontend/src/services/api.ts) 是行为参考，不能仅复制手写接口后认定合同一致。
3. 原有 `admin` / `viewer` 规则以服务端依赖为准：实例列表两者均可读，`/users` 列表要求管理员；多数管理写入要求管理员，登录和退出有各自规则。逐接口核对，不能将“所有 GET 可给 viewer”或“所有 POST 必须 admin”作为替代实现。
4. 保留 MCSManager **Panel API** 路径和现有适配器行为，使用 daemon ID + instance ID 定位实例；不因新增运行层或语言选择而撤掉已有节点。
5. 外部写操作不做影子双发、超时自动重试或两个服务同时调度。观察到超时 / 中断时，沿用“操作可能已发送，先核对结果”的反馈。

## 3. 阶段一：React + TypeScript + Vite 前端切片

### 3.1 实现入口与交付顺序

首个实现 PR 建议新增独立 `frontend-react/`（拟议），包含 React、TS、Vite、路由、API 层与必要组件测试；保留现有 `frontend/` 和 FastAPI。优先复用现有布局、状态文案及 CSS 的适用部分，避免将 UI 重设计和后端迁移混在首片中。

| 次序 | 页面 / 功能 | 调用现有 API | 完成表现 |
| --- | --- | --- | --- |
| 1A-1 | `/react/login`、登录恢复和退出 | `POST /auth/login`、`GET /auth/me`、`POST /auth/logout`，均加 `/api/v1` | 登录成功跳转原请求的应用内路径；无合法目标时到 React 实例列表；过期可重新登录 |
| 1A-2 | `/react/servers` | `GET /servers` | 空列表、加载、错误、按现有数据展示名称/版本/状态、进入详情 |
| 1A-3 | `/react/servers/:id` 和刷新 | `GET /servers/{id}`；可使用同响应的 `GET /servers/{id}/status` 刷新 | 展示节点、daemon/instance ID、版本、人数、磁盘、状态及远端失败提示；首片只迁读取 |

详情中启动 / 停止 / 重启 / 保存等管理动作先提供回到原 Vue 详情的明确链接。首片不必迁这些动作即可验收；后续迁入时保留管理员权限、确认、处理中防重复点击以及超时后的结果核对。列表中的“管理节点”及其他未迁页面也用普通链接整页进入 Vue，保留 `server` 查询参数；不能把未实现的 React 路由伪装为可用功能。

### 3.2 API 类型与会话兼容

- 现有 FastAPI 默认 OpenAPI 是后端直连的 `http://127.0.0.1:8000/openapi.json`（不是 `/api/v1/openapi.json`）；当前 Nginx 仅代理 `/api/`，不会将 `/openapi.json` 转给后端。开发时从后端导出，或直接在 Python 中 `app.openapi()` 导出到临时文件；首个实现 PR 增加生成脚本、版本快照及固定版本类型生成器。
- API 客户端使用相对 `/api/v1`，同源发送 Cookie（fetch 显式 `credentials: 'include'` 或等价配置），不把 JWT 存进 localStorage。生成类型不替代运行期错误、可空字段与权限处理。
- 现有 Cookie 名 `mc_manager_session`，JWT 为 HS256，`sub=username`、`exp`；默认有效期 480 分钟，可配置 1–1440 分钟。Cookie 为 HttpOnly、SameSite=Lax、默认 Path=/、无 Domain；production 强制 Secure。React 不改登录载荷 `{username,password}`、响应 `{user:{id,username,role,is_active}}`、`/me` 的直接用户对象和退出的 204 空响应。
- 登录恢复与受保护路由调用 `/auth/me`，服务端仍按数据库检查用户是否存在、停用及角色；401 清理客户端会话状态并跳登录，403 显示权限不足。登录后 redirect 仅接受本站应用内路径，拒绝 `//host`、外站 URL 与循环跳转。
- 现有退出只清除浏览器 Cookie，没有令牌撤销表；跨 Vue / React 的下次请求应体现退出，不能承诺已复制 JWT 即时失效。停用账号与改角色应在下一次受保护请求生效。
- 沿用 [统一错误](../backend/app/core/http_errors.py) 的 `code/message/request_id/detail` 与 `X-Request-ID`；OpenAPI 未必完整描述中间件错误，须用行为测试补齐。保留安全提示和脱敏，不在错误中反射密码、Cookie 或 Key。

### 3.3 本地预览与现有 Nginx 同源预览

原系统与已实现的 1A 预览命令见 [README](../README.md#react-阶段-1a-预览)；以下保留设计约束，实际验证结果见 [验收记录](./React-1A验收.md)：

1. 按 README 启动 FastAPI 于 `127.0.0.1:8000`，使用隔离开发库 / 测试节点。现有 Vue `npm run dev` 使用 5173；React Vite 拟使用 5174、`base: '/react/'`，路由 basename 同步为 `/react`，`/api` dev proxy 指向 8000，不重写路径。先固定使用 `127.0.0.1`，避免与 localhost 混用导致 Cookie 问题。
2. React 工程具备 `npm ci`、`npm run dev -- --host 127.0.0.1`、`npm test`、`npm run build`、`npm run preview -- --host 127.0.0.1`。dev 入口为 `http://127.0.0.1:5174/react/servers`；`vite preview` 默认端口与 dev 不同，也不天然带 API 代理，应在实现 PR 明确配置 preview proxy 或通过下述 Nginx 预览。
3. 扩展现有前端镜像构建，将 Vue dist 保持在根目录，React dist 放在 `/usr/share/nginx/html/react/`。在 [Nginx](../frontend/nginx.conf) 增加 `/react` 到 `/react/` 跳转、`/react/assets/` 静态文件（缺失返回 404）和 `/react/` history fallback 到 `/react/index.html`；保留根目录 Vue fallback、现有安全头、HTML 禁缓存和有哈希静态资源缓存规则。
4. 两个前端共同使用现有 `/api/ → backend:8000`，不新增公网 API 端口。隔离预览环境仍仅将 Nginx 绑定到本机端口；生产配置需要通过已有 HTTPS 代理带正确 Host 与 `X-Forwarded-Proto` 访问，否则 Secure Cookie 不会工作。开发 HTTP 使用 development 配置，不能关闭 production 的 Secure 校验来预览。
5. Nginx 集成后在隔离 Compose 项目构建并预览（使用独立数据库卷、测试凭据和空闲回环端口），验证 `/react/servers/1` 深链接刷新、静态资源 404、Vue `/servers/1`、两边登录/退出和 `/api/v1/auth/me`；预览实际数据操作范围写入实现 PR。`docker compose config --quiet`、镜像构建与 `nginx -t` 分别记录结果，不把 Vite 可打开当作代理验收。

### 3.4 原行为与权限验收

| 场景 | React 与原服务需要保持的行为 | 验证方法 |
| --- | --- | --- |
| 未登录 / JWT 无效或过期 | 列表、详情返回 401，页面转登录并保留安全 redirect | API 合同用例 + 浏览器直接进入深链接 |
| admin / viewer | 均能读取三页切片；viewer 即使绕过按钮直接调用原生命周期 API 也为 403 | 使用固定测试账号；拒绝用例检查远端适配器没有被调用 |
| 停用账号 / 角色变更 | 下一次请求重新读取实际用户，不信任浏览器缓存角色 | 测试库修改后重放同一 Cookie |
| Vue 与 React 切换 | 共享同源会话；任一前端退出后另一前端下次请求转登录 | 同源两标签页与页面跳转 |
| 来源保护 | 带非允许 Origin 的写请求为 403 / `ORIGIN_NOT_ALLOWED`；允许来源保持原行为 | 复用现有后端安全测试；生产 HTTPS Cookie 冒烟 |
| 正常 / 缺少远端版本 | `reported_version` 为空显示“未识别”，不猜测 26.3；人数 0 是 0，null / 负数为不可用 | 固定 API 响应和组件测试 |
| MCSManager 不可达 / 错 Key / 超时 | 详情可能仍为 **200**，携带本地缓存和 `remote_error_code/message`；节点停用为 503、实例不存在为 404 | 以 [详情测试](../backend/tests/test_server_detail.py) 和故障替身为依据，不把所有故障都改成 502 |
| 刷新 / 快速切换实例 | 数据对应当前 ID，迟到响应不覆盖新实例；不产生重复写操作 | 组件测试 + 浏览器导航 |

适当扩展现有 CI 覆盖新 React 类型检查、组件测试和构建；保留 Vue 与后端检查。针对身份、路由、空态、远端错误这些迁移风险补测试，不为简单文案逐条建测试。

### 3.5 逐页迁移与切回 Vue

- **1A 首个完成定义**：登录、列表、详情/状态三页在 `/react/` 可预览；OpenAPI 类型可重复生成；上述权限、会话与故障验收有记录；Nginx 同源和深链接通过；能从任一已迁页面返回 Vue。交付此里程碑后可开始阶段二试点，Vue 仍承担其他页面。
- **1B 后续页面顺序**：仪表盘与实例生命周期 → 节点与同步 → 玩家 / 工具 → 图鉴 / Buff → 世界规则 / 白名单 → 备份。用户管理先核对现有实际入口，不能把原文档中建议的 `UsersView.vue` 当作已存在页面。每页独立 PR，复用对应后端、Vue 测试和阶段 4–6 的验收范围，逐页更新已迁 / 未迁链接表。
- **每页完成定义**：原有可用功能和参数校验、角色差异、错误提示、查询参数、实例切换及长任务状态一致；新增 React 测试和生产构建通过；未实现功能仍有 Vue 入口。1B 全部完成并做整体回归后，才将 React 构建 base 改为 `/` 并替换根入口。
- **页面回退**：预览期停止使用 `/react/`，直接访问原 Vue `/login`、`/servers`、`/servers/{id}`；失效 React 链接不影响 Vue。代理配置有误时恢复原 Nginx 配置并校验后 reload。
- **发布回退**：保留前一 Vue 前端镜像、Nginx 配置及资源版本；根入口切换后若异常，将前端镜像和配置切回已记录版本。阶段一无后端 / schema 变更，回退前端不回滚数据库；Cookie、`/api/v1` 和 FastAPI 保持兼容。确认恢复登录、列表和详情后结束回退。

## 4. 阶段二：Fastify 试迁一个真实只读接口

### 4.1 选择 `GET /api/v1/servers`

这是实例列表页面的真实业务读取：[list_servers](../backend/app/api/servers.py) 认证后查询 `server_instances`，仅按 `name` 排序，不调用 MCSManager、不解密凭据、不写入数据库。相比纯健康检查，它可以验证 Cookie 鉴权、PostgreSQL、业务 DTO 和 React 消费端；相比详情 / 状态，它没有远端调用与缓存写入风险。

不选 `/servers/{id}`、`/status` 作为首试；备份任务查询会 reconcile 并写库，玩家、世界规则、白名单的部分读取还会发查询命令或读取日志，也不作为可任意镜像的只读请求。

| 合同部分 | 必须保持 |
| --- | --- |
| 成功状态与顶层 | HTTP 200，JSON 数组，空数据是 `[]`，没有分页包装 |
| 每项字段 | `id`、`node_id` 为整数；`remote_daemon_id`、`remote_instance_id`、`name` 为字符串；`instance_type`、`reported_version`、`last_status` 为字符串或 null，保留 snake_case 与 null 字段 |
| 排序与范围 | 在同一 PostgreSQL 排序规则下 `ORDER BY name`；同名行当前没有次序保证，比较时按同名组核对集合，不擅自增加分页、过滤禁用节点或改变所有已认证用户可见范围 |
| 身份与错误 | admin / viewer 都可读；缺 Cookie、签名错误、过期、用户不存在 / 停用均 401；沿用相应 code/message/detail、请求编号头和 no-store 语义 |
| 信息边界 | 不返回 node Key、密文、用户密码或内部数据库字段；不得用 `SELECT *` 的结果直接序列化 |

### 4.2 试点结构、鉴权与切流

1. 新增隔离 `backend-ts/`（拟议）与 Fastify 服务、DTO、配置和合同测试。数据库连接复用现有 PostgreSQL，TS 试点使用仅能 SELECT 所需表的账户，禁止 DDL / DML；可以先用 Drizzle 声明只读表映射，阶段二没有 schema 迁移。若现有部署实际仍在 SQLite，先用隔离 PostgreSQL 副本验证，继续由 Python 服务实际部署，旧数据迁移按阶段三执行，不能用切数据库 URL 代替搬迁。
2. 试点期不复制密码和登录实现：Fastify 在服务内部把请求 Cookie 转发给固定配置的 FastAPI `/api/v1/auth/me`，由旧服务检查 JWT 与用户状态；不缓存认证结果，不信任客户端 `X-User` / `X-Role`。认证成功才查列表，401 沿用旧错误；认证服务超时 / 不可用应封闭失败并返回脱敏 503，不能当成空列表或绕过认证。Fastify 只在内部网络监听，对外仍经过 Nginx。
3. 请求编号由试点入口生成并保持头 / body 一致；转换旧鉴权错误时保留 code/message/detail，替换为本次编号，避免上下游编号混淆。脱敏日志可关联内部编号，不记录 Cookie。新服务基础健康检查可用于编排，但它不是业务试迁的完成证据。
4. 在隔离预览环境为 **精确列表路径及 GET 方法** 配置 Fastify 路由；所有详情、状态、auth、nodes 和写操作仍到 FastAPI。Nginx 规则应测试有无尾斜杠（沿用旧服务重定向）、查询参数和非 GET 方法行为，避免前缀匹配吞掉 `/servers/{id}`。尚未覆盖的请求继续交给旧服务。
5. 固定数据集上先分别请求 Python / TS 并比较，必要时只对该已确认无副作用的列表做采样比较。错误率、认证延迟、列表差异和数据库写入为零都有记录后，在预览入口切精确路由，再按同样配置用于后续发布；不存在默默降级成未鉴权查询的路径。

### 4.3 可重复合同验证与回退

实现 PR 增加一个明确可运行的合同命令（拟用 `backend-ts` 的 `npm run test:contract`），启动临时 PostgreSQL、旧 FastAPI 和新 Fastify，使用固定 seed 与相同 Cookie 分别请求两个实现。测试依赖的服务由脚本或测试 Compose 一次拉起，退出清理专用数据；不得把生产库或真实节点作为测试夹具。

合同至少覆盖空库、多节点、重复名称、中文名称、null 版本/状态、daemon ID、禁用节点仍在列表的现状、admin/viewer、缺失/过期/伪造 Cookie、停用/删除用户、运行中改角色。精确比较状态码、字段和值、同名组以外的排序、错误 code/message/detail、Content-Type、Cache-Control、X-Request-ID 的格式及一致性；仅归一化随机请求编号，不忽略权限错误或空字段差异。增加鉴权服务中断用例，明确它是新增链路的 503 行为。断言 TS 只读账户无法写库，试点请求前后业务表数据不变。

**完成定义**：上述合同在本地和 CI 可重复通过，React 实例列表对两个实现均可用；旧 FastAPI 与 Vue 测试保持通过；精确代理规则及回退都演练过；写入为零且未迁接口未误切。记录所用数据、命令、提交及未验证项后进入阶段三，不另等人工选型批准。

**回退**：将该列表路径恢复转到 FastAPI，保留 Cookie、旧进程和同一数据库；重验 admin/viewer 列表、未登录 401 与详情未受影响。该阶段无 DDL、无业务写入，不需要数据恢复；Fastify 可停止，不能让 Nginx 故障重试机制把后续写请求自动发给两个上游。

## 5. 阶段三：按业务模块接管 TypeScript API

### 5.1 模块次序与单一写入归属

先列出路由及其隐藏副作用，再按模块整体转移。下表是接管顺序，**“迁完”同时包括对应读取、写入、内部任务和恢复逻辑**。每个 PR 在此表补上路由、读写表、实际负责人服务、切换提交及回退版本；每个实体 / 操作在一个时刻只有一个写入方。

| 次序 | 模块 | 切换前 → 切换后写入归属 | 主要兼容点 |
| --- | --- | --- | --- |
| 3A | 用户、登录和权限 | Python → TS，切换时 auth 与 users 同批路由 | 原 Cookie/JWT/Argon2id、实时停用与角色检查、管理员初始化与重置密码工具；随后停止阶段二鉴权转发 |
| 3B | 节点与实例发现 / 详情状态 | 默认 Python；可选 NODES_OWNER=typescript 时节点、同步和详情缓存归 TS，Python 生命周期操作后的刷新同样委托 TS；模块锁与节点共享/独占锁防止跨模块双写/删除竞争 | PR #8、代码 d416b63、Verify 48837023014 已验收 Fernet、前缀/分页、联合键、同步重复/竞争/整批回滚、缓存与远端错误、节点删除级联及 BACKUP_BUSY；详见 5.6 |
| 3C | 生命周期、玩家、结构化工具、版本图鉴 | 默认 Python；独立可选预览分别由 LIFECYCLE_OWNER 接管四生命周期、CATALOG_OWNER 接管 options/PNG、COMMANDS_OWNER 接管八工具/玩家动作，均保持同组单一执行方 | PR #9/#10/#11 见 5.7–5.8；备份实例锁与 BACKUP_BUSY、有限 Panel 命令、精确版本/PNG、旧 Vue 和回退已验收；玩家 GET/locate 与 3D 共享日志窗口仍统一 Python |
| 3D | 世界规则、白名单及玩家 GET/locate | PR #12 以旧 head 58df3fd 合入，合并后修正经 PR #13 合入 f1721f3；共享组验收完成 | 84f94f5 完整 Verify 48922153715 与 #13 post-merge Verify 均五项全绿，具体代码覆盖和时间线见[共享协调记录](./阶段3D-共享协调进度.md) |
| 3E | 备份与任务恢复 | 已完成代码验收，PR #14 `feat/ts-backups-3e`，SHA `67f5868eeecd12314596eb217aac508e6b262e4e`；默认 `BACKUPS_OWNER=python` | Push Verify [48963928714](https://github.com/Attillo123/mc-manager/actions/runs/48963928714) 与 PR Verify [48963933931](https://github.com/Attillo123/mc-manager/actions/runs/48963933931) 各 6 个 job 全绿。临时 PostgreSQL、Panel、FastAPI/Fastify、Nginx、React/Vue、回退、未知状态与单次外部动作合同见[3E 接管手册](./阶段3E-备份接管手册.md)；生产、真实 Panel/JVM 与旧库漂移未验收 |

跨模块共享的保护先做好再切换：例如 3C 生命周期接管后，仍必须查询 Python 负责的 `backup_jobs.active_server_id`，保持 start/restart 的 `BACKUP_BUSY`；节点删除不能与执行中任务互相破坏。转移共享写路径时扩大到同一小批路由，或暂时转发给旧负责人，不能让两个 ORM 同时更新同一实例状态。

旧 Python 单 worker 与进程内控制台查询锁、备份任务仍有效。依赖同一日志窗口的玩家 / gamerule / whitelist 查询在迁移期间使用同一执行方；拆分前须把协调放到共同执行边界，不能因服务增多而假定锁已跨进程。BullMQ / Redis 只是未来可评估项，不是已存在能力或本阶段开工依赖。

### 5.2 PostgreSQL 与 Drizzle 的 schema 基线

生产继续使用现有 PostgreSQL 数据，禁止为了 ORM 重新建业务表。Drizzle 先映射实际 schema 和 SQL 行为；不直接对共享数据库运行自动 `push`。以如下三方核对建立基线：

1. 从空的临时 PostgreSQL 18 执行现有 Alembic 到 `0003_backup_jobs`，保存脱敏 `pg_dump --schema-only`；与实际旧库副本及 SQLAlchemy 模型比较，差异逐项解释。保留原 Alembic 历史，不能只依据模型重建迁移。
2. 核对表、主键及序列、外键/级联、唯一约束、可空性、默认值、索引、时区、JSON 和枚举。特别保留 PostgreSQL `user_role`，避免重复 `CREATE TYPE`；核对 `uq_server_daemon_instance(node_id, remote_daemon_id, remote_instance_id)`、`backup_jobs.active_server_id` 可空且唯一。`0002` 的 daemon 默认值及模型/实际 DDL 差异也要记录。
3. 由实际 introspection 生成/校正 Drizzle 映射，确认整数主键继续使用既有序列；复制旧 ID 后检查下一次插入不会冲突。验证 ORM 读取 null、JSON 目录数组、带时区时间、服务端默认与 SQLAlchemy 的应用层 `updated_at` 更新行为，不能假设换 ORM 会自动等价。
4. 当前四张业务表为 `users`、`mcsm_nodes`、`server_instances`、`backup_jobs`，版本资源仍在 `backend/app/data/minecraft`，不是数据库里的 `version_data` 表；用户创建时间等旧值不能被重新初始化。

**并行期只有一个数据库迁移负责人**：由当前实施者维护一份迁移顺序和发布记录，开始时仍由 Alembic 运行 DDL，Drizzle 只映射。需要新字段时用兼容旧服务的扩展迁移，记录“编号 / 实施者 / 兼容范围 / 回退办法”。这是一项执行责任，不是新增审批人或等待队列。

当 TS 数据访问稳定、全部所需映射验收后，安排一次明确的迁移工具交接：对照 schema 基线，Drizzle 以“已存在”状态登记旧 schema（不重放建表），在临时库验证新建与从旧库升级两条路径；同一版本停掉 [旧 Docker 启动自动 Alembic](../backend/Dockerfile) 或改为只检查预期版本，由唯一迁移入口执行后续 DDL。交接前后都不能让 Alembic 与 Drizzle 在容器启动时各自迁移。是否最终交接不妨碍先使用 Drizzle 做业务读写。

### 5.3 旧数据、密码、凭据、任务与错误码

| 对象 | 保留与迁移办法 | 可重复的验证 |
| --- | --- | --- |
| 旧 PostgreSQL 数据 | 原库就地演进，保留 ID、关联、时间、记录数与业务值；兼容窗口先只增加字段，清理/改名放到最后 | 脱敏副本中比较记录数、外键、关键字段摘要、序列后续插入与旧程序回读 |
| 仍在 SQLite 的安装 | 当前没有跨库搬迁工具；另做一次显式导出→转换→导入 PostgreSQL，冻结写入后备份，保留主外键/哈希/密文/任务与时间 | 干跑报告、逐表比较、登录与节点解密验证通过后才改连接；失败切回完整旧库，不能把新空库当迁移成功 |
| Cookie / JWT | 沿用 `mc_manager_session`、HS256、`sub=username`、`exp` 及 Cookie 属性与同一签名密钥；不额外要求旧 JWT 尚未携带的 issuer/audience | Python 签发 TS 验证、TS 签发 Python 验证；过期、伪造、停用、角色变更和退出的相同行为 |
| 密码哈希 | 保留现有 Argon2id PHC 字符串和参数，Node 验证库用旧测试哈希验证；不要批量重置密码或保存明文 | 固定非真实密码向量互验；重置、新建、错误密码及异常哈希返回脱敏错误；若升级参数仅在成功登录后渐进重哈希，仍须旧服务可验证 |
| 节点 API Key | 保留 `api_key_encrypted` 与原 Fernet 格式、`APP_ENCRYPTION_KEY`；未设独立密钥的旧安装，保留由旧 `APP_SECRET_KEY` 做 SHA256 再 URL-safe Base64 的等效 Fernet 密钥 | 独立测试密钥/密文做 Python ↔ Node 互验，篡改拒绝；未实现等价解密前保留 Python 节点调用责任，不输出明文到日志或前端 |
| 备份记录 / 任务 | 保留请求 ID、archive、directories、deadline/finished_at、全部状态与互斥字段；ZIP 在远端实例目录，不是 PostgreSQL 内文件 | 重复请求相同 ID 返回原任务；载荷冲突 `BACKUP_REQUEST_CONFLICT`；并发任务 `BACKUP_BUSY`；成功、失败、超时、中断/未知、远端归档核对均有用例 |
| HTTP / 远端错误 | 保留状态码及 `code/message/request_id/detail`，422 不回显 input/ctx；校验错误 Pydantic 与 Fastify 格式需专门适配 | 固定合同响应覆盖 HTTP_401/403/404、ORIGIN_NOT_ALLOWED、INTERNAL_ERROR、REMOTE_*、BACKUP_*、INVALID_BACKUP_TARGET 等实际路径；逐步从现有代码提取完整清单，不凭此示例当全集 |

备份接管时先暂停新备份创建，让旧服务运行中任务完成或明确归入 unknown，记录远端任务和归档状态，再停旧任务调度并移交；新服务读取旧记录但不自动重新压缩。当前恢复语义是等待超时/中断后结果未知，查询可在确认远端无文件任务后释放互斥，**释放互斥不等于归档成功**。不把既有异步任务改成“重启必定继续成功”，也不让两个 worker 抢跑。保留已有状态机与业务回执，后续若改进恢复能力另立行为变更。

### 5.4 模块切流、回滚与旧行为验收

每模块用一个小 PR 与以下运行清单，记录执行结果即可继续：

1. **准备**：列出精确方法/路径、读写表和远端调用，固定 Python 基线合同；保存旧镜像、Nginx 路由、数据库恢复点、资源快照及密钥引用。密钥和真实数据不得进入仓库、CI 日志或测试夹具。
2. **兼容验证**：在同一脱敏数据副本上分别跑 Python / TS；有副作用的请求用不同隔离副本或可控远端替身重放，比较响应和数据库/命令结果，禁止在线双写。保留 Vue 作为旧消费者验证 `/api/v1`。
3. **切换**：短暂停该模块新写入，排空在途请求与任务；应用兼容 schema 扩展，转移唯一写入方与路由，检查后台任务只有一方运行，再恢复该模块写入。无迁移的读取可以单独切流；与写入耦合的 GET 按写路径一起切。
4. **观察**：核对登录/权限拒绝率、状态码和业务错误码、延迟、数据库约束、实例缓存与远端结果、备份 unknown/互斥。发生合同差异、错误写入、任务重复或权限变化，停止扩大切流并按该模块回退。
5. **回退**：暂停并排空 TS 该模块，确认远端已发送操作的状态，停止新调度，把路由和写入归属切回 Python，再恢复流量；兼容扩展 schema 下保留迁移后正确数据，不盲目 downgrade。若数据已损坏，按记录的恢复点先演练恢复并核对恢复后需补记的写入，不能仅切镜像假定数据已修好。

旧行为验收入口：

- 身份 / 安全 / PostgreSQL：`test_stage6.py`、`test_postgres_migration_sql.py`，验证 Cookie、安全配置、错误脱敏及枚举只创建一次。
- 详情 / 远端：`test_server_detail.py`、`test_mcsm_client.py`，保留远端故障时缓存展示、未识别版本和命令成功发送/实际完成的区别。
- 玩家 / 工具 / 日志：`test_stage4.py`、`test_console_log_window.py`、`test_gamerule_diagnostic.py`，迁移用例应包含中文、截断和旧日志不能作为本次结果。
- 规则 / 白名单 / 备份：`test_stage5.py`、`test_stage5_migration.py`，保留精确版本、参数拒绝、权限与超时不重发。
- 前端：现有 `frontend/tests/` 与新增 React 测试并行；图鉴和工具选项缓存、切换实例时状态隔离仍要验证。

**阶段三完成定义**：所有纳入的业务路由与管理工具已由 TS 承担，旧消费者合同和新前端回归通过；旧数据可读写、旧 Cookie/密码/节点凭据兼容、任务单一归属与中断语义通过；新建库与旧库升级、回退演练有记录；Compose、环境变量示例、迁移入口与 CI 同步。只有无剩余 Python 调用和恢复依赖后才移除 Python 业务服务；未完成的模块继续明确保留旧负责人，不宣称全量完成。真实 Minecraft、容器与数据验收分别记录，不能用 mock 测试替代。

### 5.5 阶段 3A 实施与验收记录

2026-12-12 核对 GitHub main 仍为 `113751eabbfc2fcc08a9eb441fc0498b032f5837`，按协调员接续已有独立分支 `feat/ts-auth-users-3a` 和 PR #7。代码验收提交为 `c209f1b1d3c9bfdcca445c94b8be2bae9f619ec2`，后续文档补记不改变部署或业务逻辑；阶段二主分支 Verify 48819514573 的成功结论继续有效。

覆盖 `POST /auth/login`、`POST /auth/logout`、`GET /auth/me`、`GET /users`、`POST /users`、`PATCH /users/{user_id}`、`POST /users/{user_id}/reset-password`（均为 `/api/v1`），以及现有 `GET /servers` 的同一套 TS 实时会话校验。默认 Python 模式保留全部旧行为；3A 预览同批切换 auth/users，Python 关闭这批路由及管理员初始化/重置，只保留未迁业务对相同 JWT/users 的读取。TS 写入直接使用持有互斥锁的连接，启动和维护工具竞争同一锁时拒绝继续。

- Linux Verify [48828620359](https://github.com/Attillo123/mc-manager/actions/runs/48828620359) 四项 job 全通过：Python 419 tests；Vue 45 tests 与构建；React 6 tests、API 类型检查与构建；TS 构建和 17 tests。真实 PostgreSQL 18、FastAPI/Fastify、Nginx 精确分流与 React/Vue 浏览器验收均跑实，3A 启用和写方回退后各 5 个浏览器用例通过。
- 固定 Python/Node Argon2id 与 HS256 向量、旧 PostgreSQL 密码登录、新建和重置密码由 Python 回验、双向 Cookie、未迁详情/状态与 viewer 写入拒绝均通过。包含原错误字段及请求编号、JSON/媒体类型/422 脱敏、CORS/Origin、尾斜杠/405、无 Cookie/无效/过期、实时停用及改角色、客户端身份头忽略；未增加客户端身份信任或令牌撤销语义。
- 隔离库中的独立角色确实不能写 mcsm_nodes/server_instances/backup_jobs、删除 users 或执行 DDL；auth/users 请求前后其他业务表与 Alembic 版本不变。Alembic 建库、现有枚举/序列/唯一约束/默认值和 TS 后续插入通过，`auth-users-alembic-schema` 保存脱敏 schema-only dump。没有运行 Drizzle push、生产 DDL、生产数据操作或角色授权变更。
- 回退实际停止 TS 写方、维护工具重置管理员、拒绝提升 viewer，再恢复 Python 写方和默认 Nginx；原 TS Cookie、TS 密码和数据可由 Python 继续使用，随后 React/Vue 浏览器合同通过。无需数据库 downgrade 或批量密码重置，操作步骤与旧工具归属见 [交接手册](./阶段3A-交接运行手册.md)。

本机 `npm --prefix backend-ts run build` 与 17 tests 通过；Python 全量 418 passed / 1 PostgreSQL skipped，使用独立 basetemp 避开 Windows 默认临时目录权限；最终阶段 6 聚焦回归 19 passed / 1 skipped。可选 Compose 合并配置检查通过。Windows Docker Linux 引擎未执行本轮容器验收，容器/数据库/代理/两前端证据来自上述 Linux CI；未验证生产部署、生产脱敏副本 schema 漂移和真实 Minecraft 节点，不将此记录扩大为这些环境的验收。节点、Fernet 凭据和运行层未迁移，3B–3E 继续由 Python 负责。

### 5.6 阶段 3B 实施与验收记录

2026-12-12 实际核对 GitHub：PR #7 仍开放且为 `f2ee986e9d3229cc74996ac11415f245e3609d6d`，因此从该已验收提交建立独立短分支 `feat/ts-nodes-3b`，PR #8 以 `feat/ts-auth-users-3a` 为对比基线，未改写 #7、main 或 Go 实验。代码验收提交 `d416b638ce6148da2237fd3d2a94bb7b4b6dfee7` 的 Linux Verify [48837023014](https://github.com/Attillo123/mc-manager/actions/runs/48837023014) 四项 job 全部成功，后续文档补记不改变业务逻辑。

实际范围为 `GET/POST /nodes`、`PATCH/DELETE /nodes/{id}`、`POST /nodes/{id}/test`、`POST /nodes/{id}/sync`、现有 `GET /servers` 及 `GET /servers/{id}`、`GET /servers/{id}/status`（均以 `/api/v1` 为前缀），节点公开字段、输入/错误/角色实时校验与旧客户端保持合同。默认 Python 入口继续运行；3B 预览同批关闭 Python 节点与详情/status 路由，TS 使用独立节点写角色，auth/users 保持 3A 角色，不修改生产授权、数据、格式或 DDL。

- **数据与密钥**：固定 Python/TS Fernet 向量双向验证（显式密钥与旧 SHA256 派生），真实库 Python 创建的密文由 TS 使用、TS 创建/更新的密文由 Python 使用；节点 Key/密文不进入公开响应或 Panel 访问日志。临时 PostgreSQL Alembic schema-only 产物 `nodes-alembic-schema` 实际核对原序列/归属/default、可空时间、空 daemon 默认值、联合唯一键及删除级联；不使用 Drizzle push。
- **发现与缓存**：带多层 Panel URL 前缀、daemon 分页和禁用节点测试/同步；重复响应条目沿用同一 ID，重复/并发同步不重复写行或消耗新 ID；失败整批回滚，空发现不删旧数据，旧空 daemon 记录不被合并。详情/status 远端成功才写缓存，HTTP/API 鉴权错误、无效 JSON/形状、超时均保持原缓存及 200/remote_error 行为，404/503 边界保持。
- **单写与跨模块**：TS DML 只在持节点模块锁的连接执行，第二个 TS/Python 写方拒绝启动；受限角色实测不能写 users/backup_jobs、不能直接删除实例或执行 DDL。Python 生命周期仍只发送一次命令，详情刷新交 TS；TS 不可用封闭返回 NODE_SERVICE_UNAVAILABLE，未回退刷新或重发。未迁玩家、工具、规则、白名单和备份仍走 Python。
- **删除与备份**：节点级共享/独占事务锁协调未迁请求与删除；active_server_id 未释放时默认 Python 和 TS 均返回 BACKUP_BUSY，start/restart 原互斥保留。合同实测删除等待共享锁、再检查新提交活动备份并拒绝，备份释放后节点删除级联清理实例及历史；新增删除保护是避免破坏活动/unknown 任务的必要行为收紧。
- **代理、前端和回退**：真实 Nginx 方法/原始 URI 精确分流，编码路径及非 3B 路由继续 Python；旧 Vue 节点创建、编辑、连接检查、同步、删除与 React 发现列表均验收。3B 启用及实际停止 TS、恢复 Python/default Nginx 后各 6 个浏览器用例通过，原 Cookie、TS 密文和缓存继续可用；3A/阶段二合同和默认入口回归仍通过。

Linux CI 运行 Python 419 tests、TS 21 tests、Vue 45 tests、React 6 tests、API 类型检查及构建；真实 PostgreSQL 18、FastAPI/Fastify、Panel HTTP 替身与 Nginx 均跑实。同步与删除竞争使用隔离数据，角色仅在临时本机库/Linux CI 创建，退出清理；没有真实节点凭据。Windows 本地 TS 构建/21 tests、Python 418 passed / 1 PostgreSQL skipped、生成 API 类型检查和四份 Compose 合并配置检查通过，长日志保留临时目录。

尚未验证生产部署、实际旧库副本 schema 漂移、真实 Panel/Minecraft 节点、生产吞吐与故障切换；本机 Docker Linux 引擎未用于容器验收。试点节点事务排队，远端慢请求会延迟其他节点写入；上线前仍须按 [3B 交接手册](./阶段3B-交接运行手册.md) 在独立脱敏副本演练和排空任务。生命周期、玩家工具、备份和运行层未迁移，3C–3E 保持 Python 负责人；无需数据库 downgrade 或批量重置 Key。

### 5.7 阶段 3C 生命周期子片实施与验收记录

2026-12-12 核对 PR #8 仍开放，冻结提交为 `398817eeaa934b91dcf8679611f457f7d6419b2b`；从它创建 `feat/ts-lifecycle-3c`，独立 PR #9 对比 `feat/ts-nodes-3b`，保留 #7/#8、main 及 Go 实验。此处只交付 `POST /api/v1/servers/{id}/start`、`stop`、`restart`、`save`；它们是同步返回发送结果的现有路由，没有持久生命周期任务或新任务表，不能把 HTTP 200 当成 JVM 完成。

- 复用 3A 实时 Cookie/角色校验、3B Fernet、Panel 前缀和 daemon/instance 联合身份、节点共享锁与缓存写连接。固定官方 open/stop/restart/command API，save 固定 `save-all` 并保持旧回执检查；管理员、停用、输入/Origin、远端错误及成功后一次刷新合同保持，失败或超时不自动重发、不转另一执行方。
- `LIFECYCLE_OWNER=typescript` 要求同一 3A/3B 配置，同批关闭 Python 四路由并精确分流至 TS；模块锁 `(736301,5)` 拒绝两个执行方启动。非生命周期路径、玩家/工具/图鉴、世界规则/白名单和备份仍归 Python；无通用命令 API、生产授权或 schema 改动。
- start/restart 继续按 `backup_jobs.active_server_id` 拒绝 queued/running/unknown；stop/save 保持可用。Python 备份创建、Python/TS 动作共同使用 PostgreSQL 实例事务锁 `(736303,server_id)`，在节点锁之后获得，关闭“检查备份后立即接管”的竞争窗口；创建时恢复检查延迟提交至任务写入，拒绝时仍提交已有恢复结果，保持旧 unknown/释放互斥语义。
- 代码验收提交 `fa8b1d7e2f6541bf1e99227e686b0193910e8018` 在 Linux Verify [48842139758](https://github.com/Attillo123/mc-manager/actions/runs/48842139758) 四项 job 全通过，真实 PostgreSQL 18、FastAPI/Fastify、Panel HTTP 替身与 Nginx 已跑实。差分涵盖四动作、单发/一次刷新、跨实例、远端异常/超时与缓存、角色停用、无任务新增、受限 DB 权限、活动备份与两个竞争方向；阶段二/3A/3B 合同及默认入口仍通过。

上述 Linux 验收还覆盖 Vue 原四按钮（含取消确认），启用、只回退生命周期保留 3A/3B、完整回退后三种模式各 7 个 React/Vue 浏览器用例通过。单模块回退实测原 Cookie、Python 单次命令和 TS 单次缓存刷新；完整回退实际停止 TS，再用原 Cookie/密文/数据返回默认 FastAPI，管理员维护、3A/3B 兼容仍通过。Python 421 tests（含 PostgreSQL）、TS 23 tests、Vue 45 tests、React 6 tests、类型与构建均通过。Windows 本机 Python 420 passed / 1 PostgreSQL skipped，恢复聚焦回归 95 passed；TS 构建/23 tests、API 类型及五份 Compose 配置检查通过，容器验收依靠 Linux CI。

预览、写入归属和回退步骤见 [生命周期交接手册](./阶段3C-生命周期交接.md)：保留同一 Cookie、Fernet 密文、缓存与 backup_jobs，无 DDL downgrade；先排空并停止旧执行方，再恢复目标所有权和代理，核对可能已发送的远端结果，不重发。生产部署、真实节点/JVM、生产吞吐与旧库副本未验证；玩家、结构化工具、图鉴及共享日志查询、3D–3E 均未完成，运行层语言未改动。

### 5.8 阶段 3C 图鉴、有限工具和玩家动作

图鉴/工具选项独立 [PR #10](https://github.com/Attillo123/mc-manager/pull/10) 从开放 #9/390f998 创建 `feat/ts-tools-catalog-3c`。最终 `563f96032585e90b8aeed9fc72ff2a29510f474f` 的 Verify 48852162083、48852173568 八项全绿；精确版本完整数据、批准 PNG/Range、实时 viewer、零缓存写入、启用/回退各 6 个浏览器用例通过。默认 Python，`CATALOG_OWNER=typescript` 同批接管 GET tools/options 与 catalog PNG；详见 [图鉴交接](./阶段3C-图鉴与工具选项交接.md)。

本批有限工具/玩家动作独立 [PR #11](https://github.com/Attillo123/mc-manager/pull/11) 从开放 #10 的 `563f960` 建立 `feat/ts-commands-3c`，以 `feat/ts-tools-catalog-3c` 对比，详见 [有限指令交接](./阶段3C-有限指令交接.md)。覆盖 give/effect/teleport/fill 和 kick/ban/pardon/message 八个 POST 动作，保留原 strict DTO、JSON 数字类型、Unicode/坐标/数量边界、运行状态与精确版本资源校验、一次官方 Panel 命令及原错误详情。成功仅表示发送，不写实例缓存/任务，不改变 DDL 或权限；`COMMANDS_OWNER` 同批转移八个执行器，模块锁拒绝双方启动，Python 保留无执行能力的原 405 方法边界。

代码验收提交 `5711cfa2786c57f5ace34bc9e504559319e7af7c` 的 Verify [48863206529](https://github.com/Attillo123/mc-manager/actions/runs/48863206529)、[48863192581](https://github.com/Attillo123/mc-manager/actions/runs/48863192581) 八项全绿，真实 PostgreSQL 18/两后端/Panel 替身/Nginx 的八动作精确差分、严格 JSON 整数/Unicode/null body/组合 422、权限即时变化、运行/节点/版本拒绝、远端异常与超时单次、跨实例和无缓存/任务写入通过。受限角色及启动互斥、Python POST 执行器关闭、405/Allow: POST 和精确代理通过。共享查询验证旧日志不构成当前名单成功、名单/locate 并发各发一次且同一 Python 日志窗口串行执行；Vue 私聊取消确认/单发和传送在启用/完整回退各 7 个浏览器用例中通过，原 Cookie/数据返回 FastAPI。

同一工作流复验前序阶段二/3A/3B/生命周期/图鉴，Python 421 tests、TS 28 tests（含数百组原 Python DTO/命令差分）、Vue 45 tests、React 6 tests及构建/API 类型通过。本机 Python 420 passed / 1 PostgreSQL skipped、阶段 4 聚焦 81、TS28/构建/Ruff/API 类型与六文件 Compose 检查通过。Linux 安装的 FastAPI 0.167.0 对 null body 为 422/model_attributes_type，本机 0.136.3 为 422/missing；以实际 Linux HTTP 基线验收，未改 Python 依赖范围，生产依赖未核对。先前启动夹具冲突及 Vue 标题定位失败已修复，不用旧失败覆盖当前提交的通过证据。

玩家名单 GET 和 locate 与世界规则/白名单共享日志窗口继续 Python，预留 3D 同批协调，不能声明已移除 Python 或阶段三全部完成。默认部署仍为 FastAPI；生产、真实 Panel/JVM、旧库副本与吞吐未验收，备份接管留 3E，运行层选型未改变。

## 6. 阶段四：独立决定 Minecraft 运行层的 Go / Node.js

管理前端和业务 API 的 TS 方向已确认；Minecraft JVM 的运行层语言现在不确定。阶段四单独形成决策记录，可独立采集证据，**不阻塞阶段一至三**。现有 MCSManager 路径始终保留，原生运行层作为新增适配目标；PR #1/#2 的实验可作为待核对材料，不自动成为架构前提或合并依赖。

| 决策维度 | Go 与 Node.js 都应完成的实验 | 选择所需证据 |
| --- | --- | --- |
| 真实 JVM 进程回收 | 用测试 Java 服务端完成 start/stop/restart、正常退出、超时强杀、子进程树、管理进程崩溃与重启；核对 PID 复用，避免误杀无关 JVM | 真实进程与端口释放，无孤儿进程/重复实例；Linux 主部署环境与声称支持的平台有记录，不能只用打印日志的假进程 |
| 日志背压 | JVM 高频 stdout/stderr、慢读端、读端断开、中文及半个 UTF-8 字符、窗口截断和持续磁盘压力 | 有界内存/队列、可恢复游标或明确丢弃规则、不中断 JVM 输出与停止；记录吞吐、内存和延迟，不凭语言印象判定 |
| 停服快照 | 确认 JVM 真正退出后快照，覆盖压缩磁盘满、进程未停、超时与归档校验 | 活世界不冒充一致快照，路径/配额可控，成功以完整回执为准；与现有 MCSManager 停服 ZIP 区分 |
| 中断恢复 | 在 stop、打包、移动归档、写完成状态之间逐点杀管理进程，重启后对照 JVM、文件与任务状态 | 状态持久化、互斥、幂等、unknown 和人工核对路径清晰，不静默重发破坏性操作 |
| 独立部署与维护 | 独立进程/容器、管理 API 与运行服务分别重启/升级、版本协商、鉴权与能力查询 | 控制面重启不无故停 JVM；运行服务故障可隔离；比较打包、资源消耗、依赖维护与团队实现成本 |

实验使用同一版本/配置的真实 JVM、同样日志负载与故障注入方法，记录环境、命令、耗时、资源峰值和失败案例。Go 的单二进制与进程控制、Node.js 的 TS 复用与异步生态均为候选优势，不能据此跳过实验；若证据不足，继续用 MCSManager，维持运行层语言未决。

运行服务通过内部能力边界接入共同管理 API，由管理 API 做用户认证、RBAC、任务与错误转换；不让浏览器、CLI、MCP、ACP 各自实现启停或数据库写入。MCSManager 与原生运行层通过显式能力报告区分支持项，不承诺所有节点都能原生快照或中断恢复。

**阶段四完成定义**：存在可复现实验、Go/Node.js 比较与选择理由（或证据不足继续保留 MCSManager 的明确结论），写明平台、部署边界、任务/日志合同和故障恢复限制。若决定开发原生运行层，再按小 PR 实现适配与验收；决定语言与交付完整运行层是两项独立进度。

## 7. 文档交付与下一步

最初的文档准备提交只包含本文和 README 的单一入口，已由 PR #3 合入 main（`919cd53`）。1A 实现分支以前述文档为依据接续，独立 PR 直接面向更新后的 main；检查结果、预览方式与未验证项写在 [验收记录](./React-1A验收.md)。不合并、部署或更动 Go 实验 PR。

协调员可直接从本文提交开始阶段一 1A：新增 `frontend-react/`，实现相对 `/api/v1` 客户端与 OpenAPI 类型生成，先连通登录、`/auth/me`、退出及实例列表，再完成详情/状态、同源 Nginx 预览和 Vue 返回入口。首个实现 PR 的范围保持在该切片，不改数据库、业务 API 或运行层；依据 3.4 验收并在进度表记录真实结果后接续阶段二。

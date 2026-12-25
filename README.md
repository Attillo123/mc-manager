# MC Manager

[![Verify](https://github.com/Attillo123/mc-manager/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/Attillo123/mc-manager/actions/workflows/verify.yml)

MC Manager 是面向 Minecraft Java 版的中文服务器管理面板。你可以直接在 Linux 主机上创建原版服务器，也可以接入已有的 MCSManager Panel。两类实例会一起出现在「服务器」列表里，点击实例即可进入对应的管理页。

[快速部署](#快速部署) · [创建或接入服务器](#创建或接入服务器) · [版本与图鉴](#版本与图鉴) · [维护与排障](#维护与排障) · [本地开发](#本地开发)

## 可以做什么

登录后，按 <kbd>Ctrl</kbd> + <kbd>K</kbd>（macOS 用 <kbd>⌘</kbd> + <kbd>K</kbd>）搜索页面或实例。原生实例的常用操作集中在详情页：

| 页面 | 常用操作 |
| --- | --- |
| 概览 | 查看运行状态和在线人数，启停或重启实例，停服后修改游戏端口 |
| 终端 | 查看实时日志，按关键字和级别筛选，复制匹配结果，发送游戏命令 |
| 文件管理 | 浏览和筛选目录，编辑文本文件，按 `Ctrl/Cmd + S` 保存 |
| 玩家 / 白名单 | 查看在线玩家，踢出、封禁或解封玩家，授予或移除管理员权限，维护白名单 |
| 管理工具 | 发放物品、给玩家施加效果，定位结构、群系或兴趣点并直接复制坐标 |
| 世界规则 | 搜索当前版本的规则，区分默认值和世界当前值，按类型修改并应用 |
| 备份 | 停服备份与恢复，设置自动备份间隔和保留份数 |

> 自动备份会停止正在运行的原生实例，完成后再启动。请按玩家在线时间安排备份，超出保留份数的旧备份会被清理。

## 让 AI 使用 MC Manager

将下面两个地址中的 `mc.example.com` 换成自己的面板域名，把整句话发给有终端权限的 Agent：

> 请阅读 https://mc.example.com/install.md，帮我安装 MC Manager CLI 和配套 Skill，引导我登录 https://mc.example.com，然后用 CLI 列出服务器及实时状态；只读，不执行游戏指令。

[安装协议原文](./frontend/public/install.md) 随前端镜像提供。旧版面板如尚未部署此文件，可直接把文档附给 Agent，并指定面板根地址。CLI 需要 Node.js 22–24；首次登录请在本机终端输入密码，不要发到聊天中。仅使用 CLI 不需要配置 MCP。

手动安装 [mc-manager-cli](https://www.npmjs.com/package/mc-manager-cli) 和配套 Skill（无需克隆仓库）：

```sh
npm install -g --include=optional mc-manager-cli@0.2.0 --registry=https://registry.npmjs.org/
mcman skill install --target codex
mcman skill status
```

## 快速部署

先根据游戏进程在哪里运行选择配置。**只启动基础 Compose 不会安装 Java 运行时。** 启用原生实例后仍然可以添加 MCSManager 节点。

| 需求 | Linux 下的 `COMPOSE_FILE` | Java 环境 |
| --- | --- | --- |
| 在本机新建或接管服务器 | `compose.yaml:compose.native.yaml` | Java 8、17、21、25，默认 21 |
| 在本机只运行 Java 25 服务端 | `compose.yaml:compose.native.yaml:compose.server.yaml` | 仅 Java 25，所有实例共享 5 GiB 容器内存上限 |
| 仅管理已有的 MCSManager 节点 | 使用默认 `compose.yaml` | 由远端节点提供 |

以下命令在 Linux 上执行，需要 Git、Docker Engine、Docker Compose 插件和用于生成密钥的 Python 3。选择原生模式时，镜像已包含 Go 运行时和 Java，无需在宿主机安装 JDK。

### 1. 准备面板配置

```sh
git clone https://github.com/Attillo123/mc-manager.git
cd mc-manager
```

仅在**全新部署**时运行下面的脚本。它从 [`.env.example`](./.env.example) 生成 `.env`，为数据库、两个受限角色、会话和初始管理员分别设置随机值，并生成 Fernet 格式的节点加密密钥。已有 `.env` 时会拒绝覆盖。

```sh
python3 - <<'PY'
import os
from pathlib import Path
from secrets import token_hex, token_bytes
from base64 import urlsafe_b64encode

os.umask(0o077)
keys = ('POSTGRES_PASSWORD', 'TS_AUTH_PASSWORD', 'TS_NODES_PASSWORD',
        'APP_SECRET_KEY', 'INITIAL_ADMIN_PASSWORD')
values = {key: token_hex(32) for key in keys}
values['APP_ENCRYPTION_KEY'] = urlsafe_b64encode(token_bytes(32)).decode()
template = Path('.env.example').read_text(encoding='utf-8')
with Path('.env').open('x', encoding='utf-8') as out:
    for line in template.splitlines():
        key = line.partition('=')[0]
        print(f'{key}={values[key]}' if key in values else line, file=out)
PY
```

编辑 `.env`，将 `PUBLIC_ORIGIN` 改为浏览器实际访问的地址，如 `https://mc.example.com`，不带路径或末尾斜杠。记下 `INITIAL_ADMIN_USERNAME` 和 `INITIAL_ADMIN_PASSWORD`，妥善保管 `.env`，不要提交到 Git。

- **生产环境**：保留 `APP_ENV=production` 和 `SESSION_COOKIE_SECURE=true`。在宿主机上将 HTTPS 域名反向代理到 `http://127.0.0.1:8080`，保留原始 `Host`，传递 `X-Forwarded-Proto: https` 并支持 WebSocket 升级。网页和 `/api/` 使用同一个域名。
- **仅在本机试用**：设置 `APP_ENV=development`、`SESSION_COOKIE_SECURE=false` 和 `PUBLIC_ORIGIN=http://127.0.0.1:8080`。不要将这套 HTTP 配置用于公网。

### 2. 启用原生实例（可选）

只连接 MCSManager 时，保持 `RUNTIME_URL` 和 `MC_RUNTIME_TOKEN` 为空，直接进入第 3 步。

新建一个专用数据目录，并单独生成运行时令牌：

```sh
sudo install -d -o 65532 -g 65532 -m 700 /srv/mc-runtime
python3 -c 'import secrets; print(secrets.token_hex(32))'
```

在 `.env` 中修改或取消注释以下配置，每个键只保留一行。将 `MC_RUNTIME_TOKEN` 替换为上一步的随机值。

```dotenv
COMPOSE_FILE=compose.yaml:compose.native.yaml
COMPOSE_PROFILES=runtime
MC_RUNTIME_DATA_PATH=/srv/mc-runtime
MC_GAME_BIND=127.0.0.1
RUNTIME_URL=http://runtime:8090
MC_RUNTIME_TOKEN=<上一步生成的随机值>
```

只需要 Java 25 时，将 `COMPOSE_FILE` 改为上表中的三文件组合。该配置自动连接内部运行时，详见 [Java 25 独立部署](./docs/独立Compose部署.md)。

**面板端口与游戏端口相互独立：**

- `HTTP_PORT` 默认为 `8080`，仅绑定宿主机回环地址。数据库和运行时 API（`8090`）无需对公网开放。
- 原生模式会一次性映射 **TCP 25565–25664**，启动前确认整个范围可用。`MC_GAME_BIND=127.0.0.1` 只允许本机连接。需要外部玩家加入时，改为指定网卡的 IP 或 `0.0.0.0`（所有网卡），并在防火墙或安全组中仅放行实际使用的游戏端口。

### 3. 启动并验证

在仓库根目录执行，Compose 会读取 `.env` 中选择的配置：

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps -a
curl -fsS http://127.0.0.1:8080/api/v1/health
```

`backend-migrate` 和 `provision-ts-roles` 分别负责数据库迁移与授权，正常完成后显示 `Exited (0)`。`database`、`backend-ts`、`frontend` 应持续运行；启用原生模式后还应看到 `runtime`。健康接口正常时返回：

```json
{"status":"ok","database":"ok"}
```

打开 `PUBLIC_ORIGIN` 对应的地址，使用第 1 步的管理员账号登录。根路径会跳转至 React 面板。初始化只会创建不存在的账号，修改 `.env` 中的初始密码不会重置已有账号。

## 创建或接入服务器

### 从零创建原版服务器

1. 用管理员账号打开 **原生实例 → 创建原生实例**，选择 Mojang 官方原版正式版本。向导会检查所需的 Java 主版本是否可用。
2. 填写实例 ID（如 `survival`）、显示名称、内存上限和独立游戏端口。多实例部署时，为 JVM 非堆内存及其他进程留出空间。
3. 阅读并同意 [Minecraft EULA](https://www.minecraft.net/en-us/eula) 后确认安装。运行时会下载并校验服务端 JAR，写入配置并登记实例。**安装完成后仍为停服状态。**
4. 在实例详情中点击「启动」，进入「终端」等待 `Done`，再用匹配版本的客户端连接 `游戏主机地址:游戏端口`。

需要换端口时，先停止实例，再到 **概览 → 游戏端口 → 保存端口**，下次启动时生效。运行时会同步 `server.properties` 的 `server-port`，不需要单独修改文件或重建容器。

### 登记已有世界

先停止旧服务并备份世界。将可信的服务端 JAR、已同意 EULA 的 `eula.txt`、`server.properties` 和世界文件复制到宿主机的 `MC_RUNTIME_DATA_PATH/instances/<id>/`。例如：

```text
/srv/mc-runtime/instances/survival/
├── server.jar
├── eula.txt
├── server.properties
└── world/
```

目录和文件须由 UID/GID `65532:65532` 读写，`server-ip` 留空。在 **原生实例 → 登记已有目录** 中填写与目录名一致的 ID 和实际 JAR 文件名。登记只记录配置，不会下载、复制或自动启动服务端。不要让两个进程同时写入同一个世界。

### 接入 MCSManager

打开 **节点设置 → 添加节点**，填写从 `backend-ts` 容器可访问的 **Panel API 地址**和 Panel API Key，保存后依次点击「测试」「同步」。回到「服务器」即可查看同步到的实例。

请填写 Panel 地址（例如 `http://panel.example.internal:23333`），不要使用 Daemon 的 `24444` 端口或节点密钥。容器内的 `127.0.0.1` 指向容器自身，不是宿主机。远端实例仍由 MCSManager 托管，不需要再次登记为原生实例。

## 版本与图鉴

图鉴和世界规则按**精确的 Minecraft 版本**加载。仓库随附 [26.3 数据](./backend/app/data/minecraft/26.3/)。对于未内置的版本，原生实例安装完成或首次打开图鉴、世界规则时，后端会尝试从 Mojang 官方资源生成数据，完成后页面自动刷新。

- 首次准备需要网络和临时磁盘空间。结果保存在 `mc_version_data` 卷中，重建后端时可以复用。
- 版本未知或无法提取规则时，面板不会套用相邻版本。世界规则的「默认值」不是存档里的实际值，请在实例运行时点击「读取」或「刷新当前值」。
- 部分物品模型没有可直接使用的静态图标，缺失时显示占位符。需要补充数据时，参见 [26.3 客户端图标导出器](./tools/minecraft-icon-exporter/README.md) 和 [26.3 服务端注册表导出器](./tools/minecraft-registry-exporter/README.md)。面板不会自动读取玩家电脑上的资源。

### 自定义物品生成器

从仪表盘「管理工具」、侧栏「资源与设置」或快捷搜索（Ctrl + K）打开「自定义物品生成器」。从实例详情侧栏进入会预选该实例；切换图鉴或实例会清空草稿。

- 不选实例时使用内置 26.3 图鉴。选择物品后可设置彩虹名称、描述、附魔（1–255 级）等。附魔适用性与互斥提示不会阻止生成命令，也不保证游戏中实际生效。
- 命令面向 Java 版 1.21.5 及以上。内置图鉴、远程节点和只读账号仅支持复制命令。管理员可以在版本匹配且运行就绪的原生实例上核对目标与命令后发放（最长 512 个 UTF-8 字节）。

## 维护与排障

| 现象 | 优先检查 |
| --- | --- |
| 健康检查正常，但登录后又回到登录页 | `PUBLIC_ORIGIN` 是否与浏览器地址完全一致，生产环境是否使用 HTTPS |
| 显示「原生运行时尚未启用」 | `docker compose config --services` 是否包含 `runtime`，运行时 URL 和令牌是否成对配置 |
| 终端持续重连 | 外层反向代理是否允许 `/api/` 下的 WebSocket 连接 |
| 实例已启动但玩家无法连接 | `MC_GAME_BIND`、防火墙、客户端版本和实例实际端口；面板的 HTTPS 地址不是游戏地址 |
| 图鉴或规则生成失败 | 查看 `docker compose logs --tail=100 backend-ts`，检查下载网络、剩余空间和卷权限，一分钟后重试 |

### 升级与数据保留

升级前先备份 `.env`、PostgreSQL 数据及原生数据目录，沿用原来的 Compose 项目名、卷和密钥。`postgres_data` 存放面板数据，原生世界与备份分别位于数据目录的 `instances/` 和 `backups/`。同一磁盘上的游戏备份不能替代异地备份。

如果更新会重建 `runtime`，请先在面板中停止游戏并等待存档完成。确认没有进行中的备份后，在 `main` 分支执行：

```sh
git pull --ff-only origin main
docker compose config --quiet
docker compose up -d --build
docker compose ps -a
```

重建运行时后，核对实例状态并手动启动游戏。不要用 `docker compose down -v` 更新服务，它会删除命名卷。

<details>
<summary>忘记管理员密码怎么办？</summary>

使用默认 Fastify 后端时，可在仓库根目录通过 Bash 重置已有管理员的密码。将命令末尾的 `admin` 换成实际用户名。此操作会短暂停止面板 API，不重启游戏运行时。

```bash
read -rs -p '新密码（至少 8 位）：' pass; echo
read -rs -p '再次输入：' confirm; echo
docker compose stop backend-ts &&
  printf '%s\n' "$pass" "$confirm" | docker compose run --rm -T --no-deps backend-ts node dist/cli.js reset-admin-password admin
unset pass confirm
docker compose up -d --no-deps backend-ts frontend
```

</details>

## 本地开发

默认请求链路是 **React → Nginx → Fastify → Go 运行时或 MCSManager Panel**。Fastify 使用 PostgreSQL 18 持久化面板数据。`backend/` 仍负责 Alembic 迁移、OpenAPI 导出和部分数据工具；FastAPI 与 `frontend/` 中的 Vue 应用保留用于兼容和回退。

使用 Node.js 22 和 npm，在仓库根目录分别验证两个 TypeScript 项目：

```sh
npm --prefix frontend-react ci
npm --prefix frontend-react test
npm --prefix frontend-react run build
npm --prefix backend-ts ci
npm --prefix backend-ts test
npm --prefix backend-ts run build
```

调试 React 时，使用上文的本机 HTTP 配置，但将 `.env` 的 `PUBLIC_ORIGIN` 改为 `http://127.0.0.1:5174`。保存后启动 Compose，再让 Vite 将 API 请求代理到面板的 `8080` 端口：

```sh
docker compose up -d --build
API_PROXY_TARGET=http://127.0.0.1:8080 npm --prefix frontend-react run dev
```

浏览器访问 `http://127.0.0.1:5174/react/`。不设置 `API_PROXY_TARGET` 时，Vite 默认将 `/api` 转发到本地 `127.0.0.1:8000`，适合调试 FastAPI。

- **接口类型**：在安装了 `backend` 依赖的 Python 3.12+ 环境中执行 `npm --prefix frontend-react run api:check`，核对 OpenAPI 快照和生成的 TypeScript 类型。
- **原生运行时**：在 Linux 上使用 Go 1.25.2 或更高版本，进入 `runtime/` 执行 `go test -race ./...`。命令行管理工具见 [原生 Java 运行时与 mcctl](./docs/原生Java运行时.md)。
- **部署与回退**：[TypeScript 默认后端](./docs/TypeScript-默认后端验收.md) · [React 默认入口](./docs/React-默认入口验收.md) · [CI 验证流程](./.github/workflows/verify.yml)

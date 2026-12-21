# Linux 服务器独立部署

此配置来自已完成真实世界迁移的 Java 25 部署。运行链路为 React/Nginx → TypeScript/Fastify → Go runtime，PostgreSQL 18 保存面板数据。首次部署由 Python/Alembic 和 TypeScript 角色初始化任务准备数据库。

服务器须提供 Linux、Docker Engine 和 Docker Compose。Java 与 Go 由镜像提供。服务器准备受信任且兼容 Java 25 的服务端 JAR、对应已同意 EULA 的文件和独立数据目录。管理入口为 `/react/native-runtime`，可独立登记、启停、读取状态与日志、查询玩家、提交单条命令及进行停服备份恢复。

## 配置文件

在仓库根目录叠加以下三个文件，顺序保持一致。

- `compose.yaml` 提供数据库、数据库初始化、Fastify 和 React/Nginx。
- `compose.native.yaml` 提供原生数据挂载、Java 路径、游戏端口和停止宽限。
- `compose.server.yaml` 使用 `Dockerfile.runtime.server` 构建 Java 25 镜像，添加静态健康探针、5 GiB 容器内存上限和 512 PID 上限，并将 Fastify 连接到项目内的 Go runtime。

构建基础镜像按已验证的 digest 固定。镜像构建只包含运行时代码和 Java，实例文件由宿主机挂载。

## 环境和数据准备

首次部署在仓库根目录执行以下命令，然后编辑 `.env`。升级已有部署时沿用现有 `.env`、项目名、数据库卷与密钥。

```sh
umask 077
cp .env.example .env
chmod 600 .env
```

填写 `POSTGRES_PASSWORD`、`APP_SECRET_KEY`、`APP_ENCRYPTION_KEY`、`TS_AUTH_PASSWORD`、`TS_NODES_PASSWORD` 及首次管理员账号。数据库和两个 TypeScript 角色密码使用 URL 安全的随机十六进制字符串。每个密码分别生成，两个角色密码各为 64 位小写十六进制。

```sh
python3 -c "import secrets; print(secrets.token_hex(32))"
```

`APP_ENCRYPTION_KEY` 使用 Fernet 格式的 32 字节随机密钥，可使用 Python 标准库生成。已有部署保留原值。

```sh
python3 -c "import base64,secrets; print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode())"
```

在 Linux 的 `.env` 中配置以下值。替换令牌与数据路径后保存。

```dotenv
COMPOSE_FILE=compose.yaml:compose.native.yaml:compose.server.yaml
COMPOSE_PROFILES=runtime
COMPOSE_PROJECT_NAME=mc-manager
MC_RUNTIME_TOKEN=<独立生成的至少32字符随机令牌>
MC_RUNTIME_DATA_PATH=/www/1panel/docker/compose/mc-manager/native-data
MC_GAME_BIND=127.0.0.1
```

该覆盖直接配置 Fastify 的 `NATIVE_RUNTIME_URL=http://runtime:8090`，并向 Fastify 与 Go 传入同一个令牌。Go 的 8090 端口只在项目内部网络提供服务。

HTTPS 管理入口使用根示例的 `APP_ENV=production`、`SESSION_COOKIE_SECURE=true` 和实际 `PUBLIC_ORIGIN`。管理 HTTP 只绑定宿主机回环 8080，由 HTTPS 反向代理转发。

通过 SSH 隧道进行本地验收时可使用以下设置。

```dotenv
APP_ENV=development
SESSION_COOKIE_SECURE=false
PUBLIC_ORIGIN=http://127.0.0.1:18080
HTTP_PORT=8080
```

在自己的电脑建立隧道并保持窗口打开。

```sh
ssh -N -L 127.0.0.1:18080:127.0.0.1:8080 <SSH用户>@<服务器地址>
```

此时访问 `http://127.0.0.1:18080/react/native-runtime`。需要让玩家从外部连接时显式设置 `MC_GAME_BIND=0.0.0.0`，并按部署环境开放游戏 TCP 端口。管理 HTTP 与数据库继续使用回环或内部网络。

实例放在 `MC_RUNTIME_DATA_PATH/instances/<id>/`。以下使用 `survival` 作为新实例 ID。

```sh
sudo install -d -o 65532 -g 65532 -m 700 \
  /www/1panel/docker/compose/mc-manager/native-data/instances/survival
```

将服务端 JAR、已准备的 `eula.txt`、`server.properties` 和世界文件放入该目录，再将新数据根及其内容设为 UID/GID 65532 独占。目录使用 700，文件使用 600。`server.properties` 的 `server-ip` 留空、`server-port` 由运行时在启动前同步为面板所选端口。默认映射宿主机 `127.0.0.1` 的 TCP 25565–25664 到容器同名端口，启动前确认整个范围未被占用。

单实例登记的 `memory_mb` 可设为 4096。当前运行时使用 `-Xms128M` 和所登记的最大堆，容器的 5 GiB 上限还需容纳 JVM 非堆内存。多实例共用此 runtime 时，按总内存和游戏端口调整部署配置。

## 构建、登记与启动

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose exec runtime /usr/local/bin/runtime-healthcheck
docker compose exec runtime java -version
```

数据库迁移和角色初始化正常结束后，database、runtime 和 backend-ts 应为 healthy，frontend 应处于运行状态。

登录 React 并打开侧边栏“原生实例”，登记 `survival`、实际 JAR 文件名和内存。登记与启动分别确认，再核对运行中、`ready=true`、日志中的版本和 `Done`。点击刷新详情读取日志、玩家与备份元数据，另用匹配版本的游戏客户端确认连接。

原生 API 和 CLI 的参数、权限与故障处理见 [原生 Java 运行时](./原生Java运行时.md)。viewer 可读取，admin 的写操作逐项确认。停服备份及恢复需要先确认实例停止。

## 已有实例迁移和回退

迁移前记录原启动配置、Java/JAR 版本、内存、游戏端口和自动启动设置，备份部署配置、数据库与原实例。确认玩家离线后优雅停止目标实例，检查 Java 已退出且游戏端口释放，再归档和复制完整目录到新的原生实例目录。逐文件比较尺寸与摘要，沿用已同意的 EULA、世界和配置。

为旧实例关闭自动启动和自动重启，保留原目录与备份。原生实例登记并就绪后核对协议版本、玩家、日志和实际进程归属；已有旧节点可在面板中禁用并标记为回退用途。活动 Compose 使用项目内部网络。旧仪表盘和数字 ID 页面仍展示旧实例记录，新的实例通过“原生实例”入口管理。

回退时先显式停止原生实例并核实 Java 退出，停止 runtime 容器，归档迁移后的新世界并检查端口释放。选择已核验的停服世界副本，恢复原部署配置及网络后启动原运行层。需要保留迁移后的进度时，先完成离线反向复制与校验。原停服备份只包含迁移时刻的数据。数据库回退按实际 schema 与数据变更另行处理。

## 重建和支持范围

runtime 或宿主机重启后，登记仍保留，游戏需在核对状态后显式启动。重建镜像前先停止游戏并等待保存完成。日志接口保留最近 256 条内存日志，持久游戏日志位于实例的 `logs/`。

原生实例与旧数字实例使用各自的入口。原生图鉴、结构/群系/兴趣点定位和世界规则均以实例上报的精确 Minecraft 版本为准；未知版本不会猜测或拿相邻版本补齐。Minecraft 26.3 使用镜像随附的数据，尚未随镜像提供的版本会在安装完成或首次打开图鉴/规则时，由 backend-ts 在后台从 Mojang 官方 HTTPS 资源生成物品、方块、效果、结构、群系、兴趣点和规则数据。首次准备期间页面会显示状态并自动刷新；失败会记入后端日志，等待冷却后可以重试。旧版数据的生成需要该版本的官方 server/client JAR；若 JAR 无法提供足够的精确规则信息，则不伪造规则。旧混淆版可能没有自动规则列表。

Compose overlay 声明的 `mc_version_data` 命名卷必须保留，否则重建或更换后端容器会重新生成数据。首次生成要求 backend-ts 容器能访问 Mojang 元数据、JAR 和资源下载域名，且卷对容器的 `node` 用户可写；生成过程串行运行 Java/Python，使用临时目录后再发布，需预留下载、解包和报告所需的磁盘空间。已有注册表不会被重新生成的数据覆盖，已有版本可只补缺失的规则文件。

可选客户端渲染增强包放在该命名卷对应的数据根目录下的 `rendered/<精确版本>/`，含现有导入器要求的 `export-manifest.json` 和 `icons/`。只有该版本首次生成基础数据时才会合并；版本、条目、PNG 尺寸或 SHA-256 校验失败会记录警告并回退到 vanilla 图标。替换或补充已有目录时，应另行按项目的渲染图标导入流程维护，不要直接覆盖正在使用的数据文件。此机制只读取已经导出的文件，不会在服务器上运行客户端模组或自动从玩家电脑传输资源。

本配置源自真实 Java 25 / Minecraft 26.4 迁移。已核验独立进程归属、协议状态、玩家查询、权限及 React 页面。原生备份恢复、崩溃恢复、重启后启动、真实客户端入服和负载测试须按目标环境继续验收。

`native-data/`、`migration-backups/`、`native-migration-current` 和 `.env` 由本机维护。Git 与镜像构建忽略这些目录和文件。

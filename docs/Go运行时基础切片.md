# Go 运行时基础切片

> 本文记录 PR #1 的健康探测基础。后续原生能力、单 Linux 主机部署与实际验证边界见 [原生 Java 运行时](./原生Java运行时.md)；下文的“尚未实现”描述仅限 PR #1。

PR #1 最初建立可选 Go 服务、后端鉴权探测和 CLI 基础，供后续逐步替换 MCSManager。后续 PR #2 增加 Go 原生 Java 实例管理，Fastify 接入说明见[原生 Java 运行时](./原生Java运行时.md)。默认配置仍不启用该运行层；Python/FastAPI 回退路径与 Vue 入口继续保留，默认前端/API 使用 React、TypeScript/Fastify、PostgreSQL 和 Nginx。

## 运行和部署

Go 代码位于 `runtime/`，使用 Go 1.25 标准库，无第三方 Go 依赖。服务默认监听 `127.0.0.1:8090`，必须设置随机的 32 字符以上 `MC_RUNTIME_TOKEN`；可用 `MC_RUNTIME_LISTEN` 改监听地址。`GET /healthz` 是不含业务信息的公开存活探测；`GET /v1/health` 需要 `Authorization: Bearer <token>`，返回服务名称、API 版本、状态和真实能力列表。设置 `MC_RUNTIME_DATA` 和 `MC_RUNTIME_JAVA` 后还会开放原生实例管理 API。

本地分别启动 Go 服务和现有后端：

```sh
cd runtime
# 在环境中配置 MC_RUNTIME_TOKEN；不要将真实密钥写入脚本或 Git。
go run ./cmd/mc-runtime
```

Fastify 设置 `RUNTIME_URL=http://127.0.0.1:8090` 和 `MC_RUNTIME_TOKEN=<同一个密钥>` 后，已登录的 admin/viewer 都能访问 `GET /api/v1/runtime/health`；未配置时原生路由保持关闭，服务不可达、鉴权失败、重定向或响应不兼容时返回脱敏错误。该探测不影响原有 `/api/v1/health`。

Compose 默认使用 TypeScript/Fastify，基础配置不启动 Go runtime。要启用 Fastify 原生运行时 API，在根目录 `.env` 设置 `RUNTIME_URL=http://runtime:8090`、`MC_RUNTIME_TOKEN=<随机密钥>` 和 `MC_RUNTIME_DATA_PATH=<绝对数据目录>` 后，加入原生 Compose 覆盖：

```sh
docker compose -f compose.yaml -f compose.native.yaml --profile runtime up -d --build
docker compose -f compose.yaml -f compose.native.yaml --profile runtime ps
```

该部署通过同一个 session cookie 和独立 runtime bearer token 鉴权；React 和 CLI 都调用 Fastify 的 `/api/v1/runtime/...`，Go 服务地址与 token 只保存在服务端环境变量中。不要只启动 `runtime` profile 而不使用 `compose.native.yaml`，否则 Java 数据目录和游戏端口未配置。

默认 Go 镜像以非 root 用户、只读文件系统运行，无宿主机端口、实例目录、Docker socket 或 Java 依赖；native 覆盖才会增加持久实例目录、游戏端口和 Java 21。镜像内含两个二进制和 CA 证书。`/healthz` 通过只证明 Go HTTP 服务存活，Fastify 鉴权探测用于检查共享密钥和协议是否匹配。服务间 HTTP 仅适用于可信的单机 Compose 网络；跨主机连接需要可信 HTTPS 入口。

禁用时停用上述覆盖组合并按 README 启动默认 Compose。没有数据库模型或 Alembic 变更，不迁移、重命名或删除 MCSManager 数据，旧节点、API 和前端继续使用原路径。不要将 MCSManager Panel URL 填入 `RUNTIME_URL`。

## CLI 协议

```sh
cd runtime
go build -o /tmp/mcctl ./cmd/mcctl
# 通过环境或密钥管理器提供 MC_MANAGER_USERNAME、MC_MANAGER_PASSWORD。
# 生产环境 MC_MANAGER_URL 必须使用已有 HTTPS 面板入口。
/tmp/mcctl --url https://mc.example.com health
/tmp/mcctl --url https://mc.example.com players 1
/tmp/mcctl --url https://mc.example.com kick 1 Steve --confirm
```

也可通过 `MC_MANAGER_URL` 指定后端根地址，默认 `http://127.0.0.1:8000`。`--url` 放在子命令之前；ID 是现有后端的服务器 ID。每次调用先登录，Cookie 只存在进程内存，不写磁盘。生产 Cookie 要求 HTTPS。CLI 不直接持有运行时密钥，不接受密码命令行参数，不跟随重定向，也不会重试写请求。

`health` 走 CLI → Fastify → Go，是本片无 MCSManager 依赖的基础连通性闭环。`players` 和 `kick` 复用旧业务接口，**仍依赖已配置的 MCSManager**。查询可供 viewer 使用；踢出必须有 admin 权限且显式传入 `--confirm`，缺少确认时零网络请求。玩家名、权限和最终游戏命令仍由后端验证。成功只代表后端接受提交，不证明游戏内动作完成；玩家响应的 `refreshed=false` 表示本次在线名单未确认，不可当作确定无人在线。原始控制台、批量命令和其他写操作未暴露为 CLI。

stdout 始终是一行 JSON，成功例：`{"schema_version":1,"ok":true,"data":{...}}`；失败例：`{"schema_version":1,"ok":false,"error":{"code":"AUTH","message":"..."}}`。版本字段用于后续兼容；CLI 错误不输出远端响应正文或凭据。退出码约定：

| 退出码 | 含义 |
| --- | --- |
| 0 | 请求成功，详见 data 中的业务状态 |
| 1 | 连接、响应协议或上游服务失败（包括运行时未启用） |
| 2 | 参数、缺少确认或本地配置错误 |
| 3 | 身份认证或权限拒绝 |
| 4 | 后端拒绝请求或未确认命令提交 |

网络错误时写请求可能已经提交，人工核对后再决定是否重试。

## 后续切片与验收边界

PR #1 当时仅实现健康探测。后续原生实例登记、Java 启停、stdin、增量日志、停服备份/恢复和原生玩家查询见[单 Linux 主机原生 Java 运行时](./原生Java运行时.md)；Fastify 接入默认关闭，Linux fixture 合同不代表真实 Minecraft 实机验收。MCP 工具服务器未实现；ACP 仅用于稳定管理 API 之后的面板内 Agent 会话。

验证命令：在 `runtime` 执行 `go test ./...`、`go vet ./...`、`go build ./...`；Linux CI 额外运行 race 检查和镜像构建。后端沿用 Ruff / pytest，前端沿用 Vitest / TypeScript / Vite 构建。真实 Minecraft、备份恢复与原有 MCSManager 的实机联调不属于本片已验证能力。

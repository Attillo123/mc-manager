# Go 运行时基础切片

> 本文记录 PR #1 的健康探测基础。后续原生能力、单 Linux 主机部署与实际验证边界见 [原生 Java 运行时](./原生Java运行时.md)；下文的“尚未实现”描述仅限 PR #1。

本次只交付可选的 Go 服务、后端鉴权探测和 CLI 基础，供后续逐步替换 MCSManager。它不是 Minecraft 进程管理器；`capabilities` 仅返回 `["health"]`。Python 3.12 / FastAPI / SQLAlchemy / Alembic、Vue 3 / TypeScript / Vite / Pinia、PostgreSQL / Nginx 均保留，未升级现有依赖。

## 运行和部署

Go 代码位于 `runtime/`，使用 Go 1.25 标准库，无第三方 Go 依赖。服务默认监听 `127.0.0.1:8090`，必须设置随机的 32 字符以上 `MC_RUNTIME_TOKEN`；可用 `MC_RUNTIME_LISTEN` 改监听地址。`GET /healthz` 是不含业务信息的公开存活探测；`GET /v1/health` 需要 `Authorization: Bearer <token>`，返回服务名称、API 版本、状态和真实能力列表。其余管理 API 尚未实现。

本地分别启动 Go 服务和现有后端：

```sh
cd runtime
# 在环境中配置 MC_RUNTIME_TOKEN；不要将真实密钥写入脚本或 Git。
go run ./cmd/mc-runtime
```

后端设置 `RUNTIME_URL=http://127.0.0.1:8090`、`RUNTIME_TOKEN=<同一个密钥>`，然后按 README 启动。已登录的 admin/viewer 都能访问 `GET /api/v1/runtime/health`；未配置时返回 503 `RUNTIME_DISABLED`，服务不可达、鉴权失败、重定向或响应不兼容时返回脱敏的 502 `RUNTIME_UNAVAILABLE`。探测超时 5 秒，不影响原有 `/api/v1/health`。

Compose 默认使用 TypeScript/Fastify。当前 `/api/v1/runtime` 和 `/api/v1/runtime/instances` 代理由 FastAPI 提供；Fastify 接入尚未合并。要使用 Compose 原生运行时 API，在根目录 `.env` 设置 `RUNTIME_URL=http://runtime:8090`、`MC_RUNTIME_TOKEN=<随机密钥>` 和 `MC_RUNTIME_DATA_PATH=<绝对数据目录>` 后，组合 FastAPI 回退与原生镜像配置：

```sh
docker compose -f compose.yaml -f compose.fastapi-rollback.yaml -f compose.native.yaml --profile fastapi-rollback --profile runtime up -d --build
docker compose -f compose.yaml -f compose.fastapi-rollback.yaml -f compose.native.yaml --profile fastapi-rollback --profile runtime ps
```

这会在该部署中使用 FastAPI 作为 `/api/` 上游；Fastify 原生运行时接入合并前，直接启用 `runtime` profile 不会让默认 Fastify API 自动获得 Go 管理路由。恢复默认 TypeScript 部署时，停用该组合并按 README 启动默认 Compose。

Go 镜像以非 root 用户、只读文件系统运行，无宿主机端口、实例目录、Docker socket 或 Java 依赖。镜像内含两个二进制和 CA 证书。`/healthz` 通过只证明 Go HTTP 服务存活，后端鉴权探测用于检查共享密钥和协议是否匹配。服务间 HTTP 仅适用于可信的单机 Compose 网络；跨主机连接需要可信 HTTPS 入口。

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

`health` 走 CLI → FastAPI → Go，是本片无 MCSManager 依赖的基础连通性闭环。`players` 和 `kick` 复用旧业务接口，**仍依赖已配置的 MCSManager**。查询可供 viewer 使用；踢出必须有 admin 权限且显式传入 `--confirm`，缺少确认时零网络请求。玩家名、权限和最终游戏命令仍由后端验证。成功只代表后端接受提交，不证明游戏内动作完成；玩家响应的 `refreshed=false` 表示本次在线名单未确认，不可当作确定无人在线。原始控制台、批量命令和其他写操作未暴露为 CLI。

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

尚未实现原生实例登记/创建、Java 启停、stdin、日志流、停服备份/恢复，以及原生运行时玩家查询；不能用此 PR 宣称完整无 MCSManager 的游戏管理闭环。后续先引入独立的运行时实例标识与适配器边界，再加入 Linux 子进程监管、路径限制、停服互斥和恢复流程，并用真实 Java 服务端验收。届时需要明确用户提供的 JAR、版本匹配的 Java、EULA 同意、持久化目录和游戏端口。MCP 工具服务器随后增加；ACP 仅用于稳定管理 API 之后的面板内 Agent 会话。

验证命令：在 `runtime` 执行 `go test ./...`、`go vet ./...`、`go build ./...`；Linux CI 额外运行 race 检查和镜像构建。后端沿用 Ruff / pytest，前端沿用 Vitest / TypeScript / Vite 构建。真实 Minecraft、备份恢复与原有 MCSManager 的实机联调不属于本片已验证能力。

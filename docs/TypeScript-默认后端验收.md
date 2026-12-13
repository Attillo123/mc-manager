# TypeScript/Fastify 默认后端切换

本次将生产 Docker Compose 的 Nginx `/api/` 默认上游切到 Fastify，并在该配置中启用已迁移的 auth/users、nodes/servers、lifecycle、catalog、commands、shared-game 和 backups 模块。`GET /api/v1/health` 也由 Fastify 提供。API URL、DTO、会话 Cookie、Alembic schema 和 PostgreSQL 数据保持原有合同。

独立的一次性迁移服务使用现有 Python Alembic，生产 Compose 默认不启动 FastAPI API 容器。FastAPI 只在 `fastapi-rollback` profile 中作为回退服务启用。Compose 设置所有 `*_OWNER=typescript`，Nginx 对 API 请求只使用 Fastify 上游，不配置失败后自动重试到 FastAPI。

## PostgreSQL 角色

TypeScript 运行时只使用两个独立账号。`mc_manager_auth` 可管理 `users` 并读取实例列表所需列；`mc_manager_nodes` 可管理节点、实例和已有 `backup_jobs` 状态。两个角色均不可建库、建角色、创建 schema 或担任超级用户。一次性 Compose 服务 `provision-ts-roles` 在 FastAPI 完成 Alembic 后运行，要求该应用 PostgreSQL 的管理员连接可创建角色。

根目录 `.env` 需要 `TS_AUTH_PASSWORD` 和 `TS_NODES_PASSWORD` 两个 64 位小写十六进制随机密码。脚本可重复运行，会核验角色没有成员关系或数据库对象所有权，再重置固定的最小授权。它会撤销该应用专用数据库 `public` schema 对 `PUBLIC` 的 CREATE 权限。其他应用不要共享此数据库。

## 切换与验证

切换前备份 PostgreSQL 和 `.env`，保留原 `APP_SECRET_KEY`、`APP_ENCRYPTION_KEY`、数据库卷。暂停写操作，确认备份任务没有处于 `queued` 或 `running`；未知结果按备份手册核对远端文件。升级已有 Compose 时先优雅停止旧 FastAPI 写方以释放 PostgreSQL advisory locks，再检查并启动新配置：

```powershell
docker compose --profile fastapi-rollback stop backend
docker compose config --quiet
docker compose up --build -d
```

检查 `backend` 完成 Alembic、`provision-ts-roles` 以退出码 0 完成、`backend-ts` 通过 `/api/v1/health` 健康检查，再从 React 登录、读取节点/实例，并使用已经存在的管理员账号。旧用户密码和加密节点凭据继续使用原签名密钥和 Fernet 密钥。

Windows 本地 SQLite 开发仍用 Python FastAPI，不从 SQLite 自动复制数据到 PostgreSQL，也不会自动启动 Fastify。真实生产库、生产 Panel 和 Minecraft 节点尚未在本 PR 中验证。

## FastAPI 回退

先停止 TypeScript 写方，释放 PostgreSQL advisory locks，再启用 Python 所有权与 FastAPI Nginx 上游：

```powershell
docker compose stop backend-ts
docker compose --profile fastapi-rollback -f compose.yaml -f compose.fastapi-rollback.yaml config --quiet
docker compose --profile fastapi-rollback -f compose.yaml -f compose.fastapi-rollback.yaml up --build -d
```

回退复用相同 PostgreSQL 数据卷、管理员记录、Cookie 签名密钥、Fernet 密钥和备份任务表。不要同时启动两个写入负责人。恢复 TypeScript 默认时，用原始 `compose.yaml` 重建服务。

## 验收

- [ ] TypeScript 角色初始化、默认 Fastify API、React 登录和业务请求由 Linux Docker Compose CI 验证。
- [ ] 同一隔离 Compose 数据库完成 FastAPI 回退，再验证会话和实例列表。
- [ ] 生产副本 schema 漂移、已有生产角色权限、真实节点/Panel 和备份归档由运维切换前另行核对。

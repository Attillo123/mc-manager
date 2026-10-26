# Minecraft 服务器管理面板

项目开发严格按照 [开发阶段文档](./开发阶段文档.md) 进行。

## 本地开发

### 后端

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e .
Copy-Item .env.example .env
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


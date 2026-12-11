"""Real FastAPI + auth + isolated SQLite, only the remote Panel is a fixture.

Runs on loopback and never touches the configured development/production DB.
"""
import asyncio
import os
import sys
import tempfile
from pathlib import Path

temporary = tempfile.TemporaryDirectory(prefix="mc-manager-react-e2e-")
os.environ.update(
    APP_ENV="test",
    APP_SECRET_KEY="react-e2e-fixture-secret-key-at-least-32",
    APP_ENCRYPTION_KEY="",
    DATABASE_URL=f"sqlite+aiosqlite:///{Path(temporary.name).as_posix()}/test.db",
    BACKEND_CORS_ORIGINS="http://127.0.0.1:5174,http://127.0.0.1:4174,http://127.0.0.1:5173",
    INITIAL_ADMIN_USERNAME="",
    INITIAL_ADMIN_PASSWORD="",
)
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

import uvicorn  # noqa: E402
from app.core.crypto import encrypt_secret  # noqa: E402
from app.core.database import Base, SessionFactory, engine  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.main import app  # noqa: E402
from app.models.mcsm_node import McsmNode  # noqa: E402
from app.models.server_instance import ServerInstance  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services.mcsm_client import McsmApiError, McsmClient, RemoteInstanceDetail  # noqa: E402


async def seed():
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with SessionFactory() as db:
        for name, role in (("preview-admin", "admin"), ("preview-viewer", "viewer")):
            db.add(User(username=name, role=role, password_hash=hash_password("preview-only-password")))
        node = McsmNode(name="Fixture node", base_url="https://panel.invalid", api_key_encrypted=encrypt_secret("fixture-key"))
        db.add(node)
        await db.flush()
        db.add(ServerInstance(node_id=node.id, remote_daemon_id="fixture-daemon", remote_instance_id="live", name="Fixture survival", last_status="0"))
        db.add(ServerInstance(node_id=node.id, remote_daemon_id="fixture-daemon", remote_instance_id="offline", name="Cached offline", last_status="0"))
        await db.commit()


async def remote_detail(self, daemon_id, instance_id):
    if instance_id == "offline":
        raise McsmApiError("测试远端不可用，展示本地缓存", code="REMOTE_AUTH_FAILED")
    return RemoteInstanceDetail(
        daemon_id=daemon_id, instance_id=instance_id,
        name="Fixture survival", instance_type="minecraft/java", reported_version=None,
        status="3", current_players=0, max_players=20, process_info={"cpu": 0}, disk_usage=0,
    )


McsmClient.get_instance_detail = remote_detail
asyncio.run(seed())
try:
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("E2E_API_PORT", "18001")))
finally:
    temporary.cleanup()

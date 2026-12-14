"""Isolated contract HTTP service: real FastAPI/auth/database, fixture Panel only."""
import asyncio
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

import jwt
import uvicorn
from app.core.crypto import encrypt_secret
from app.core.database import SessionFactory
from app.core.security import hash_password
from app.main import app
from app.models.mcsm_node import McsmNode
from app.models.server_instance import ServerInstance
from app.models.user import User
from app.services.mcsm_client import McsmApiError, McsmClient, RemoteInstanceDetail
from fastapi.responses import JSONResponse, RedirectResponse

if os.environ.get('AUTH_CONTRACT_BASELINE') == '1':
    # Isolated sequential baseline replay only; never a deployment entrypoint.
    from app.api.auth import router as auth_router
    from app.api.users import router as users_router
    app.include_router(auth_router, prefix='/api/v1')
    app.include_router(users_router, prefix='/api/v1')

if os.environ.get('NODES_CONTRACT_BASELINE') == '1':
    from app.api import servers as baseline_servers
    from app.api.nodes import router as nodes_router
    from app.core.config import get_settings
    baseline_settings = get_settings().model_copy(update={'nodes_owner': 'python'})
    baseline_servers.get_settings = lambda: baseline_settings
    app.include_router(nodes_router, prefix='/api/v1')
    app.include_router(baseline_servers.discovery_router, prefix='/api/v1')
elif os.environ.get('NODES_CONTRACT') == '1':
    from app.api import servers as delegate_servers
    from app.core.config import get_settings
    delegate_settings = get_settings()

    def nodes_fixture_settings():
        state = json.loads(Path(os.environ['PILOT_TEST_CONTROL']).read_text(encoding='utf-8'))
        return delegate_settings.model_copy(update={'nodes_service_origin': 'http://127.0.0.1:18998'}) if state.get('delegate_offline') else delegate_settings

    delegate_servers.get_settings = nodes_fixture_settings

if os.environ.get('LIFECYCLE_CONTRACT_BASELINE') == '1':
    from app.api.servers import router as lifecycle_router
    app.include_router(lifecycle_router, prefix='/api/v1')

if os.environ.get('CATALOG_CONTRACT_BASELINE') == '1':
    from app.api.catalog import router as catalog_router
    from app.api.tools import options_router
    app.include_router(catalog_router, prefix='/api/v1')
    app.include_router(options_router, prefix='/api/v1')

if os.environ.get('COMMANDS_CONTRACT_BASELINE') == '1':
    # Remove non-executing production method placeholders only for sequential
    # old/new replay; the real ownership-mode restart retains them.
    app.router.routes[:] = [route for route in app.router.routes if type(getattr(route, 'endpoint', None)).__name__ != 'CommandMethodOnly']
    from app.api.players import commands_router as player_commands_router
    from app.api.tools import commands_router as tool_commands_router
    app.include_router(player_commands_router,prefix='/api/v1')
    app.include_router(tool_commands_router,prefix='/api/v1')

if os.environ.get('SHARED_GAME_CONTRACT_BASELINE') == '1':
    app.router.routes[:] = [route for route in app.router.routes if getattr(route, 'name', '') != 'shared_method_only']
    from app.api.gamerules import router as shared_rules
    from app.api.players import router as shared_players
    from app.api.tools import router as shared_tools
    from app.api.whitelist import router as shared_whitelist
    for shared_router in (shared_players, shared_tools, shared_rules, shared_whitelist):
        app.include_router(shared_router, prefix='/api/v1')

if os.environ.get('BACKUPS_CONTRACT_BASELINE') == '1':
    app.router.routes[:] = [route for route in app.router.routes if getattr(route, 'name', '') != 'backups_method_only']
    from app.api.backups import router as backups_router
    app.include_router(backups_router, prefix='/api/v1')

audit = Path(os.environ["PILOT_TEST_AUDIT"])
control = Path(os.environ["PILOT_TEST_CONTROL"])


def record(event):
    with audit.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(event, ensure_ascii=False) + "\n")


@app.middleware("http")
async def fixture_observability(request, call_next):
    record({"method": request.method, "path": request.scope["raw_path"].decode(),
            "identity_headers": any(name in request.headers for name in ("x-user", "x-role", "x-auth-url"))})
    mode = json.loads(control.read_text(encoding="utf-8")) if control.exists() else {}
    if request.url.path == "/api/v1/auth/me" and mode.get("auth"):
        if mode["auth"] == "timeout":
            await asyncio.sleep(0.8)
        elif mode["auth"] == "redirect":
            return RedirectResponse("http://127.0.0.1:18999/never-follow", status_code=307)
        elif mode["auth"] == "malformed":
            return JSONResponse({"secret": "fixture-upstream-secret"})
        else:
            return JSONResponse({"secret": "fixture-upstream-secret"}, status_code=503)
    response = await call_next(request)
    response.headers["X-API-Implementation"] = "fastapi-fixture"
    return response


async def remote_detail(self, daemon_id, instance_id):
    record({"remote": "get_instance_detail", "instance": instance_id})
    if instance_id == "offline":
        raise McsmApiError("测试远端不可用，展示本地缓存", code="REMOTE_AUTH_FAILED")
    return RemoteInstanceDetail(
        daemon_id=daemon_id, instance_id=instance_id, name="Fixture survival",
        instance_type="minecraft/java", reported_version=None, status="0" if json.loads(Path(os.environ['PILOT_TEST_CONTROL']).read_text(encoding='utf-8')).get('backup_stopped', True) else "3",
        current_players=0, max_players=20, process_info={"cpu": 0}, disk_usage=0,
    )


async def seed(browser=False):
    async with SessionFactory() as db:
        if browser:
            node = McsmNode(name="Fixture node", base_url=os.environ.get('PANEL_FIXTURE_ORIGIN', 'https://panel.invalid'), api_key_encrypted=encrypt_secret("fixture-key"))
            db.add(node)
            await db.flush()
            db.add(ServerInstance(node_id=node.id, remote_daemon_id="fixture-daemon", remote_instance_id="live", name="Fixture survival", last_status="0"))
            db.add(ServerInstance(node_id=node.id, remote_daemon_id="fixture-daemon", remote_instance_id="offline", name="Cached offline", last_status="0"))
        else:
            for name, role, active in (("preview-admin", "admin", True), ("preview-viewer", "viewer", True),
                                      ("preview-disabled", "viewer", False), ("preview-deleted", "viewer", True)):
                db.add(User(username=name, role=role, is_active=active, password_hash=hash_password("preview-only-password")))
        await db.commit()


if __name__ == "__main__":
    if "--seed" in sys.argv or "--browser-seed" in sys.argv:
        asyncio.run(seed("--browser-seed" in sys.argv))
    elif "--expired" in sys.argv:
        print(jwt.encode({"sub": "preview-admin", "exp": 1}, os.environ["APP_SECRET_KEY"], algorithm="HS256"))
    else:
        if os.environ.get('NODES_CONTRACT') != '1':
            McsmClient.get_instance_detail = remote_detail
        if os.environ.get('BACKUPS_CONTRACT') == '1':
            async def backup_directories(self, daemon_id, instance_id):
                data = await self._request('GET', '/api/files/list', {'daemonId': daemon_id, 'uuid': instance_id, 'target': '/', 'page': 0, 'page_size': 100})
                return [row['name'] for row in data.get('items', []) if row.get('type') == 0]

            async def backup_read_file(self, daemon_id, instance_id, target):
                return await self._request('PUT', '/api/files/', {'daemonId': daemon_id, 'uuid': instance_id}, json={'target': target})

            async def backup_compress(self, daemon_id, instance_id, archive, directories):
                await self._request('POST', '/api/files/compress', {'daemonId': daemon_id, 'uuid': instance_id}, json={'type': 1, 'code': 'utf-8', 'source': archive, 'targets': [f'/{name}' for name in directories]}, timeout=1800.0)

            async def backup_file_status(self, daemon_id, instance_id):
                return await self._request('GET', '/api/files/status', {'daemonId': daemon_id, 'uuid': instance_id})

            McsmClient.file_status = backup_file_status
            McsmClient.list_root_directories = backup_directories
            McsmClient.read_file = backup_read_file
            McsmClient.compress_backup = backup_compress
        uvicorn.run(app, host="127.0.0.1", port=8000)

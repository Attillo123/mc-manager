from contextlib import asynccontextmanager
from functools import partial

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select, text
from starlette.requests import Request
from starlette.routing import Route

from app.api.auth import router as auth_router
from app.api.backups import router as backups_router
from app.api.catalog import router as catalog_router
from app.api.gamerules import router as gamerules_router
from app.api.health import router as health_router
from app.api.native import router as native_router
from app.api.nodes import router as nodes_router
from app.api.players import commands_router as player_commands_router
from app.api.players import router as players_router
from app.api.runtime import router as runtime_router
from app.api.servers import discovery_router, list_router
from app.api.servers import router as servers_router
from app.api.tools import commands_router as tool_commands_router
from app.api.tools import options_router
from app.api.tools import router as tools_router
from app.api.users import router as users_router
from app.api.whitelist import router as whitelist_router
from app.core.config import get_settings
from app.core.database import SessionFactory, close_database, engine
from app.core.http_errors import install_http_handling
from app.core.security import hash_password
from app.models.user import User
from app.services.backup_service import close_backup_tasks


@asynccontextmanager
async def lifespan(_: FastAPI):
    writer_lock = None
    nodes_lock = None
    lifecycle_lock = None
    commands_lock = None
    shared_game_lock = None
    backup_lock = None
    if settings.auth_users_owner == 'python' and engine.dialect.name == 'postgresql':
        writer_lock = await engine.connect()
        if not await writer_lock.scalar(text('SELECT pg_try_advisory_lock(736301, 3)')):
            await writer_lock.close()
            raise RuntimeError('Auth/users writer already running')
    if settings.nodes_owner == 'python' and engine.dialect.name == 'postgresql':
        nodes_lock = await engine.connect()
        if not await nodes_lock.scalar(text('SELECT pg_try_advisory_lock(736301, 4)')):
            await nodes_lock.close()
            raise RuntimeError('Node writer already running')
    if settings.lifecycle_owner == 'python' and engine.dialect.name == 'postgresql':
        lifecycle_lock = await engine.connect()
        if not await lifecycle_lock.scalar(text('SELECT pg_try_advisory_lock(736301, 5)')):
            await lifecycle_lock.close()
            raise RuntimeError('Lifecycle executor already running')
    if settings.commands_owner == 'python' and engine.dialect.name == 'postgresql':
        commands_lock=await engine.connect()
        if not await commands_lock.scalar(text('SELECT pg_try_advisory_lock(736301,6)')):
            await commands_lock.close()
            raise RuntimeError('Game command executor already running')
    if settings.shared_game_owner == 'python' and engine.dialect.name == 'postgresql':
        shared_game_lock = await engine.connect()
        if not await shared_game_lock.scalar(text('SELECT pg_try_advisory_lock(736301,7)')):
            await shared_game_lock.close()
            raise RuntimeError('Shared game executor already running')
    if settings.backups_owner == 'python' and engine.dialect.name == 'postgresql':
        backup_lock = await engine.connect()
        if not await backup_lock.scalar(text('SELECT pg_try_advisory_lock(736301, 8)')):
            await backup_lock.close()
            if shared_game_lock is not None:
                await shared_game_lock.execute(text('SELECT pg_advisory_unlock(736301,7)'))
                await shared_game_lock.close()
            if commands_lock is not None:
                await commands_lock.execute(text('SELECT pg_advisory_unlock(736301,6)'))
                await commands_lock.close()
            if lifecycle_lock is not None:
                await lifecycle_lock.execute(text('SELECT pg_advisory_unlock(736301, 5)'))
                await lifecycle_lock.close()
            if nodes_lock is not None:
                await nodes_lock.execute(text('SELECT pg_advisory_unlock(736301, 4)'))
                await nodes_lock.close()
            if writer_lock is not None:
                await writer_lock.execute(text('SELECT pg_advisory_unlock(736301, 3)'))
                await writer_lock.close()
            raise RuntimeError('Backup task owner already running')
    if settings.auth_users_owner == 'python' and settings.initial_admin_username and settings.initial_admin_password:
        async with SessionFactory() as db:
            existing = await db.scalar(select(User).where(User.username == settings.initial_admin_username))
            if existing is None:
                db.add(User(username=settings.initial_admin_username, password_hash=hash_password(settings.initial_admin_password), role="admin"))
                await db.commit()
    try:
        yield
    finally:
        await close_backup_tasks()
        if backup_lock is not None:
            await backup_lock.execute(text('SELECT pg_advisory_unlock(736301, 8)'))
            await backup_lock.close()
        if shared_game_lock is not None:
            await shared_game_lock.execute(text('SELECT pg_advisory_unlock(736301,7)'))
            await shared_game_lock.close()
        if commands_lock is not None:
            await commands_lock.execute(text('SELECT pg_advisory_unlock(736301,6)'))
            await commands_lock.close()
        if lifecycle_lock is not None:
            await lifecycle_lock.execute(text('SELECT pg_advisory_unlock(736301, 5)'))
            await lifecycle_lock.close()
        if nodes_lock is not None:
            await nodes_lock.execute(text('SELECT pg_advisory_unlock(736301, 4)'))
            await nodes_lock.close()
        if writer_lock is not None:
            await writer_lock.execute(text('SELECT pg_advisory_unlock(736301, 3)'))
            await writer_lock.close()
        await close_database()


settings = get_settings()
app = FastAPI(title=settings.app_name, version="0.1.0", lifespan=lifespan)
install_http_handling(app)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.backend_cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(health_router, prefix="/api/v1")
app.include_router(runtime_router, prefix="/api/v1")
app.include_router(native_router, prefix="/api/v1")
if settings.nodes_owner == 'python':
    app.include_router(nodes_router, prefix="/api/v1")
app.include_router(list_router, prefix='/api/v1')
if settings.nodes_owner == 'python':
    app.include_router(discovery_router, prefix='/api/v1')
if settings.lifecycle_owner == 'python':
    app.include_router(servers_router, prefix="/api/v1")
if settings.shared_game_owner == 'python':
    app.include_router(tools_router, prefix="/api/v1")
if settings.catalog_owner == 'python':
    app.include_router(options_router, prefix="/api/v1")
if settings.shared_game_owner == 'python':
    app.include_router(players_router, prefix="/api/v1")
if settings.commands_owner == 'python':
    app.include_router(player_commands_router,prefix='/api/v1')
    app.include_router(tool_commands_router,prefix='/api/v1')
else:
    # Keep the original 405 boundary for methods that Nginx leaves in Python;
    # none of these placeholders can execute a game command.
    class CommandMethodOnly:
        async def __call__(self, scope, receive, send):
            raise HTTPException(405, detail="Method Not Allowed", headers={"Allow": "POST"})

    for action in ("give", "effect", "teleport", "fill"):
        app.router.routes.append(Route(f"/api/v1/servers/{{server_id}}/tools/{action}", CommandMethodOnly()))
    for action in ("kick", "ban", "pardon", "message"):
        app.router.routes.append(Route(f"/api/v1/servers/{{server_id}}/players/{{player}}/{action}", CommandMethodOnly()))
if settings.shared_game_owner == 'python':
    app.include_router(gamerules_router, prefix="/api/v1")
    app.include_router(whitelist_router, prefix="/api/v1")
else:
    async def shared_method_only(_: Request, allow: str):
        raise HTTPException(405, detail="Method Not Allowed", headers={"Allow": allow})

    for shared_path, shared_allow in (
        ("players", "GET"), ("tools/locate", "POST"), ("gamerules", "GET"),
        ("gamerules/{rule_name}", "GET"), ("whitelist", "GET"),
        ("whitelist/on", "POST"), ("whitelist/off", "POST"),
        ("whitelist/reload", "POST"), ("whitelist/players", "POST"),
        ("whitelist/players/{player}", "DELETE"),
    ):
        app.router.routes.append(Route(
            f"/api/v1/servers/{{server_id}}/{shared_path}",
            partial(shared_method_only, allow=shared_allow),
            methods=shared_allow.split(","),
            name="shared_method_only",
        ))
if settings.backups_owner == 'python':
    app.include_router(backups_router, prefix="/api/v1")
else:
    async def backups_method_only(_: Request, allow: str):
        raise HTTPException(405, detail="Method Not Allowed", headers={"Allow": allow})

    for backup_path, backup_allow in (
        ("backup/capability", "GET"), ("backups", "GET"),
        ("backup/{job_id}", "GET"), ("backup", "POST"),
    ):
        app.router.routes.append(Route(
            f"/api/v1/servers/{{server_id}}/{backup_path}",
            partial(backups_method_only, allow=backup_allow),
            methods=backup_allow.split(","),
            name="backups_method_only",
        ))
if settings.catalog_owner == 'python':
    app.include_router(catalog_router, prefix="/api/v1")
if settings.auth_users_owner == 'python':
    app.include_router(auth_router, prefix="/api/v1")
    app.include_router(users_router, prefix="/api/v1")


@app.get("/", tags=["system"])
async def root() -> dict[str, str]:
    return {"name": settings.app_name, "version": app.version}

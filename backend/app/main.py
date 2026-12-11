from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select

from app.api.auth import router as auth_router
from app.api.backups import router as backups_router
from app.api.catalog import router as catalog_router
from app.api.gamerules import router as gamerules_router
from app.api.health import router as health_router
from app.api.native import router as native_router
from app.api.nodes import router as nodes_router
from app.api.players import router as players_router
from app.api.runtime import router as runtime_router
from app.api.servers import router as servers_router
from app.api.tools import router as tools_router
from app.api.users import router as users_router
from app.api.whitelist import router as whitelist_router
from app.core.config import get_settings
from app.core.database import SessionFactory, close_database
from app.core.http_errors import install_http_handling
from app.core.security import hash_password
from app.models.user import User
from app.services.backup_service import close_backup_tasks


@asynccontextmanager
async def lifespan(_: FastAPI):
    if settings.initial_admin_username and settings.initial_admin_password:
        async with SessionFactory() as db:
            existing = await db.scalar(select(User).where(User.username == settings.initial_admin_username))
            if existing is None:
                db.add(User(username=settings.initial_admin_username, password_hash=hash_password(settings.initial_admin_password), role="admin"))
                await db.commit()
    yield
    await close_backup_tasks()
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
app.include_router(nodes_router, prefix="/api/v1")
app.include_router(servers_router, prefix="/api/v1")
app.include_router(tools_router, prefix="/api/v1")
app.include_router(players_router, prefix="/api/v1")
app.include_router(gamerules_router, prefix="/api/v1")
app.include_router(whitelist_router, prefix="/api/v1")
app.include_router(backups_router, prefix="/api/v1")
app.include_router(catalog_router, prefix="/api/v1")
app.include_router(auth_router, prefix="/api/v1")
app.include_router(users_router, prefix="/api/v1")


@app.get("/", tags=["system"])
async def root() -> dict[str, str]:
    return {"name": settings.app_name, "version": app.version}

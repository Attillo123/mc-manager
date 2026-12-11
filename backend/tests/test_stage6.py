import asyncio
import json
import os
import subprocess
import sys
from types import SimpleNamespace
from zipfile import ZipFile

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.dependencies import get_current_user
from app.core.config import Settings
from app.core.database import Base, get_db
from app.core.http_errors import install_http_handling
from app.core.security import hash_password
from app.enrich_version_data import enrich
from app.main import app
from app.models.user import User
from app.schemas.node import NodeCreate
from app.services import version_data_service as versions
from app.services.mcsm_client import McsmApiError, McsmClient

PNG = b"\x89PNG\r\n\x1a\nfixture"


@pytest.fixture
def registries(tmp_path, monkeypatch):
    root = tmp_path / "original"
    folder = root / "26.3"
    folder.mkdir(parents=True)
    (folder / "manifest.json").write_text(json.dumps({"version": "26.3", "source": "synthetic fixture", "command_profile": "java-1.20+"}))
    for category in versions.CATEGORIES:
        identifier = "minecraft:speed" if category == "effects" else "minecraft:diamond"
        rows = [{"id": identifier}]
        if category == "items":
            rows += [{"id": "minecraft:future", "since": "26.4"}, {"id": "minecraft:removed", "until": "26.2"}]
            rows[0]["icon"] = "items/diamond.png"
        (folder / f"{category}.json").write_text(json.dumps(rows))
    (folder / "gamerules.json").write_text('{"preserve": true}')
    icon = folder / "icons/items/diamond.png"
    icon.parent.mkdir(parents=True)
    icon.write_bytes(PNG)
    monkeypatch.setattr(versions, "DATA_ROOT", root)
    monkeypatch.setattr("app.enrich_version_data.DATA_ROOT", root)
    return folder


def test_exact_release_bounds_and_safe_icons(registries):
    data = versions.load_version_data("26.3")
    assert data.available
    assert [row.id for row in data.items] == ["minecraft:diamond"]
    assert not versions.load_version_data("26.3.1").available
    for value in ("../secret.png", "https://evil.test/icon.png", "/secret.png", "a\\b.png", "a.svg"):
        with pytest.raises(ValidationError):
            versions.ResourceEntry(id="minecraft:diamond", icon=value)


@pytest.mark.asyncio
async def test_catalog_icons_authenticated_and_allowlisted(registries):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/api/v1/catalog/26.3/icons/items/diamond.png")).status_code == 401
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="viewer")
        try:
            response = await client.get("/api/v1/catalog/26.3/icons/items/diamond.png")
            assert response.status_code == 200 and response.content == PNG
            assert response.headers["content-type"] == "image/png"
            assert response.headers["cache-control"] == "public, max-age=604800"
            assert "etag" in response.headers
            for path in ("gamerules.json", "unlisted.png", "%2e%2e/manifest.json"):
                assert (await client.get(f"/api/v1/catalog/26.3/icons/{path}")).status_code == 404
            assert (await client.get("/api/v1/catalog/26.4/icons/items/diamond.png")).status_code == 404
        finally:
            app.dependency_overrides.pop(get_current_user, None)


def test_client_enrichment_preserves_original_and_gamerules(registries, tmp_path):
    jar = tmp_path / "client.jar"
    with ZipFile(jar, "w") as archive:
        archive.writestr("version.json", '{"id": "26.3"}')
        archive.writestr("assets/minecraft/lang/en_us.json", '{"item.minecraft.diamond": "Diamond"}')
        archive.writestr("assets/minecraft/items/diamond.json", json.dumps({"model": {"type": "minecraft:model", "model": "minecraft:item/diamond"}}))
        archive.writestr("assets/minecraft/models/item/diamond.json", json.dumps({"parent": "minecraft:item/generated", "textures": {"layer0": "minecraft:item/diamond"}}))
        archive.writestr("assets/minecraft/textures/item/diamond.png", PNG)
        archive.writestr("assets/minecraft/textures/mob_effect/speed.png", PNG)
    language = tmp_path / "zh_cn.json"
    language.write_text(json.dumps({"item.minecraft.diamond": "钻石", "effect.minecraft.speed": "速度"}), encoding="utf-8")
    metadata = tmp_path / "metadata.json"
    metadata.write_text(json.dumps({"version": "26.3", "source": "synthetic metadata", "items": {"minecraft:diamond": {"category": "materials", "max_stack_size": 64, "aliases": ["gem"]}}}))
    original = (registries / "items.json").read_bytes()
    output = tmp_path / "enriched"
    result = enrich("26.3", jar, output, "synthetic client", language, metadata)
    assert result["enrichment"]["flat_icons"] == 2
    item = json.loads((output / "items.json").read_text(encoding="utf-8"))[0]
    assert len(json.loads((output / "items.json").read_text(encoding="utf-8"))) == 3
    assert item["name_zh"] == "钻石" and item["name_en"] == "Diamond"
    assert item["max_stack_size"] == 64 and item["aliases"] == ["gem"]
    assert (output / "icons" / item["icon"]).read_bytes() == PNG
    assert (output / "gamerules.json").read_bytes() == (registries / "gamerules.json").read_bytes()
    assert (registries / "items.json").read_bytes() == original
    with pytest.raises(ValueError, match="输出目录"):
        enrich("26.3", jar, output, "test")
    with ZipFile(jar, "w") as archive:
        archive.writestr("version.json", '{"id": "26.2"}')
    rejected = tmp_path / "rejected"
    with pytest.raises(ValueError, match="版本不一致"):
        enrich("26.3", jar, rejected, "test")
    assert not rejected.exists()


def production_settings(**kwargs):
    return Settings(_env_file=None, app_env="production", app_secret_key="a" * 48, app_encryption_key=Fernet.generate_key().decode(), **kwargs)


def test_enrichment_rejects_server_jar_without_creating_output(registries, tmp_path):
    jar = tmp_path / "server.jar"
    with ZipFile(jar, "w") as archive:
        archive.writestr("version.json", '{"id": "26.3"}')
    output = tmp_path / "rejected-server"
    with pytest.raises(ValueError, match="不含客户端 PNG 纹理"):
        enrich("26.3", jar, output, "synthetic server")
    assert not output.exists()


def test_production_settings_and_env(monkeypatch):
    monkeypatch.setenv("BACKEND_CORS_ORIGINS", "https://mc.test,https://other.test")
    settings = production_settings()
    assert settings.secure_cookie
    assert settings.backend_cors_origins == ["https://mc.test", "https://other.test"]
    monkeypatch.setenv("BACKEND_CORS_ORIGINS", '["https://json.test"]')
    assert production_settings().backend_cors_origins == ["https://json.test"]
    for kwargs in ({"session_cookie_secure": False}, {"sql_echo": True}, {"backend_cors_origins": ["*"]}):
        with pytest.raises(ValidationError):
            production_settings(**kwargs)
    with pytest.raises(ValidationError):
        Settings(_env_file=None, app_env="production", app_secret_key="change-me-development-secret-key-32")


@pytest.mark.parametrize("address", ["https://user:password@panel.test", "https://panel.test?apikey=secret", "https://panel.test/#secret", "file:///tmp/panel"])
def test_node_address_rejects_embedded_secrets(address):
    with pytest.raises(ValidationError):
        NodeCreate(name="test", base_url=address, api_key="key")


@pytest.mark.parametrize("failure,code", [("timeout", "REMOTE_TIMEOUT"), ("network", "REMOTE_UNREACHABLE"), ("unauthorized", "REMOTE_AUTH_FAILED"), ("forbidden", "REMOTE_AUTH_FAILED"), ("http", "REMOTE_HTTP_ERROR"), ("invalid", "REMOTE_INVALID_RESPONSE"), ("refused", "REMOTE_API_ERROR")])
@pytest.mark.asyncio
async def test_remote_failure_mapping_does_not_expose_credentials(monkeypatch, failure, code):
    original_client = httpx.AsyncClient

    def handle(request):
        assert request.url.params["apikey"] == "private-node-key"
        if failure == "timeout":
            raise httpx.ReadTimeout("private-node-key", request=request)
        if failure == "network":
            raise httpx.ConnectError("private-node-key", request=request)
        status = {"unauthorized": 401, "forbidden": 403, "http": 503}.get(failure, 200)
        if failure == "invalid":
            return httpx.Response(status, text="private-node-key: not JSON")
        return httpx.Response(status, json={"status": 500, "data": "private-node-key"})

    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", lambda **kwargs: original_client(**kwargs, transport=httpx.MockTransport(handle)))
    with pytest.raises(McsmApiError) as caught:
        await McsmClient("https://panel.test", "private-node-key").list_daemons()
    assert caught.value.code == code
    assert "private-node-key" not in str(caught.value)


@pytest.mark.asyncio
async def test_errors_redact_input_and_reject_cross_origin():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/api/v1/auth/login", json={"username": {"secret": "never-reflect-password"}, "password": {"secret": "never-reflect-password"}})
        assert response.status_code == 422
        assert "never-reflect-password" not in response.text
        assert response.json()["request_id"] == response.headers["x-request-id"]
        response = await client.post("/api/v1/auth/logout", headers={"Origin": "https://attacker.test"})
        assert response.status_code == 403 and response.json()["code"] == "ORIGIN_NOT_ALLOWED"
        assert (await client.post("/api/v1/auth/logout", headers={"Origin": "http://test"})).status_code == 204
    isolated = FastAPI()
    install_http_handling(isolated)

    @isolated.get("/failure")
    async def fail():
        raise RuntimeError("secret-database-password")

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=isolated), base_url="http://test") as client:
        response = await client.get("/failure")
        assert response.status_code == 500
        assert "secret-database-password" not in response.text
        assert response.json()["code"] == "INTERNAL_ERROR"


@pytest.mark.asyncio
async def test_secure_cookie_login_me_logout(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with factory() as db:
        db.add(User(username="release-admin", password_hash=hash_password("a-long-test-password"), role="admin", is_active=True))
        await db.commit()

    async def session():
        async with factory() as db:
            yield db

    app.dependency_overrides[get_db] = session
    monkeypatch.setattr("app.api.auth.get_settings", lambda: SimpleNamespace(secure_cookie=True, access_token_expire_minutes=30))
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test") as client:
            response = await client.post("/api/v1/auth/login", json={"username": "release-admin", "password": "a-long-test-password"})
            assert response.status_code == 200
            cookie = response.headers["set-cookie"].lower()
            assert all(value in cookie for value in ("httponly", "secure", "samesite=lax", "max-age=1800"))
            assert (await client.get("/api/v1/auth/me")).json()["username"] == "release-admin"
            assert (await client.post("/api/v1/auth/logout")).status_code == 204
            assert (await client.get("/api/v1/auth/me")).status_code == 401
    finally:
        app.dependency_overrides.pop(get_db, None)
        await engine.dispose()


def test_sqlite_async_migration(tmp_path):
    database = tmp_path / "release.db"
    env = {**os.environ, "DATABASE_URL": f"sqlite+aiosqlite:///{database.as_posix()}"}
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], env=env, check=True, capture_output=True)
    assert database.exists()


@pytest.mark.asyncio
@pytest.mark.skipif(not os.getenv("TEST_POSTGRES_URL"), reason="requires a dedicated disposable PostgreSQL database")
async def test_postgres_migration_and_constraints():
    url = os.environ["TEST_POSTGRES_URL"]
    env = {**os.environ, "DATABASE_URL": url}
    async def upgrade():
        result = await asyncio.to_thread(subprocess.run, [sys.executable, "-m", "alembic", "upgrade", "head"], env=env, check=False, capture_output=True, text=True)
        assert result.returncode == 0, f"Alembic upgrade failed:\n{result.stdout}\n{result.stderr}"

    await upgrade()
    # A normal subsequent startup must leave the already upgraded database intact.
    await upgrade()
    engine = create_async_engine(url)
    try:
        async with engine.connect() as connection:
            tables = set(await connection.scalars(text("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")))
            assert {"users", "mcsm_nodes", "server_instances", "backup_jobs"} <= tables
            assert await connection.scalar(text("SELECT version_num FROM alembic_version")) == "0003_backup_jobs"
            assert list(await connection.scalars(text("SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE t.typname='user_role' AND n.nspname='public' ORDER BY e.enumsortorder"))) == ["admin", "viewer"]
            rows = (await connection.execute(text("""
                SELECT column_name, data_type, udt_name, character_maximum_length, is_nullable, column_default
                FROM information_schema.columns WHERE table_schema='public' AND table_name='users'
                ORDER BY ordinal_position
            """))).mappings().all()
            assert [(r["column_name"], r["data_type"], r["udt_name"], r["character_maximum_length"], r["is_nullable"]) for r in rows] == [
                ("id", "integer", "int4", None, "NO"),
                ("username", "character varying", "varchar", 64, "NO"),
                ("password_hash", "character varying", "varchar", 255, "NO"),
                ("role", "USER-DEFINED", "user_role", None, "NO"),
                ("is_active", "boolean", "bool", None, "NO"),
                ("created_at", "timestamp with time zone", "timestamptz", None, "YES"),
                ("updated_at", "timestamp with time zone", "timestamptz", None, "YES"),
            ]
            assert rows[0]["column_default"] == "nextval('users_id_seq'::regclass)"
            assert rows[3]["column_default"] is None
            assert rows[4]["column_default"] == "true"
            assert rows[5]["column_default"] == rows[6]["column_default"] == "now()"
            constraints = (await connection.execute(text("""
                SELECT contype::text, pg_get_constraintdef(oid) AS definition FROM pg_constraint
                WHERE conrelid='public.users'::regclass AND contype IN ('p','u') ORDER BY contype
            """))).all()
            assert constraints == [("p", "PRIMARY KEY (id)"), ("u", "UNIQUE (username)")]
            assert await connection.scalar(text("SELECT pg_get_serial_sequence('public.users', 'id')")) == "public.users_id_seq"
    finally:
        await engine.dispose()

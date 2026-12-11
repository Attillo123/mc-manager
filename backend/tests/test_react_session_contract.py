"""Keep the existing Cookie and live-user contract while adding a second UI."""
from datetime import UTC, datetime, timedelta

import httpx
import jwt
import pytest
import pytest_asyncio
from sqlalchemy import update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.core.database import Base, get_db
from app.core.security import SESSION_COOKIE_NAME, hash_password
from app.main import app
from app.models.user import User
from app.services.mcsm_client import McsmClient


@pytest_asyncio.fixture
async def session_api(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with factory() as db:
        db.add(User(username="react-contract", role="admin", password_hash=hash_password("isolated-test-password")))
        await db.commit()

    async def database():
        async with factory() as db:
            yield db

    async def no_remote(*args, **kwargs):
        pytest.fail("Authentication rejection and listing must never call the remote adapter")

    monkeypatch.setattr(McsmClient, "get_instance_detail", no_remote)
    monkeypatch.setattr(McsmClient, "lifecycle_action", no_remote)
    app.dependency_overrides[get_db] = database
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            yield client, factory
    finally:
        app.dependency_overrides.pop(get_db, None)
        await engine.dispose()


@pytest.mark.asyncio
async def test_cookie_rechecks_role_and_disabled_account(session_api):
    client, factory = session_api
    response = await client.post("/api/v1/auth/login", json={"username": "react-contract", "password": "isolated-test-password"})
    assert response.status_code == 200
    assert response.json()["user"]["role"] == "admin"
    cookie = client.cookies[SESSION_COOKIE_NAME]
    assert (await client.get("/api/v1/servers")).json() == []
    async with factory() as db:
        await db.execute(update(User).values(role="viewer"))
        await db.commit()
    assert (await client.get("/api/v1/auth/me")).json()["role"] == "viewer"
    assert client.cookies[SESSION_COOKIE_NAME] == cookie
    assert (await client.get("/api/v1/servers")).status_code == 200
    denied = await client.post("/api/v1/servers/1/start")
    assert denied.status_code == 403
    assert denied.json()["code"] == "HTTP_403"
    async with factory() as db:
        await db.execute(update(User).values(is_active=False))
        await db.commit()
    for path in ("/auth/me", "/servers", "/servers/1", "/servers/1/status"):
        response = await client.get(f"/api/v1{path}")
        assert response.status_code == 401
        assert response.json()["message"] == "用户不存在或已停用"
        assert response.json()["request_id"] == response.headers["x-request-id"]


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["missing", "expired", "invalid-signature", "missing-user"])
async def test_unauthorized_cookie_has_original_error_and_no_remote_call(session_api, kind):
    client, _ = session_api
    if kind != "missing":
        token = jwt.encode(
            {"sub": "absent" if kind == "missing-user" else "react-contract",
             "exp": datetime.now(UTC) + timedelta(minutes=-1 if kind == "expired" else 5)},
            "invalid-signature-fixture-key-32" if kind == "invalid-signature" else get_settings().app_secret_key,
            algorithm="HS256",
        )
        client.cookies.set(SESSION_COOKIE_NAME, token)
    for path in ("/auth/me", "/servers", "/servers/1", "/servers/1/status"):
        response = await client.get(f"/api/v1{path}")
        assert response.status_code == 401
        assert response.json()["code"] == "HTTP_401"
        assert response.headers["cache-control"] == "no-store"

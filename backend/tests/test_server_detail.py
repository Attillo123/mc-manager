from types import SimpleNamespace

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.dependencies import get_current_user
from app.core.crypto import encrypt_secret
from app.core.database import Base, get_db
from app.main import app
from app.models.mcsm_node import McsmNode
from app.models.server_instance import ServerInstance
from app.models.user import User


@pytest_asyncio.fixture
async def server_api(monkeypatch):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with factory() as db:
        node = McsmNode(name="Test node", base_url="https://panel.test", api_key_encrypted=encrypt_secret("test-key"), is_enabled=True)
        db.add(node)
        await db.flush()
        db.add(ServerInstance(node_id=node.id, remote_daemon_id="daemon", remote_instance_id="instance", name="Cached name", reported_version="1.20.1", last_status="0"))
        await db.commit()

    async def override_db():
        async with factory() as db:
            yield db

    state = SimpleNamespace(
        status=200,
        user=User(username="tester", role="admin", password_hash="", is_active=True),
        detail={
            "instanceUuid": "instance", "status": 3,
            "config": {"nickname": "Survival", "type": "minecraft/java"},
            "info": {"version": "26.3", "currentPlayers": 2, "maxPlayers": 20},
            "processInfo": {"cpu": 4, "memory": 1048576}, "space": 2097152,
        },
    )
    requests = []

    def remote_response(request):
        requests.append(request.url.path)
        assert request.url.params["apikey"] == "test-key"
        data = state.detail if request.url.path == "/api/instance" else True
        return httpx.Response(state.status, json={"status": state.status, "data": data})

    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", lambda **kwargs: AsyncClient(transport=httpx.MockTransport(remote_response), **kwargs))
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: state.user
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield SimpleNamespace(client=client, state=state, requests=requests)
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("method,path", [
    ("GET", "/servers/1"),
    ("GET", "/servers/1/status"),
    ("POST", "/servers/1/start"),
    ("POST", "/servers/1/stop"),
    ("POST", "/servers/1/restart"),
    ("POST", "/servers/1/save"),
])
async def test_detail_and_lifecycle_merge_live_fields_without_duplicate_keywords(server_api, method, path):
    response = await server_api.client.request(method, f"/api/v1{path}")
    assert response.status_code == 200, response.text
    body = response.json()
    if method == "POST":
        assert body["success"] is True
        body = body["server"]
    assert body["name"] == "Survival"
    assert body["node_name"] == "Test node"
    assert body["reported_version"] == "26.3"
    assert body["current_players"] == 2
    assert body["max_players"] == 20
    assert body["remote_status"] == "3"
    assert body["process_info"] == {"cpu": 4, "memory": 1048576}
    assert body["disk_usage"] == 2097152
    assert body["remote_error_code"] is None
    # A successful detail fetch also updates what the list endpoint returns.
    listing = await server_api.client.get("/api/v1/servers")
    assert listing.json()[0]["reported_version"] == "26.3"


@pytest.mark.asyncio
@pytest.mark.parametrize("info", [{}, {"version": "", "mcPingOnline": False, "currentPlayers": -1, "maxPlayers": -1}])
async def test_missing_minecraft_ping_data_does_not_break_detail(server_api, info):
    server_api.state.detail["info"] = info
    server_api.state.user.role = "viewer"
    response = await server_api.client.get("/api/v1/servers/1")
    assert response.status_code == 200
    assert response.json()["reported_version"] is None
    assert response.json()["remote_status"] == "3"
    assert response.json()["remote_error_code"] is None
    assert server_api.requests == ["/api/instance"]


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [401, 500])
async def test_remote_failure_keeps_cached_detail_and_error(server_api, status):
    server_api.state.status = status
    response = await server_api.client.get("/api/v1/servers/1")
    assert response.status_code == 200
    assert response.json()["name"] == "Cached name"
    assert response.json()["reported_version"] == "1.20.1"
    assert response.json()["remote_error_code"] == ("REMOTE_AUTH_FAILED" if status == 401 else "REMOTE_HTTP_ERROR")
    assert response.json()["current_players"] is None

import json
from types import SimpleNamespace

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.api.dependencies import get_current_user
from app.main import app


@pytest_asyncio.fixture
async def native_api(monkeypatch):
    state = SimpleNamespace(role="admin", status=200, response={"success": True}, requests=[], enabled=True)
    monkeypatch.setattr("app.api.native.get_settings", lambda: SimpleNamespace(
        runtime_url="http://runtime:8090" if state.enabled else None, runtime_token="private-secret",
    ))

    def remote(request):
        assert request.headers["authorization"] == "Bearer private-secret"
        state.requests.append(request)
        if state.status == 302:
            return httpx.Response(302, headers={"Location": "http://other/private-secret"})
        return httpx.Response(state.status, json=state.response)

    monkeypatch.setattr("app.api.native.httpx.AsyncClient", lambda **kwargs: AsyncClient(transport=httpx.MockTransport(remote), **kwargs))
    app.dependency_overrides[get_current_user] = lambda: state
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield client, state
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
@pytest.mark.parametrize("suffix", ["", "/survival", "/survival/logs?after=5&epoch=abcdef", "/survival/players", "/survival/backups"])
async def test_native_reads_for_viewers(native_api, suffix):
    client, state = native_api
    state.role = "viewer"
    response = await client.get("/api/v1/runtime/instances" + suffix)
    assert response.status_code == 200
    assert len(state.requests) == 1
    assert state.requests[0].url.path.startswith("/v1/instances")
    assert "private-secret" not in response.text


WRITES = [
    ("/survival/port", {"port": 25664, "confirm": True}),
    ("", {"id": "survival", "name": "Survival", "jar": "server.jar", "memory_mb": 1024, "confirm": True}),
    ("/survival/start", {"confirm": True}),
    ("/survival/stop", {"confirm": True}),
    ("/survival/backups", {"confirm": True}),
    ("/survival/command", {"confirm": True, "command": "say hello"}),
    ("/survival/restore", {"confirm": True, "backup_id": "a" * 32}),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("suffix,payload", WRITES)
async def test_native_writes_need_admin_and_confirmation(native_api, suffix, payload):
    client, state = native_api
    state.role = "viewer"
    assert (await client.post("/api/v1/runtime/instances" + suffix, json=payload)).status_code == 403
    assert not state.requests
    state.role = "admin"
    for confirmation in (False, "true", None):
        invalid = {**payload, "confirm": confirmation}
        assert (await client.post("/api/v1/runtime/instances" + suffix, json=invalid)).status_code == 422
    assert not state.requests
    response = await client.post("/api/v1/runtime/instances" + suffix, json=payload)
    assert response.status_code == 200, response.text
    assert len(state.requests) == 1
    assert state.requests[0].url.path == "/v1/instances" + suffix


@pytest.mark.asyncio
@pytest.mark.parametrize("command", ["say hi\nstop", "say \x00hi", "stop", "/stop", " stop", "say hi\rlist"])
async def test_native_command_validation_precedes_runtime(native_api, command):
    client, state = native_api
    response = await client.post("/api/v1/runtime/instances/survival/command", json={"confirm": True, "command": command})
    assert response.status_code == 422
    assert not state.requests


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [401, 500, 302, 409, 413, 422, 504])
async def test_native_runtime_errors_are_redacted(native_api, status):
    client, state = native_api
    state.status, state.response = status, {"error": {"code": "private-secret"}}
    response = await client.get("/api/v1/runtime/instances/survival")
    assert response.status_code == (status if status in (409, 413, 422, 504) else 502)
    assert "private-secret" not in response.text


@pytest.mark.asyncio
async def test_native_registration_rejects_paths_and_disabled_runtime(native_api):
    client, state = native_api
    for jar in ("../server.jar", "/tmp/server.jar", "x\\server.jar"):
        response = await client.post("/api/v1/runtime/instances", json={**WRITES[0][1], "jar": jar})
        assert response.status_code == 422
    assert not state.requests
    state.enabled = False
    assert (await client.get("/api/v1/runtime/instances")).status_code == 503


@pytest.mark.asyncio
async def test_native_anonymous_access_rejected():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/api/v1/runtime/instances")).status_code == 401


@pytest.mark.asyncio
async def test_game_port_contract(native_api):
    client, state = native_api
    url = "/api/v1/runtime/instances/survival/port"
    for port in (None, 0, 25564, 25665, "25565", 25565.0, False):
        assert (await client.post(url, json={"port": port, "confirm": True})).status_code == 422
    assert not state.requests
    payload = {"id": "new", "name": "New", "version": "26.4", "memory_mb": 1024,
               "port": 25664, "confirm": True, "eula_accepted": True}
    state.response = {"success": True, "data": {"instance_id": "new", "state": "queued"}}
    result = await client.post("/api/v1/runtime/installs", json=payload)
    assert result.json() == state.response["data"]
    assert state.requests[-1].url.path == "/v1/installs"
    assert json.loads(state.requests[-1].content) == payload
    state.status = 409
    state.response = {"error": {"code": "PORT_UNAVAILABLE"}}
    conflict = await client.post(url, json={"port": 25664, "confirm": True})
    assert conflict.status_code == 409
    assert "占用" in conflict.text

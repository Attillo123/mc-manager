from types import SimpleNamespace

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError

from app.api.dependencies import get_current_user
from app.core.config import Settings
from app.main import app


@pytest.mark.asyncio
@pytest.mark.parametrize("mode,status", [("disabled", 503), ("ok", 200), ("auth", 502), ("invalid", 502), ("timeout", 502), ("redirect", 502)])
async def test_runtime_health(monkeypatch, mode, status):
    settings = SimpleNamespace(runtime_url=None if mode == "disabled" else "http://runtime:8090", runtime_token="private")
    monkeypatch.setattr("app.api.runtime.get_settings", lambda: settings)
    requests = []

    def remote(request):
        requests.append(request)
        assert request.url.path == "/v1/health"
        assert request.headers["authorization"] == "Bearer private"
        if mode == "timeout":
            raise httpx.ReadTimeout("private", request=request)
        if mode == "auth":
            return httpx.Response(401, json={"secret": "private"})
        if mode == "redirect":
            return httpx.Response(302, headers={"Location": "http://other.test/private"})
        return httpx.Response(200, json={"secret": "private"} if mode == "invalid" else {
            "service": "mc-runtime", "api_version": "v1", "status": "ok", "capabilities": ["health"],
        })

    monkeypatch.setattr("app.api.runtime.httpx.AsyncClient", lambda **kwargs: AsyncClient(transport=httpx.MockTransport(remote), **kwargs))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/api/v1/runtime/health")).status_code == 401
        assert not requests
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(role="viewer")
        try:
            response = await client.get("/api/v1/runtime/health")
            assert response.status_code == status
            assert "private" not in response.text
            assert len(requests) == (0 if mode == "disabled" else 1)
        finally:
            app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.parametrize("address", ["file:///tmp", "http://user:private@runtime", "http://runtime?token=private", "http://runtime/api"])
def test_runtime_settings_reject_unsafe_origins(address):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, runtime_url=address, runtime_token="x" * 32)


def test_runtime_settings_are_opt_in():
    assert Settings(_env_file=None).runtime_url is None
    with pytest.raises(ValidationError):
        Settings(_env_file=None, runtime_url="http://runtime:8090")
    assert Settings(_env_file=None, runtime_url="http://runtime:8090", runtime_token="x" * 32).runtime_url

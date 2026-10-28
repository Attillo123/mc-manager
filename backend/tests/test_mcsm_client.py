from collections import deque
from types import SimpleNamespace
from typing import Self

import pytest
from httpx import ASGITransport, AsyncClient

from app.services.mcsm_client import McsmApiError, McsmClient


class FakeAsyncClient:
    responses: deque[dict]
    requests: list[tuple[str, str, dict, dict]]

    def __init__(self, **_: object) -> None:
        pass

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *_: object) -> None:
        return None

    async def request(self, method: str, url: str, *, params: dict, headers: dict, json: dict | None = None) -> SimpleNamespace:
        self.requests.append((method, url, params, headers))
        assert params.get("apikey") == "test-key"
        response = self.responses.popleft()
        return SimpleNamespace(status_code=200, json=lambda: response)


@pytest.mark.asyncio
async def test_lists_daemons_with_documented_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeAsyncClient.responses = deque([{"status": 200, "data": [{"uuid": "daemon-1", "ip": "node.test", "port": 24444, "available": True, "remarks": "Node A"}]}])
    FakeAsyncClient.requests = []
    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", FakeAsyncClient)

    result = await McsmClient("https://panel.test", "test-key").test_connection()

    assert result.success is True
    assert result.daemon_count == 1
    method, url, _, headers = FakeAsyncClient.requests[0]
    assert method == "GET"
    assert url == "https://panel.test/api/service/remote_services_list"
    assert headers["X-Requested-With"] == "XMLHttpRequest"
    assert headers["Content-Type"] == "application/json; charset=utf-8"


@pytest.mark.asyncio
async def test_lists_instances_and_maps_version(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeAsyncClient.responses = deque(
        [
            {"status": 200, "data": [{"uuid": "daemon-1", "ip": "node.test", "port": 24444, "available": True}]},
            {"status": 200, "data": {"page": 1, "pageSize": 1, "maxPage": 1, "data": [{"instanceUuid": "server-1", "status": 3, "config": {"nickname": "Survival"}, "info": {"version": "26.3"}}]}},
        ]
    )
    FakeAsyncClient.requests = []
    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", FakeAsyncClient)

    result = await McsmClient("https://panel.test", "test-key").list_instances()

    assert len(result) == 1
    assert result[0].daemon_id == "daemon-1"
    assert result[0].instance_id == "server-1"
    assert result[0].name == "Survival"
    assert result[0].status == "3"
    assert result[0].reported_version == "26.3"
    assert FakeAsyncClient.requests[1][1] == "https://panel.test/api/service/remote_service_instances"
    assert FakeAsyncClient.requests[1][2] == {"apikey": "test-key", "daemonId": "daemon-1", "page": 1, "page_size": 50}


@pytest.mark.asyncio
async def test_gets_instance_detail_and_maps_players(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeAsyncClient.responses = deque(
        [
            {
                "status": 200,
                "data": {
                    "instanceUuid": "server-1",
                    "status": 3,
                    "space": 1048576,
                    "config": {"nickname": "Survival", "type": "minecraft-java"},
                    "info": {"version": "26.3", "currentPlayers": 2, "maxPlayers": 20},
                    "processInfo": {"cpu": 4},
                },
            }
        ]
    )
    FakeAsyncClient.requests = []
    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", FakeAsyncClient)

    result = await McsmClient("https://panel.test", "test-key").get_instance_detail("daemon-1", "server-1")

    assert result.status == "3"
    assert result.reported_version == "26.3"
    assert result.current_players == 2
    assert result.max_players == 20
    assert result.disk_usage == 1048576
    assert FakeAsyncClient.requests[0][1] == "https://panel.test/api/instance"
    assert FakeAsyncClient.requests[0][2] == {"apikey": "test-key", "daemonId": "daemon-1", "uuid": "server-1"}


@pytest.mark.asyncio
async def test_lifecycle_and_save_use_documented_paths(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeAsyncClient.responses = deque(
        [
            {"status": 200, "data": {"taskId": "task-1"}},
            {"status": 200, "data": True},
        ]
    )
    FakeAsyncClient.requests = []
    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", FakeAsyncClient)
    client = McsmClient("https://panel.test", "test-key")

    await client.lifecycle_action("daemon-1", "server-1", "restart")
    await client.send_command("daemon-1", "server-1", "save-all")

    assert FakeAsyncClient.requests[0][1] == "https://panel.test/api/protected_instance/restart"
    assert FakeAsyncClient.requests[0][2] == {"apikey": "test-key", "daemonId": "daemon-1", "uuid": "server-1"}
    assert FakeAsyncClient.requests[1][1] == "https://panel.test/api/protected_instance/command"
    assert FakeAsyncClient.requests[1][2]["command"] == "save-all"


@pytest.mark.asyncio
async def test_viewer_is_rejected_before_lifecycle_request(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.api.dependencies import get_current_user
    from app.main import app
    from app.models.user import User

    app.dependency_overrides[get_current_user] = lambda: User(username="viewer", password_hash="", role="viewer", is_active=True)
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post("/api/v1/servers/1/start")
        assert response.status_code == 403
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_outputlog_uses_documented_path_and_returns_string(monkeypatch: pytest.MonkeyPatch):
    FakeAsyncClient.responses = deque([{"status": 200, "data": "console output"}])
    FakeAsyncClient.requests = []
    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", FakeAsyncClient)
    result = await McsmClient("https://panel.test/prefix", "test-key").get_output_log("daemon", "instance")
    assert result == "console output"
    assert FakeAsyncClient.requests[0][1] == "https://panel.test/prefix/api/protected_instance/outputlog"
    assert FakeAsyncClient.requests[0][2] == {"apikey": "test-key", "daemonId": "daemon", "uuid": "instance", "size": "64KB"}


@pytest.mark.asyncio
@pytest.mark.parametrize("data", [False, None, {}, 1, {"instanceUuid": "other-instance"}, {"instanceUuid": "instance", "err": "command failed"}, {"instanceUuid": "instance", "success": False}])
async def test_command_requires_explicit_remote_ack(monkeypatch: pytest.MonkeyPatch, data):
    FakeAsyncClient.responses = deque([{"status": 200, "data": data}])
    FakeAsyncClient.requests = []
    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", FakeAsyncClient)
    with pytest.raises(McsmApiError, match="未确认命令发送成功") as error:
        await McsmClient("https://panel.test", "test-key").send_command("daemon", "instance", "list")
    assert error.value.code == "REMOTE_COMMAND_REJECTED"


@pytest.mark.asyncio
@pytest.mark.parametrize("data", [True, {"instanceUuid": "instance"}])
async def test_command_accepts_documented_and_official_daemon_ack(monkeypatch, data):
    FakeAsyncClient.responses = deque([{"status": 200, "data": data}])
    FakeAsyncClient.requests = []
    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", FakeAsyncClient)
    result = await McsmClient("https://panel.test", "test-key").send_command("daemon", "instance", "list")
    assert result.success is True
    assert result.data == data
    assert len(FakeAsyncClient.requests) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("value,expected", [(" 26.3 ", "26.3"), ("", None), ("   ", None), (None, None), ({"name": "26.3"}, None), (False, None)])
async def test_version_normalization_matches_in_list_and_detail(monkeypatch, value, expected):
    info = {"version": value}
    instance = {"instanceUuid": "server-1", "status": 3, "config": {"nickname": "Survival"}, "info": info}
    FakeAsyncClient.responses = deque([
        {"status": 200, "data": [{"uuid": "daemon-1", "available": True}]},
        {"status": 200, "data": {"data": [instance], "maxPage": 1}},
        {"status": 200, "data": instance},
    ])
    FakeAsyncClient.requests = []
    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", FakeAsyncClient)
    client = McsmClient("https://panel.test", "test-key")
    assert (await client.list_instances())[0].reported_version == expected
    assert (await client.get_instance_detail("daemon-1", "server-1")).reported_version == expected

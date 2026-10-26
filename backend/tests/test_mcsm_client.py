from collections import deque
from types import SimpleNamespace
from typing import Self

import pytest

from app.services.mcsm_client import McsmClient


class FakeAsyncClient:
    responses: deque[dict]
    requests: list[tuple[str, str, dict, dict]]

    def __init__(self, **_: object) -> None:
        pass

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *_: object) -> None:
        return None

    async def request(self, method: str, url: str, *, params: dict, headers: dict) -> SimpleNamespace:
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

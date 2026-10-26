from dataclasses import dataclass
from typing import Any

import httpx


class McsmApiError(RuntimeError):
    def __init__(self, message: str, *, code: str = "REMOTE_ERROR", status_code: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


@dataclass(slots=True)
class ConnectionResult:
    success: bool
    message: str
    daemon_count: int = 0


@dataclass(slots=True)
class RemoteDaemon:
    daemon_id: str
    name: str
    ip: str
    port: int
    available: bool


@dataclass(slots=True)
class RemoteInstance:
    daemon_id: str
    instance_id: str
    name: str
    status: str
    reported_version: str | None


class McsmClient:
    """Client for the MCSManager 10.19 panel API."""

    def __init__(self, base_url: str, api_key: str, timeout: float = 15.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout

    async def _request(self, method: str, path: str, params: dict[str, Any] | None = None) -> Any:
        query = {"apikey": self.api_key, **(params or {})}
        headers = {
            "X-Requested-With": "XMLHttpRequest",
            "Content-Type": "application/json; charset=utf-8",
        }
        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.request(method, f"{self.base_url}{path}", params=query, headers=headers)
        except httpx.TimeoutException as exc:
            raise McsmApiError("连接 MCSManager 超时", code="REMOTE_TIMEOUT") from exc
        except httpx.RequestError as exc:
            raise McsmApiError("无法连接 MCSManager", code="REMOTE_UNREACHABLE") from exc

        if response.status_code >= 400:
            code = "REMOTE_AUTH_FAILED" if response.status_code in (401, 403) else "REMOTE_HTTP_ERROR"
            message = "MCSManager API Key 无效，或当前地址不是 Panel API 地址" if response.status_code in (401, 403) else "MCSManager HTTP 请求失败"
            raise McsmApiError(message, code=code, status_code=response.status_code)
        try:
            payload = response.json()
        except ValueError as exc:
            raise McsmApiError("MCSManager 返回了无效 JSON", code="REMOTE_INVALID_RESPONSE") from exc
        if not isinstance(payload, dict) or payload.get("status") != 200:
            status_value = payload.get("status") if isinstance(payload, dict) else None
            code = "REMOTE_AUTH_FAILED" if status_value in (401, 403) else "REMOTE_API_ERROR"
            message = "MCSManager API Key 无效，或当前地址不是 Panel API 地址" if status_value in (401, 403) else "MCSManager API 返回错误"
            raise McsmApiError(message, code=code, status_code=status_value)
        return payload.get("data")

    async def list_daemons(self) -> list[RemoteDaemon]:
        data = await self._request("GET", "/api/service/remote_services_list")
        if not isinstance(data, list):
            raise McsmApiError("节点列表响应格式不正确", code="REMOTE_INVALID_RESPONSE")
        daemons: list[RemoteDaemon] = []
        for item in data:
            if not isinstance(item, dict) or not item.get("uuid"):
                continue
            daemons.append(
                RemoteDaemon(
                    daemon_id=str(item["uuid"]),
                    name=str(item.get("remarks") or item.get("ip") or item["uuid"]),
                    ip=str(item.get("ip") or ""),
                    port=int(item.get("port") or 0),
                    available=bool(item.get("available")),
                )
            )
        return daemons

    async def list_instances(self) -> list[RemoteInstance]:
        instances: list[RemoteInstance] = []
        for daemon in await self.list_daemons():
            if not daemon.available:
                continue
            page = 1
            while True:
                data = await self._request(
                    "GET",
                    "/api/service/remote_service_instances",
                    {"daemonId": daemon.daemon_id, "page": page, "page_size": 50},
                )
                if not isinstance(data, dict):
                    raise McsmApiError("实例列表响应格式不正确", code="REMOTE_INVALID_RESPONSE")
                rows = data.get("data") or []
                if not isinstance(rows, list):
                    raise McsmApiError("实例列表响应格式不正确", code="REMOTE_INVALID_RESPONSE")
                for item in rows:
                    if not isinstance(item, dict) or not item.get("instanceUuid"):
                        continue
                    config = item.get("config") if isinstance(item.get("config"), dict) else {}
                    info = item.get("info") if isinstance(item.get("info"), dict) else {}
                    instances.append(
                        RemoteInstance(
                            daemon_id=daemon.daemon_id,
                            instance_id=str(item["instanceUuid"]),
                            name=str(config.get("nickname") or item["instanceUuid"]),
                            status=str(item.get("status", "unknown")),
                            reported_version=str(info.get("version")) if info.get("version") else None,
                        )
                    )
                max_page = int(data.get("maxPage") or page)
                if page >= max_page:
                    break
                page += 1
        return instances

    async def test_connection(self) -> ConnectionResult:
        daemons = await self.list_daemons()
        return ConnectionResult(success=True, message="MCSManager 连接成功", daemon_count=len(daemons))

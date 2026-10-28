import logging
from dataclasses import dataclass
from typing import Any

import httpx

# Official MCSManager authentication uses a URL query parameter. httpx INFO and
# httpcore DEBUG logs include that URL, so keep those libraries at WARNING.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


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


@dataclass(slots=True)
class RemoteInstanceDetail:
    daemon_id: str
    instance_id: str
    name: str
    instance_type: str | None
    status: str
    reported_version: str | None
    current_players: int | None
    max_players: int | None
    process_info: dict[str, Any] | None
    disk_usage: int | None


@dataclass(slots=True)
class OperationResult:
    success: bool
    message: str
    data: Any = None


class McsmClient:
    """Client for the MCSManager 10.19 panel API."""

    def __init__(self, base_url: str, api_key: str, timeout: float = 15.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout

    async def _request(self, method: str, path: str, params: dict[str, Any] | None = None, *, json: dict[str, Any] | None = None, timeout: float | None = None) -> Any:
        query = {"apikey": self.api_key, **(params or {})}
        headers = {
            "X-Requested-With": "XMLHttpRequest",
            "Content-Type": "application/json; charset=utf-8",
        }
        try:
            async with httpx.AsyncClient(timeout=self.timeout if timeout is None else timeout) as client:
                response = await client.request(method, f"{self.base_url}{path}", params=query, headers=headers, json=json)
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
                            reported_version=self._as_version(info.get("version")),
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

    async def get_instance_detail(self, daemon_id: str, instance_id: str) -> RemoteInstanceDetail:
        data = await self._request(
            "GET",
            "/api/instance",
            {"daemonId": daemon_id, "uuid": instance_id},
        )
        if not isinstance(data, dict):
            raise McsmApiError("实例详情响应格式不正确", code="REMOTE_INVALID_RESPONSE")
        config = data.get("config") if isinstance(data.get("config"), dict) else {}
        info = data.get("info") if isinstance(data.get("info"), dict) else {}
        process_info = data.get("processInfo") if isinstance(data.get("processInfo"), dict) else None
        status = data.get("status", "unknown")
        return RemoteInstanceDetail(
            daemon_id=daemon_id,
            instance_id=str(data.get("instanceUuid") or instance_id),
            name=str(config.get("nickname") or instance_id),
            instance_type=str(config.get("type")) if config.get("type") is not None else None,
            status=str(status),
            reported_version=self._as_version(info.get("version")),
            current_players=self._as_int(info.get("currentPlayers")),
            max_players=self._as_int(info.get("maxPlayers")),
            process_info=process_info,
            disk_usage=self._as_int(data.get("space")),
        )

    async def lifecycle_action(self, daemon_id: str, instance_id: str, action: str) -> OperationResult:
        paths = {"start": "/api/protected_instance/open", "stop": "/api/protected_instance/stop", "restart": "/api/protected_instance/restart"}
        if action not in paths:
            raise ValueError(f"不支持的实例操作: {action}")
        data = await self._request("GET", paths[action], {"daemonId": daemon_id, "uuid": instance_id})
        return OperationResult(success=True, message={"start": "启动请求已发送", "stop": "停止请求已发送", "restart": "重启请求已发送"}[action], data=data)

    async def send_command(self, daemon_id: str, instance_id: str, command: str) -> OperationResult:
        data = await self._request(
            "GET",
            "/api/protected_instance/command",
            {"daemonId": daemon_id, "uuid": instance_id, "command": command},
        )
        # The API documentation shows true, but the official 10.19 Daemon
        # acknowledges instance/command with { instanceUuid } after execPreset.
        # Validate the exact instance and reject error-bearing/unknown objects.
        instance_ack = isinstance(data, dict) and set(data) == {"instanceUuid"} and data["instanceUuid"] == instance_id
        if data is not True and not instance_ack:
            raise McsmApiError("MCSManager 未确认命令发送成功", code="REMOTE_COMMAND_REJECTED")
        return OperationResult(success=True, message="命令已发送", data=data)

    async def get_output_log(self, daemon_id: str, instance_id: str, size: str = "64KB") -> str:
        data = await self._request(
            "GET",
            "/api/protected_instance/outputlog",
            {"daemonId": daemon_id, "uuid": instance_id, "size": size},
        )
        if not isinstance(data, str):
            raise McsmApiError("实例输出日志响应格式不正确", code="REMOTE_INVALID_RESPONSE")
        return data

    async def read_file(self, daemon_id: str, instance_id: str, target: str) -> str:
        data = await self._request("PUT", "/api/files/", {"daemonId": daemon_id, "uuid": instance_id}, json={"target": target})
        if not isinstance(data, str):
            raise McsmApiError("文件内容响应格式不正确", code="REMOTE_INVALID_RESPONSE")
        return data

    async def file_status(self, daemon_id: str, instance_id: str) -> dict:
        data = await self._request("GET", "/api/files/status", {"daemonId": daemon_id, "uuid": instance_id})
        if not isinstance(data, dict) or type(data.get("instanceFileTask")) is not int or data["instanceFileTask"] < 0:
            raise McsmApiError("文件任务状态响应格式不正确", code="REMOTE_INVALID_RESPONSE")
        return data

    async def list_root_directories(self, daemon_id: str, instance_id: str) -> list[str]:
        names = []
        # Bounded pagination. Never silently claim to list all directories on an excessive response.
        for page in range(20):
            data = await self._request("GET", "/api/files/list", {"daemonId": daemon_id, "uuid": instance_id, "target": "/", "page": page, "page_size": 100})
            if not isinstance(data, dict) or not isinstance(data.get("items"), list) or type(data.get("total")) is not int:
                raise McsmApiError("文件列表响应格式不正确", code="REMOTE_INVALID_RESPONSE")
            for row in data["items"]:
                if not isinstance(row, dict) or not isinstance(row.get("name"), str) or type(row.get("type")) is not int:
                    raise McsmApiError("文件列表条目格式不正确", code="REMOTE_INVALID_RESPONSE")
                if row["type"] == 0:
                    names.append(row["name"])
            if (page + 1) * 100 >= data["total"]:
                return sorted(set(names))
        raise McsmApiError("实例根目录条目过多，请在 MCSManager 中整理后重试", code="REMOTE_DIRECTORY_LIMIT")

    async def compress_backup(self, daemon_id: str, instance_id: str, archive: str, directories: list[str]) -> None:
        data = await self._request("POST", "/api/files/compress", {"daemonId": daemon_id, "uuid": instance_id}, json={"type": 1, "code": "utf-8", "source": archive, "targets": [f"/{name}" for name in directories]}, timeout=1800.0)
        # Official 10.19 awaits fileManager.zip before acknowledging true.
        if data is not True:
            raise McsmApiError("MCSManager 未确认压缩完成", code="REMOTE_BACKUP_UNCONFIRMED")

    @staticmethod
    def _as_version(value: Any) -> str | None:
        # The documented info.version is a string and may be empty when
        # Minecraft Ping is unavailable. Never substitute the Panel version.
        return value.strip() or None if isinstance(value, str) else None

    @staticmethod
    def _as_int(value: Any) -> int | None:
        if isinstance(value, bool) or value is None:
            return None
        try:
            return int(value)
        except (TypeError, ValueError):
            return None

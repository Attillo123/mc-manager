import json
from collections import deque
from types import SimpleNamespace

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.dependencies import get_current_user
from app.core.crypto import encrypt_secret
from app.core.database import Base, get_db
from app.import_version_data import convert_registries
from app.main import app
from app.models.mcsm_node import McsmNode
from app.models.server_instance import ServerInstance
from app.models.user import User
from app.schemas.stage4 import (
    EffectRequest,
    FillRequest,
    GiveRequest,
    MessageRequest,
    TeleportRequest,
)
from app.services.mcsm_client import McsmApiError, McsmClient
from app.services.minecraft_commands import (
    build_effect_command,
    build_fill_command,
    build_give_command,
    build_locate_command,
    build_message_command,
    build_teleport_command,
)
from app.services.player_service import new_log_lines, parse_player_lines
from app.services.version_data_service import CATEGORIES, load_version_data


def test_builds_commands_and_preserves_precision():
    assert build_give_command("Steve", "diamond", 3) == "give Steve minecraft:diamond 3"
    assert build_effect_command("Steve", "speed", 2, "inf") == "effect give Steve minecraft:speed infinite 1"
    assert build_effect_command("Steve", "speed", 1, 60) == "effect give Steve minecraft:speed 60 0"
    assert build_teleport_command("Steve", 1234567.125, 64, -0.0000001) == "tp Steve 1234567.125 64 -0.0000001"
    assert build_fill_command((0, 60, 0), (1, 61, 1), "stone", "replace") == "fill 0 60 0 1 61 1 minecraft:stone replace"
    assert build_locate_command("structure", "village_plains") == "locate structure minecraft:village_plains"


@pytest.mark.parametrize("builder,args", [
    (build_give_command, ("@a", "diamond", 1)),
    (build_give_command, ("Steve", "diamond;stop", 1)),
    (build_give_command, ("Steve", "diamond", True)),
    (build_give_command, ("Steve", "diamond", 65)),
    (build_effect_command, ("Steve", "speed", 0, 1)),
    (build_effect_command, ("Steve", "speed", 256, 1)),
    (build_effect_command, ("Steve", "speed", 1, True)),
    (build_effect_command, ("Steve", "speed", 1, "infinite")),
    (build_teleport_command, ("Steve", float("nan"), 64, 0)),
    (build_teleport_command, ("Steve", float("inf"), 64, 0)),
    (build_teleport_command, ("Steve", 30_000_001, 64, 0)),
    (build_fill_command, ((0, 0, 0), (100, 100, 100), "stone", "replace")),
    (build_fill_command, ((0.5, 0, 0), (1, 1, 1), "stone", "replace")),
    (build_message_command, ("Steve", "hello\nstop")),
    (build_message_command, ("Steve", "\x00hello")),
    (build_locate_command, ("struct", "village")),
])
def test_rejects_unsafe_command_values(builder, args):
    with pytest.raises(ValueError):
        builder(*args)


@pytest.mark.parametrize("model,payload", [
    (GiveRequest, {"target_player": "Steve", "item_id": "diamond", "count": True}),
    (GiveRequest, {"target_player": "Steve", "item_id": "diamond", "count": 1, "version": "1.20"}),
    (EffectRequest, {"target_player": "Steve", "effect_id": "speed", "level": 1, "duration": False}),
    (EffectRequest, {"target_player": "Steve", "effect_id": "speed", "level": 1, "duration": 1000001}),
    (FillRequest, {"x1": 0.1, "y1": 0, "z1": 0, "x2": 1, "y2": 1, "z2": 1, "block_id": "stone"}),
    (TeleportRequest, {"target_player": "Steve", "x": True, "y": 64, "z": 0}),
    (MessageRequest, {"message": "hello\tthere"}),
])
def test_strict_request_validation(model, payload):
    with pytest.raises(ValidationError):
        model.model_validate(payload)


def test_player_parser_and_log_freshness():
    assert parse_player_lines(["[12:00:00] [Server thread/INFO]: There are 1 of a max of 20 players online: Steve"])[0][0].name == "Steve"
    assert parse_player_lines(["There are 0 of a max of 20 players online: "]) == ([], 0, 20)
    assert parse_player_lines(["[12:00:00] [Server thread/INFO]: <Eve> There are 1 of a max of 20 players online: Eve"]) is None
    assert parse_player_lines(["There are 2 of a max of 20 players online: Steve"]) is None
    assert parse_player_lines(["There are 1 of a max of 20 players online: @a"]) is None
    assert new_log_lines("old\nanchor", "anchor\nfresh") == ["fresh"]
    assert new_log_lines("old", "unrelated") == []
    assert new_log_lines("same", "same") == []


@pytest.mark.parametrize("prefix", ["", "[15:09:50] [Server thread/INFO]: ", "[15:09:50 INFO]: "])
def test_system_chat_player_feedback_and_spoof_rejection(prefix):
    assert parse_player_lines([f"{prefix}System chat: There are 0 of a max of 20 players online: "]) == ([], 0, 20)
    result = parse_player_lines([f"{prefix}System chat: There are 2 of a max of 20 players online: Steve, Alex"])
    assert [player.name for player in result[0]] == ["Steve", "Alex"]
    assert parse_player_lines([f"{prefix}<Eve> System chat: There are 0 of a max of 20 players online: "]) is None
    assert parse_player_lines([f"{prefix}System chat: <Eve> There are 0 of a max of 20 players online: "]) is None
    assert parse_player_lines([f"{prefix}System chat: There are 1 of a max of 20 players online: "]) is None


class FakeRemote:
    base_url = "https://panel.test"

    def __init__(self):
        self.detail = SimpleNamespace(status="3", reported_version="26.3", current_players=1, max_players=20)
        self.logs = deque(["baseline", "baseline\nThere are 1 of a max of 20 players online: Steve"])
        self.commands = []
        self.calls = []
        self.error = None

    async def get_instance_detail(self, *args):
        self.calls.append("detail")
        if self.error:
            raise self.error
        return self.detail

    async def get_output_log(self, *args):
        self.calls.append("log")
        return self.logs.popleft() if len(self.logs) > 1 else self.logs[0]

    async def send_command(self, daemon, instance, command):
        self.calls.append("command")
        self.commands.append(command)


@pytest_asyncio.fixture
async def harness(monkeypatch, tmp_path):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with factory() as db:
        node = McsmNode(name="node", base_url="https://panel.test", api_key_encrypted=encrypt_secret("key"), is_enabled=True)
        db.add(node)
        await db.flush()
        db.add(ServerInstance(node_id=node.id, remote_daemon_id="daemon", remote_instance_id="instance", name="Survival"))
        await db.commit()

    async def override_db():
        async with factory() as session:
            yield session

    user = User(username="tester", password_hash="", role="admin", is_active=True)
    remote = FakeRemote()
    monkeypatch.setattr("app.api.tools.McsmClient", lambda *args: remote)
    monkeypatch.setattr("app.api.players.McsmClient", lambda *args: remote)
    monkeypatch.setattr("app.services.player_service.QUERY_TIMEOUT", 0.05)
    monkeypatch.setattr("app.services.player_service.POLL_INTERVAL", 0.001)
    monkeypatch.setattr("app.services.version_data_service.DATA_ROOT", tmp_path)
    # Synthetic test data; this does not assert real 26.3 registry membership.
    folder = tmp_path / "26.3"
    folder.mkdir()
    (folder / "manifest.json").write_text(json.dumps({"version": "26.3", "command_profile": "java-1.20+", "source": "synthetic test fixture"}))
    for category, identifier in zip(CATEGORIES, ["diamond", "stone", "speed", "village_plains", "plains", "home"], strict=True):
        (folder / f"{category}.json").write_text(json.dumps([{"id": f"minecraft:{identifier}"}]))
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: user
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield SimpleNamespace(client=client, remote=remote, user=user, folder=folder)
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.asyncio
async def test_fresh_player_query_allows_viewer(harness):
    harness.user.role = "viewer"
    response = await harness.client.get("/api/v1/servers/1/players")
    assert response.status_code == 200
    assert response.json()["players"] == [{"name": "Steve"}]
    assert response.json()["refreshed"] is True
    assert harness.remote.commands == ["list"]
    assert harness.remote.calls == ["detail", "log", "command", "log"]


@pytest.mark.asyncio
async def test_stale_roster_is_never_current(harness):
    harness.remote.logs = deque(["There are 1 of a max of 20 players online: OldPlayer"])
    response = await harness.client.get("/api/v1/servers/1/players")
    assert response.json()["refreshed"] is False
    assert response.json()["players"] == []


@pytest.mark.asyncio
async def test_delayed_empty_roster_is_not_unavailable(harness):
    harness.remote.logs = deque(["baseline", "baseline", "baseline\nThere are 0 of a max of 20 players online: "])
    response = await harness.client.get("/api/v1/servers/1/players")
    assert response.json()["refreshed"] is True
    assert response.json()["online_count"] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("names", [[], ["Steve", "Alex"]])
async def test_real_adapter_ack_and_system_chat_roster(harness, monkeypatch, names):
    # Exercise the real HTTP adapter and query service through the API, so an
    # accepted UUID acknowledgment cannot regress back into an early 502.
    original_client = httpx.AsyncClient
    commands = []
    log = "baseline\n"

    def handler(request):
        nonlocal log
        assert request.url.params["apikey"] == "key"
        if request.url.path == "/api/instance":
            data = {"instanceUuid": "instance", "status": 3, "config": {}, "info": {"currentPlayers": len(names), "maxPlayers": 20}}
        elif request.url.path == "/api/protected_instance/outputlog":
            data = log
        elif request.url.path == "/api/protected_instance/command":
            commands.append(request.url.params["command"])
            log += f"[15:09:50] [Server thread/INFO]: System chat: There are {len(names)} of a max of 20 players online: {', '.join(names)}\nlist\n"
            data = {"instanceUuid": "instance"}
        else:
            pytest.fail(f"Unexpected remote endpoint: {request.url.path}")
        return httpx.Response(200, json={"status": 200, "data": data})

    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", lambda **kw: original_client(transport=httpx.MockTransport(handler), **kw))
    monkeypatch.setattr("app.api.players.McsmClient", McsmClient)
    response = await harness.client.get("/api/v1/servers/1/players")
    assert response.status_code == 200
    assert response.json()["refreshed"] is True
    assert response.json()["players"] == [{"name": name} for name in names]
    assert response.json()["online_count"] == len(names)
    assert response.json()["max_players"] == 20
    assert commands == ["list"]


@pytest.mark.asyncio
async def test_old_system_chat_empty_roster_is_still_not_fresh(harness):
    harness.remote.logs = deque(["[15:09:50] [Server thread/INFO]: System chat: There are 0 of a max of 20 players online: \nlist\n"])
    response = await harness.client.get("/api/v1/servers/1/players")
    assert response.json()["refreshed"] is False
    assert response.json()["message"]


ACTIONS = [
    ("players/Steve/kick", {}, "kick Steve"),
    ("players/Steve/ban", {}, "ban Steve"),
    ("players/Steve/pardon", {}, "pardon Steve"),
    ("players/Steve/message", {"message": "你好"}, "tell Steve 你好"),
    ("tools/give", {"target_player": "Steve", "item_id": "diamond", "count": 3}, "give Steve minecraft:diamond 3"),
    ("tools/effect", {"target_player": "Steve", "effect_id": "speed", "level": 2, "duration": "inf"}, "effect give Steve minecraft:speed infinite 1"),
    ("tools/teleport", {"target_player": "Steve", "x": 1.5, "y": 64, "z": -2}, "tp Steve 1.5 64 -2"),
    ("tools/fill", {"x1": 0, "y1": 60, "z1": 0, "x2": 1, "y2": 61, "z2": 1, "block_id": "stone"}, "fill 0 60 0 1 61 1 minecraft:stone replace"),
    ("tools/locate", {"query_type": "structure", "resource_id": "village_plains"}, "locate structure minecraft:village_plains"),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("path,payload,command", ACTIONS)
async def test_every_action_command(harness, path, payload, command):
    harness.remote.logs = deque(["baseline", "baseline\nThe nearest minecraft:village_plains is at [10, ~, 20] (22 blocks away)"])
    response = await harness.client.post(f"/api/v1/servers/1/{path}", json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["command"] == command
    assert response.json()["success"] is True
    assert harness.remote.commands == [command]
    if "locate" in path:
        assert "[10, ~, 20]" in response.json()["output"]


@pytest.mark.asyncio
@pytest.mark.parametrize("path,payload,command", ACTIONS)
async def test_viewer_cannot_write(harness, path, payload, command):
    harness.user.role = "viewer"
    response = await harness.client.post(f"/api/v1/servers/1/{path}", json=payload)
    assert response.status_code == 403
    assert harness.remote.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("path,payload,command", ACTIONS)
async def test_unauthenticated_cannot_write(harness, path, payload, command):
    del app.dependency_overrides[get_current_user]
    response = await harness.client.post(f"/api/v1/servers/1/{path}", json=payload)
    assert response.status_code == 401
    assert harness.remote.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["players", "tools/options"])
async def test_read_requires_login(harness, endpoint):
    del app.dependency_overrides[get_current_user]
    assert (await harness.client.get(f"/api/v1/servers/1/{endpoint}")).status_code == 401


@pytest.mark.asyncio
async def test_offline_does_not_send_commands(harness):
    harness.remote.detail.status = "0"
    response = await harness.client.get("/api/v1/servers/1/players")
    assert response.json()["refreshed"] is False
    response = await harness.client.post("/api/v1/servers/1/players/Steve/kick")
    assert response.status_code == 409
    assert harness.remote.commands == []


@pytest.mark.asyncio
@pytest.mark.parametrize("code", ["REMOTE_AUTH_FAILED", "REMOTE_UNREACHABLE", "REMOTE_TIMEOUT", "REMOTE_API_ERROR"])
async def test_remote_errors_are_never_success(harness, code):
    harness.remote.error = McsmApiError("remote unavailable", code=code)
    response = await harness.client.post("/api/v1/servers/1/players/Steve/kick")
    assert response.status_code == 502
    assert response.json()["detail"]["code"] == code
    assert harness.remote.commands == []


@pytest.mark.asyncio
async def test_version_membership_checked_on_backend(harness):
    payload = {"target_player": "Steve", "item_id": "not_real", "count": 1}
    response = await harness.client.post("/api/v1/servers/1/tools/give", json=payload)
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "RESOURCE_NOT_SUPPORTED"
    harness.remote.detail.reported_version = "26.3.1"
    payload["item_id"] = "diamond"
    response = await harness.client.post("/api/v1/servers/1/tools/give", json=payload)
    assert response.json()["detail"]["code"] == "VERSION_DATA_UNAVAILABLE"
    assert harness.remote.commands == []


@pytest.mark.asyncio
async def test_viewer_options_and_corrupt_data(harness):
    harness.user.role = "viewer"
    response = await harness.client.get("/api/v1/servers/1/tools/options")
    assert response.status_code == 200
    assert response.json()["items"][0]["id"] == "minecraft:diamond"
    (harness.folder / "items.json").write_text("broken")
    assert load_version_data("26.3").available is False
    assert load_version_data("../26.3").available is False


@pytest.mark.asyncio
@pytest.mark.parametrize("path,payload", [
    ("tools/give", {"target_player": "Steve", "item_id": "diamond", "count": 65}),
    ("tools/teleport", {"target_player": "Steve", "x": 30000001, "y": 64, "z": 0}),
    ("tools/fill", {"x1": 0, "y1": 0, "z1": 0, "x2": 100, "y2": 100, "z2": 100, "block_id": "stone"}),
    ("tools/effect", {"target_player": "Steve", "effect_id": "speed", "level": 2, "duration": -1}),
    ("players/Steve/message", {"message": "hello\nstop"}),
    ("players/@a/kick", {}),
])
async def test_invalid_api_arguments_never_reach_remote(harness, path, payload):
    response = await harness.client.post(f"/api/v1/servers/1/{path}", json=payload)
    assert response.status_code == 422
    assert harness.remote.calls == []


@pytest.mark.asyncio
async def test_effect_level_is_also_limited_by_version_data(harness):
    (harness.folder / "effects.json").write_text(json.dumps([{"id": "minecraft:speed", "max_level": 1}]))
    response = await harness.client.post("/api/v1/servers/1/tools/effect", json={"target_player": "Steve", "effect_id": "speed", "level": 2, "duration": 60})
    assert response.status_code == 422
    assert harness.remote.commands == []


@pytest.mark.asyncio
@pytest.mark.parametrize("query_type,resource", [("biome", "plains"), ("poi", "home")])
async def test_other_locate_types_and_output_timeout_do_not_resend(harness, query_type, resource):
    harness.remote.logs = deque(["baseline"])
    response = await harness.client.post("/api/v1/servers/1/tools/locate", json={"query_type": query_type, "resource_id": resource})
    assert response.status_code == 200
    assert response.json()["output"] is None
    assert "暂未获取" in response.json()["message"]
    assert harness.remote.commands == [f"locate {query_type} minecraft:{resource}"]


@pytest.mark.asyncio
async def test_locate_output_failure_after_delivery_is_reported_truthfully(harness, monkeypatch):
    async def log(*args):
        if harness.remote.commands:
            raise McsmApiError("output unavailable", code="REMOTE_UNREACHABLE")
        return "baseline"
    monkeypatch.setattr(harness.remote, "get_output_log", log)
    response = await harness.client.post("/api/v1/servers/1/tools/locate", json={"query_type": "structure", "resource_id": "village_plains"})
    assert response.status_code == 200
    assert response.json()["success"] is True
    assert response.json()["output"] is None
    assert len(harness.remote.commands) == 1


def test_importer_source_ids_and_translations():
    raw = {name: {"entries": {identifier: {}}} for name, identifier in [
        ("minecraft:item", "minecraft:test_item"), ("minecraft:block", "minecraft:test_block"), ("minecraft:mob_effect", "minecraft:test_effect")
    ]}
    converted = convert_registries(raw, "26.3", {"zh_cn": {"item.minecraft.test_item": "测试物品"}})
    assert converted["items"][0]["name_zh"] == "测试物品"
    assert converted["structures"] == []
    with pytest.raises(ValueError):
        convert_registries({}, "26.3", {})

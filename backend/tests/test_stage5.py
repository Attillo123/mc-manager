import asyncio
import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.dependencies import get_current_user
from app.core.crypto import encrypt_secret
from app.core.database import Base, get_db
from app.import_gamerules import import_rules
from app.import_version_data import main as import_registries
from app.main import app
from app.models.backup_job import BackupJob
from app.models.mcsm_node import McsmNode
from app.models.server_instance import ServerInstance
from app.models.user import User
from app.schemas.stage5 import BackupRequest, RuleDefinition, RuleValueRequest
from app.services import backup_service
from app.services.gamerule_service import (
    build_rule_command,
    load_gamerules,
    parse_rule_line,
)
from app.services.mcsm_client import McsmApiError, McsmClient
from app.services.player_service import console_message
from app.services.whitelist_service import parse_whitelist_line, whitelist_enabled

# Synthetic definitions, deliberately not shipped as a real 26.3 catalog.
RULES = [
    {"name": "minecraft:keep_inventory", "type": "bool", "default": False},
    {"name": "minecraft:random_tick_speed", "type": "int", "default": 3, "minimum": 0, "maximum": 2147483647},
    {"name": "test_float_rule", "type": "float", "default": 1.0, "minimum": 0.0, "maximum": 100.0},
]


def test_rule_types_commands_and_output():
    boolean, integer, decimal = [RuleDefinition.model_validate(row) for row in RULES]
    assert build_rule_command(boolean, True) == "gamerule minecraft:keep_inventory true"
    assert build_rule_command(integer, 12) == "gamerule minecraft:random_tick_speed 12"
    assert build_rule_command(decimal, 0.0000001) == "gamerule test_float_rule 0.0000001"
    assert parse_rule_line("Gamerule minecraft:keep_inventory is currently set to: false", boolean) is False
    assert parse_rule_line("Gamerule keep_inventory is currently set to: true", boolean) is True
    assert parse_rule_line("<Eve> Gamerule keep_inventory is currently set to: true", boolean) is None
    assert parse_rule_line("Gamerule minecraft:keep_inventory is currently set to: 1", boolean) is None
    assert parse_rule_line("Gamerule minecraft:random_tick_speed is currently set to: -1", integer) is None
    for rule, value in [(boolean, 1), (integer, True), (integer, 1.5), (integer, -1), (decimal, float("nan")), (decimal, float("inf"))]:
        with pytest.raises(ValueError):
            build_rule_command(rule, value)


@pytest.mark.parametrize("feedback,expected", [
    ("Game rule freeze_damage is currently set to true", True),
    ("Game rule freeze_damage is currently set to false", False),
    ("Game rule minecraft:freeze_damage is currently set to true", True),
    ("Game rule minecraft:freeze_damage is currently set to: false", False),
    ("Gamerule freeze_damage is currently set to: true", True),
    ("freeze_damage is currently set to: false", False),
])
def test_rule_query_feedback_formats(feedback, expected):
    rule = RuleDefinition(name="minecraft:freeze_damage", type="bool", default=True)
    line = console_message(f"[12:38:18] [Server thread/INFO]: System chat: {feedback}")
    assert parse_rule_line(line, rule) is expected


@pytest.mark.parametrize("feedback", [
    "Game rule fire_damage is currently set to true",
    "Game rule custom:freeze_damage is currently set to true",
    "Game rule freeze_damage is now set to true",
    "Game rule freeze_damage is currently set to 1",
    "Game rule freeze_damage is currently set to True",
    "Game rule freeze_damage is currently set to true trailing text",
    "<Eve> Game rule freeze_damage is currently set to true",
    "<Eve> System chat: Game rule freeze_damage is currently set to true",
    "System chat: <Eve> Game rule freeze_damage is currently set to true",
])
def test_rule_query_feedback_rejects_other_rules_and_player_chat(feedback):
    rule = RuleDefinition(name="minecraft:freeze_damage", type="bool", default=True)
    line = console_message(f"[12:38:18] [Server thread/INFO]: {feedback}")
    assert parse_rule_line(line, rule) is None


def test_modern_rule_numeric_feedback():
    integer = RuleDefinition.model_validate(RULES[1])
    decimal = RuleDefinition.model_validate(RULES[2])
    assert parse_rule_line("Game rule random_tick_speed is currently set to 0", integer) == 0
    assert parse_rule_line("Game rule minecraft:random_tick_speed is currently set to 12", integer) == 12
    assert parse_rule_line("Game rule random_tick_speed is currently set to -1", integer) is None
    assert parse_rule_line("Game rule random_tick_speed is currently set to 1.5", integer) is None
    assert parse_rule_line("Game rule test_float_rule is currently set to 1.5", decimal) == 1.5


@pytest.mark.parametrize("definition", [
    {**RULES[0], "name": "keep_inventory\nstop"},
    {**RULES[0], "default": 1},
    {**RULES[0], "minimum": 0},
    {**RULES[1], "minimum": None},
    {**RULES[1], "maximum": 1},
    {**RULES[1], "minimum": 0.5},
    {**RULES[2], "default": float("inf")},
])
def test_invalid_rule_catalog_entries(definition):
    with pytest.raises(ValidationError):
        RuleDefinition.model_validate(definition)


@pytest.mark.parametrize("payload", [{"value": "true"}, {"value": "2"}, {"value": float("nan")}, {"value": True, "command": "stop"}])
def test_strict_rule_requests(payload):
    with pytest.raises(ValidationError):
        RuleValueRequest.model_validate(payload)


@pytest.mark.parametrize("directory", ["..", "/world", "world/../ops", "world\\ops", "-world", "world\nstop", "world;stop", "$(stop)", "world&stop", "world "])
def test_backup_rejects_unsafe_targets(directory):
    with pytest.raises(ValidationError):
        BackupRequest(request_id=str(uuid4()), directories=[directory])


def test_whitelist_parsing_and_unknown_status():
    assert whitelist_enabled("#white-list=false\nwhite-list=true\n") is True
    assert whitelist_enabled("white-list=broken") is None
    assert whitelist_enabled("#white-list=false") is None
    assert parse_whitelist_line("There are 2 whitelisted player(s): Steve, Alex") == ["Steve", "Alex"]
    assert parse_whitelist_line("There are no whitelisted players") == []
    assert parse_whitelist_line("There are 0 whitelisted players: ") == []
    assert parse_whitelist_line("<Eve> There are no whitelisted players") is None
    assert parse_whitelist_line("There are 1 whitelisted player(s): @a") is None
    assert parse_whitelist_line("There are 2 whitelisted player(s): Steve") is None


def test_catalog_import_exact_version_and_no_overwrite(tmp_path, monkeypatch):
    source = tmp_path / "rules.json"
    source.write_text(json.dumps({"version": "26.3", "rules": RULES}), encoding="utf-8")
    root = tmp_path / "data"
    monkeypatch.setattr("app.services.version_data_service.DATA_ROOT", root)
    import_rules(source, "26.3", "synthetic test only", root)
    assert load_gamerules("26.3").available
    assert not load_gamerules("26.3.1").available
    assert not load_gamerules("../26.3").available
    with pytest.raises(FileExistsError):
        import_rules(source, "26.3", "must not overwrite", root)
    with pytest.raises(ValueError, match="version"):
        import_rules(source, "1.20", "mismatched source", root)
    installed = root / "26.3" / "gamerules.json"
    installed.write_text(json.dumps({"version": "26.3", "source": "test", "rules": RULES + [RULES[0]]}), encoding="utf-8")
    assert not load_gamerules("26.3").available


def test_item_import_preserves_existing_gamerules(tmp_path, monkeypatch):
    root = tmp_path / "data"
    folder = root / "26.3"
    folder.mkdir(parents=True)
    rules = json.dumps({"version": "26.3", "source": "synthetic", "rules": RULES})
    (folder / "gamerules.json").write_text(rules)
    source = tmp_path / "registries.json"
    source.write_text(json.dumps({key: {"entries": {"minecraft:test_entry": {}}} for key in ("minecraft:item", "minecraft:block", "minecraft:mob_effect")}))
    monkeypatch.setattr("app.import_version_data.DATA_ROOT", root)
    monkeypatch.setattr("sys.argv", ["import_version_data", "--version", "26.3", "--registries", str(source), "--source", "synthetic test"])
    import_registries()
    assert (folder / "gamerules.json").read_text() == rules
    assert (folder / "items.json").is_file()
    with pytest.raises(SystemExit):
        import_registries()


class FakeRemote:
    base_url = "https://panel.test"

    def __init__(self):
        self.detail = SimpleNamespace(status="3", reported_version="26.3")
        self.log = "baseline\n"
        self.commands = []
        self.compress_calls = []
        self.files = {"/server.properties": "white-list=true\nlevel-name=world\n", "/whitelist.json": '[{"name":"Steve","uuid":"ignored"}]'}
        self.folders = ["world", "world_nether", "world_the_end"]
        self.task_count = 0
        self.file_error = None
        self.detail_error = None
        self.compress_error = None
        self.stale = False
        self.output = None
        self.log_limit = None
        self.compress_started = asyncio.Event()
        self.compress_gate = None

    async def get_instance_detail(self, *_):
        if self.detail_error:
            raise self.detail_error
        return self.detail

    async def get_output_log(self, *_):
        return self.log

    async def send_command(self, daemon, instance, command):
        self.commands.append(command)
        if not self.stale:
            line = self.output or ("There are 1 whitelisted player(s): Steve" if command == "whitelist list" else f"Gamerule {command.split()[1]} is currently set to: false")
            self.log += f"[12:00:00] [Server thread/INFO]: {line}\n"
            if self.log_limit is not None:
                self.log = self.log[-self.log_limit:]

    async def read_file(self, daemon, instance, path):
        if self.file_error:
            raise self.file_error
        return self.files[path]

    async def file_status(self, *_):
        if self.file_error:
            raise self.file_error
        return {"instanceFileTask": self.task_count}

    async def list_root_directories(self, *_):
        return self.folders

    async def compress_backup(self, daemon, instance, archive, directories):
        self.compress_calls.append((daemon, instance, archive, directories))
        self.compress_started.set()
        if self.compress_gate is not None:
            await self.compress_gate.wait()
        if self.compress_error:
            raise self.compress_error


@pytest_asyncio.fixture
async def harness(monkeypatch, tmp_path):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with factory() as db:
        node = McsmNode(name="node", base_url="https://panel.test", api_key_encrypted=encrypt_secret("secret-test-key"), is_enabled=True)
        db.add(node)
        await db.flush()
        for name in ("Survival", "Creative"):
            db.add(ServerInstance(node_id=node.id, remote_daemon_id="daemon", remote_instance_id=name, name=name, reported_version="26.3"))
        await db.commit()

    async def override_db():
        async with factory() as db:
            yield db

    user = User(username="tester", password_hash="", role="admin", is_active=True)
    remote = FakeRemote()
    queue = []
    monkeypatch.setattr("app.api.stage5_access.McsmClient", lambda *_: remote)
    monkeypatch.setattr("app.api.backups.McsmClient", lambda *_: remote)
    monkeypatch.setattr(backup_service, "SessionFactory", factory)
    monkeypatch.setattr(backup_service, "start_backup_task", lambda *args: queue.append(args))
    monkeypatch.setattr("app.services.console_query_service.QUERY_TIMEOUT", 0.03)
    monkeypatch.setattr("app.services.console_query_service.POLL_INTERVAL", 0.001)
    monkeypatch.setattr("app.services.version_data_service.DATA_ROOT", tmp_path)
    folder = tmp_path / "26.3"
    folder.mkdir()
    (folder / "gamerules.json").write_text(json.dumps({"version": "26.3", "source": "synthetic", "rules": RULES}))
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: user
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            yield SimpleNamespace(client=client, remote=remote, user=user, queue=queue, factory=factory)
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.asyncio
async def test_rule_queries_and_version_is_checked_on_every_write(harness):
    h = harness
    catalog = await h.client.get("/api/v1/servers/1/gamerules")
    assert catalog.json()["available"]
    assert len(catalog.json()["rules"]) == 3
    h.user.role = "viewer"
    current = await h.client.get("/api/v1/servers/1/gamerules/minecraft:keep_inventory")
    assert current.json() == {"name": "minecraft:keep_inventory", "value": False, "refreshed": True, "message": None}
    h.user.role = "admin"
    result = await h.client.put("/api/v1/servers/1/gamerules/minecraft:keep_inventory", json={"value": True})
    assert result.status_code == 200
    assert h.remote.commands[-1] == "gamerule minecraft:keep_inventory true"
    h.remote.detail.reported_version = "1.20"
    result = await h.client.put("/api/v1/servers/1/gamerules/minecraft:keep_inventory", json={"value": True})
    assert result.status_code == 422
    assert len(h.remote.commands) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [True, False])
async def test_rule_query_reads_26_3_system_chat(harness, tmp_path, value):
    catalog_path = tmp_path / "26.3" / "gamerules.json"
    catalog = json.loads(catalog_path.read_text())
    catalog["rules"].append({"name": "minecraft:freeze_damage", "type": "bool", "default": True})
    catalog_path.write_text(json.dumps(catalog))
    harness.remote.output = f"System chat: Game rule freeze_damage is currently set to {str(value).lower()}"
    result = await harness.client.get("/api/v1/servers/1/gamerules/minecraft:freeze_damage")
    assert result.status_code == 200
    assert result.json() == {"name": "minecraft:freeze_damage", "value": value, "refreshed": True, "message": None}
    assert harness.remote.commands == ["gamerule minecraft:freeze_damage"]


@pytest.mark.asyncio
@pytest.mark.parametrize("name,value", [("freeze_damage", True), ("freeze_damage", False), ("random_tick_speed", 0)])
async def test_rule_query_returns_new_value_from_full_64kb_window(harness, tmp_path, name, value):
    catalog_path = tmp_path / "26.3" / "gamerules.json"
    catalog = json.loads(catalog_path.read_text())
    catalog["rules"].append({"name": "minecraft:freeze_damage", "type": "bool", "default": True})
    catalog_path.write_text(json.dumps(catalog))
    old_value = "false" if value is True else "true" if value is False else "3"
    old = f"[11:00:00] [Server thread/INFO]: System chat: Game rule {name} is currently set to {old_value}\n"
    harness.remote.log = ("old history filling the output window\n" * 2000 + old)[-65536:]
    harness.remote.log_limit = 65536
    harness.remote.output = f"System chat: Game rule {name} is currently set to {str(value).lower()}"
    result = await harness.client.get(f"/api/v1/servers/1/gamerules/minecraft:{name}")
    assert len(harness.remote.log) == 65536
    assert result.status_code == 200
    assert result.json() == {"name": f"minecraft:{name}", "value": value, "refreshed": True, "message": None}
    assert harness.remote.commands == [f"gamerule minecraft:{name}"]


@pytest.mark.asyncio
@pytest.mark.parametrize("output", [
    "System chat: Game rule fire_damage is currently set to true",
    "<Eve> Game rule keep_inventory is currently set to true",
])
async def test_rule_query_ignores_unrelated_modern_feedback(harness, output):
    harness.remote.output = output
    result = await harness.client.get("/api/v1/servers/1/gamerules/minecraft:keep_inventory")
    assert result.status_code == 200
    assert result.json()["value"] is None and result.json()["refreshed"] is False
    assert len(harness.remote.commands) == 1


@pytest.mark.asyncio
async def test_rule_query_ignores_stale_26_3_system_chat(harness):
    harness.remote.stale = True
    harness.remote.log = "[12:38:18] [Server thread/INFO]: System chat: Game rule keep_inventory is currently set to true\n"
    result = await harness.client.get("/api/v1/servers/1/gamerules/minecraft:keep_inventory")
    assert result.status_code == 200
    assert result.json()["value"] is None and result.json()["refreshed"] is False
    assert len(harness.remote.commands) == 1


@pytest.mark.asyncio
async def test_stale_gamerule_and_whitelist_are_never_current(harness):
    h = harness
    h.remote.stale = True
    h.remote.log = "Gamerule minecraft:keep_inventory is currently set to: true\nThere are no whitelisted players\n"
    result = (await h.client.get("/api/v1/servers/1/gamerules/minecraft:keep_inventory")).json()
    assert result["refreshed"] is False and result["value"] is None
    result = (await h.client.get("/api/v1/servers/1/whitelist")).json()
    assert result["members_refreshed"] is False
    assert result["enabled"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize("rule,value", [("minecraft:random_tick_speed", True), ("minecraft:random_tick_speed", -1), ("minecraft:random_tick_speed", 1.1), ("minecraft:keep_inventory", 1), ("otherRule", True), ("keepInventory%0Astop", True)])
async def test_invalid_rule_writes_never_send(harness, rule, value):
    result = await harness.client.put(f"/api/v1/servers/1/gamerules/{rule}", json={"value": value})
    assert result.status_code == 422
    assert not harness.remote.commands


@pytest.mark.asyncio
async def test_whitelist_online_offline_and_unknown_configuration(harness):
    h = harness
    result = (await h.client.get("/api/v1/servers/1/whitelist")).json()
    assert result["players"] == ["Steve"] and result["members_source"] == "console"
    assert result["enabled"] is True and result["status_source"] == "server.properties"
    h.remote.detail.status = "0"
    result = (await h.client.get("/api/v1/servers/1/whitelist")).json()
    assert result["members_source"] == "whitelist.json"
    h.remote.files["/server.properties"] = "white-list=garbled"
    h.remote.files["/whitelist.json"] = "invalid-json"
    result = (await h.client.get("/api/v1/servers/1/whitelist")).json()
    assert result["enabled"] is None and not result["members_refreshed"]
    h.remote.detail.status = "3"
    h.remote.file_error = McsmApiError("file denied", code="REMOTE_AUTH_FAILED", status_code=403)
    result = (await h.client.get("/api/v1/servers/1/whitelist")).json()
    assert result["enabled"] is None and result["members_refreshed"]


@pytest.mark.asyncio
@pytest.mark.parametrize("method,path,payload,command", [
    ("POST", "on", None, "whitelist on"),
    ("POST", "off", None, "whitelist off"),
    ("POST", "reload", None, "whitelist reload"),
    ("POST", "players", {"player": "Steve"}, "whitelist add Steve"),
    ("DELETE", "players/Steve", None, "whitelist remove Steve"),
])
async def test_whitelist_commands(harness, method, path, payload, command):
    result = await harness.client.request(method, f"/api/v1/servers/1/whitelist/{path}", json=payload)
    assert result.status_code == 200
    assert harness.remote.commands == [command]


@pytest.mark.asyncio
async def test_whitelist_injection_offline_and_remote_failure(harness):
    h = harness
    assert (await h.client.post("/api/v1/servers/1/whitelist/players", json={"player": "@a"})).status_code == 422
    assert (await h.client.delete("/api/v1/servers/1/whitelist/players/Steve%0Astop")).status_code == 422
    h.remote.detail.status = "0"
    assert (await h.client.post("/api/v1/servers/1/whitelist/on")).status_code == 409
    h.remote.detail_error = McsmApiError("节点不可达", code="REMOTE_UNREACHABLE")
    result = await h.client.get("/api/v1/servers/1/gamerules")
    assert result.status_code == 502 and result.json()["detail"]["code"] == "REMOTE_UNREACHABLE"
    assert not h.remote.commands


@pytest.mark.asyncio
@pytest.mark.parametrize("method,path,payload", [
    ("PUT", "gamerules/minecraft:keep_inventory", {"value": True}),
    ("POST", "whitelist/on", None), ("POST", "whitelist/off", None),
    ("POST", "whitelist/reload", None), ("POST", "whitelist/players", {"player": "Steve"}),
    ("DELETE", "whitelist/players/Steve", None),
    ("POST", "backup", {"request_id": str(uuid4()), "directories": ["world"]}),
])
async def test_viewer_all_writes_rejected(harness, method, path, payload):
    harness.user.role = "viewer"
    result = await harness.client.request(method, f"/api/v1/servers/1/{path}", json=payload)
    assert result.status_code == 403
    assert not harness.remote.commands and not harness.queue


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["gamerules", "gamerules/minecraft:keep_inventory", "whitelist", "backup/capability", "backups", "backup/missing"])
async def test_all_reads_require_login(harness, path):
    app.dependency_overrides.pop(get_current_user)
    assert (await harness.client.get(f"/api/v1/servers/1/{path}")).status_code == 401


def backup_payload():
    return {"request_id": str(uuid4()), "directories": ["world"]}


@pytest.mark.asyncio
async def test_backup_capability_depends_on_remote_and_stop_state(harness):
    h = harness
    h.user.role = "viewer"
    endpoint = "/api/v1/servers/1/backup/capability"
    assert (await h.client.get(endpoint)).json()["state"] == "stop_required"
    h.remote.detail.status = "0"
    supported = (await h.client.get(endpoint)).json()
    assert supported["available"] and supported["suggested_directory"] == "world"
    h.remote.task_count = 1
    assert (await h.client.get(endpoint)).json()["state"] == "busy"
    h.remote.file_error = McsmApiError("unsupported", status_code=404)
    assert (await h.client.get(endpoint)).json()["state"] == "unsupported"
    h.remote.file_error = McsmApiError("API Key 无效", code="REMOTE_AUTH_FAILED", status_code=403)
    assert (await h.client.get(endpoint)).json()["state"] == "unavailable"


@pytest.mark.asyncio
async def test_backup_acceptance_idempotency_and_persistent_completion(harness):
    h = harness
    h.remote.detail.status = "0"
    payload = backup_payload()
    endpoint = "/api/v1/servers/1/backup"
    result = await h.client.post(endpoint, json=payload)
    assert result.status_code == 202 and result.json()["status"] == "queued"
    assert not h.remote.compress_calls
    duplicate = await h.client.post(endpoint, json=payload)
    assert duplicate.json()["id"] == payload["request_id"] and len(h.queue) == 1
    assert (await h.client.post(endpoint, json=backup_payload())).status_code == 409
    assert (await h.client.post("/api/v1/servers/1/start")).status_code == 409
    assert (await h.client.post("/api/v1/servers/1/restart")).status_code == 409
    assert (await h.client.get(f"/api/v1/servers/2/backup/{payload['request_id']}")).status_code == 404
    await backup_service.run_backup(*h.queue.pop())
    h.user.role = "viewer"
    completed = (await h.client.get(f"{endpoint}/{payload['request_id']}")).json()
    assert completed["status"] == "succeeded" and completed["finished_at"]
    assert len(h.remote.compress_calls) == 1
    assert (await h.client.get("/api/v1/servers/1/backups")).json()[0]["status"] == "succeeded"
    async with h.factory() as db:
        assert (await db.get(BackupJob, payload["request_id"])).active_server_id is None


@pytest.mark.asyncio
async def test_backup_rejects_running_missing_and_invalid_targets(harness):
    h = harness
    assert (await h.client.post("/api/v1/servers/1/backup", json=backup_payload())).status_code == 409
    h.remote.detail.status = "0"
    payload = {**backup_payload(), "directories": ["absent"]}
    assert (await h.client.post("/api/v1/servers/1/backup", json=payload)).status_code == 422
    payload["directories"] = ["world", "world"]
    assert (await h.client.post("/api/v1/servers/1/backup", json=payload)).status_code == 422
    assert not h.queue


@pytest.mark.asyncio
async def test_backup_shutdown_cancels_worker_as_unknown_and_keeps_instance_lock(harness):
    h = harness
    h.remote.detail.status = "0"
    payload = backup_payload()
    assert (await h.client.post("/api/v1/servers/1/backup", json=payload)).status_code == 202
    h.remote.compress_gate = asyncio.Event()
    task = asyncio.create_task(backup_service.run_backup(*h.queue.pop()))
    backup_service._tasks.add(task)
    task.add_done_callback(backup_service._tasks.discard)
    await asyncio.wait_for(h.remote.compress_started.wait(), timeout=1)

    await backup_service.close_backup_tasks()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert len(h.remote.compress_calls) == 1
    async with h.factory() as db:
        job = await db.get(BackupJob, payload["request_id"])
        assert job.status == "unknown"
        assert job.active_server_id == 1
    recovered = await h.client.get(f"/api/v1/servers/1/backup/{payload['request_id']}")
    assert recovered.json()["status"] == "unknown"
    async with h.factory() as db:
        job = await db.get(BackupJob, payload["request_id"])
        assert job.active_server_id is None


@pytest.mark.asyncio
async def test_backup_rechecks_before_compression(harness):
    h = harness
    h.remote.detail.status = "0"
    payload = backup_payload()
    await h.client.post("/api/v1/servers/1/backup", json=payload)
    h.remote.detail.status = "3"
    await backup_service.run_backup(*h.queue.pop())
    job = (await h.client.get(f"/api/v1/servers/1/backup/{payload['request_id']}")).json()
    assert job["status"] == "failed" and not h.remote.compress_calls


@pytest.mark.asyncio
@pytest.mark.parametrize("error,status", [
    (McsmApiError("timeout", code="REMOTE_TIMEOUT"), "unknown"),
    (McsmApiError("lost", code="REMOTE_UNREACHABLE"), "unknown"),
    (McsmApiError("proxy failed", code="REMOTE_HTTP_ERROR", status_code=504), "unknown"),
    (McsmApiError("no completion", code="REMOTE_BACKUP_UNCONFIRMED"), "unknown"),
    (McsmApiError("compression failed", code="REMOTE_API_ERROR"), "failed"),
    (McsmApiError("denied", code="REMOTE_AUTH_FAILED", status_code=403), "failed"),
])
async def test_backup_errors_never_auto_retry(harness, error, status):
    h = harness
    h.remote.detail.status = "0"
    payload = backup_payload()
    await h.client.post("/api/v1/servers/1/backup", json=payload)
    h.remote.compress_error = error
    await backup_service.run_backup(*h.queue.pop())
    h.remote.task_count = 1
    job = (await h.client.get(f"/api/v1/servers/1/backup/{payload['request_id']}")).json()
    assert job["status"] == status
    assert len(h.remote.compress_calls) == 1
    async with h.factory() as db:
        stored = await db.get(BackupJob, payload["request_id"])
        assert (stored.active_server_id is None) == (status == "failed")
    h.remote.task_count = 0
    job = (await h.client.get(f"/api/v1/servers/1/backup/{payload['request_id']}")).json()
    assert job["status"] == status  # file tasks=0 must never imply successful backup


@pytest.mark.asyncio
async def test_orphaned_jobs_become_unknown_and_history_survives_remote_outage(harness):
    h = harness
    h.remote.detail.status = "0"
    payload = backup_payload()
    await h.client.post("/api/v1/servers/1/backup", json=payload)
    async with h.factory() as db:
        job = await db.get(BackupJob, payload["request_id"])
        job.deadline_at = datetime.now(UTC) - timedelta(minutes=1)
        await db.commit()
    h.remote.task_count = 1
    result = (await h.client.get(f"/api/v1/servers/1/backup/{payload['request_id']}")).json()
    assert result["status"] == "unknown"
    h.remote.detail_error = McsmApiError("offline")
    assert (await h.client.get("/api/v1/servers/1/backups")).status_code == 200
    async with h.factory() as db:
        assert await db.scalar(select(BackupJob.id).where(BackupJob.active_server_id == 1))


@pytest.mark.asyncio
@pytest.mark.parametrize("busy", [True, False])
async def test_rejected_backup_creation_keeps_reconciled_recovery(harness, busy):
    h = harness
    h.remote.detail.status = "0"
    payload = backup_payload()
    assert (await h.client.post("/api/v1/servers/1/backup", json=payload)).status_code == 202
    async with h.factory() as db:
        job = await db.get(BackupJob, payload["request_id"])
        job.deadline_at = datetime.now(UTC) - timedelta(minutes=1)
        await db.commit()
    h.remote.task_count = 1 if busy else 0
    h.remote.detail.status = "3"
    response = await h.client.post("/api/v1/servers/1/backup", json=backup_payload())
    assert response.status_code == 409
    assert response.json()["code"] == ("BACKUP_BUSY" if busy else "BACKUP_UNAVAILABLE")
    async with h.factory() as db:
        job = await db.get(BackupJob, payload["request_id"])
        assert job.status == "unknown"
        assert job.active_server_id == (1 if busy else None)
    assert len(h.queue) == 1 and not h.remote.compress_calls


@pytest.mark.asyncio
async def test_adapter_file_methods_use_documented_requests(monkeypatch):
    requests = []
    timeouts = []
    original_client = httpx.AsyncClient

    def handler(request):
        requests.append(request)
        assert request.url.params["apikey"] == "test-only-secret"
        assert request.url.params["daemonId"] == "d" and request.url.params["uuid"] == "i"
        assert request.headers["X-Requested-With"] == "XMLHttpRequest"
        data = {"/api/files/": "white-list=true", "/api/files/status": {"instanceFileTask": 0}, "/api/files/list": {"total": 1, "items": [{"name": "world", "type": 0}]}, "/api/files/compress": True}[request.url.path]
        return httpx.Response(200, json={"status": 200, "data": data})

    def mock_client(**kw):
        timeouts.append(kw["timeout"])
        return original_client(transport=httpx.MockTransport(handler), **kw)
    monkeypatch.setattr("app.services.mcsm_client.httpx.AsyncClient", mock_client)
    client = McsmClient("https://panel.test", "test-only-secret")
    assert await client.read_file("d", "i", "/server.properties") == "white-list=true"
    assert (await client.file_status("d", "i"))["instanceFileTask"] == 0
    assert await client.list_root_directories("d", "i") == ["world"]
    await client.compress_backup("d", "i", "/archive.zip", ["world"])
    assert timeouts[-1] == 1800.0 and timeouts[0] == 15.0
    assert requests[0].method == "PUT" and json.loads(requests[0].content) == {"target": "/server.properties"}
    assert requests[-1].method == "POST" and json.loads(requests[-1].content) == {"type": 1, "code": "utf-8", "source": "/archive.zip", "targets": ["/world"]}


@pytest.mark.asyncio
@pytest.mark.parametrize("data", [False, None, 1, {"taskId": "not-completion"}])
async def test_adapter_compression_requires_true(monkeypatch, data):
    async def request(*args, **kwargs):
        return data
    monkeypatch.setattr(McsmClient, "_request", request)
    with pytest.raises(McsmApiError, match="未确认"):
        await McsmClient("https://test", "key").compress_backup("d", "i", "/archive.zip", ["world"])

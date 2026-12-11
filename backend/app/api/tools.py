from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_current_user, require_admin
from app.api.servers import get_server_with_node
from app.core.crypto import decrypt_secret
from app.core.database import get_db
from app.models.user import User
from app.schemas.stage4 import (
    EffectRequest,
    FillRequest,
    GiveRequest,
    LocateRequest,
    TeleportRequest,
    ToolResult,
)
from app.services.mcsm_client import McsmApiError, McsmClient
from app.services.minecraft_commands import (
    build_effect_command,
    build_fill_command,
    build_give_command,
    build_locate_command,
    build_teleport_command,
)
from app.services.player_service import query_locate
from app.services.version_data_service import (
    ToolOptions,
    VersionDataError,
    load_version_data,
    require_resource,
)

router = APIRouter(prefix="/servers", tags=["tools"])
commands_router = APIRouter(prefix="/servers", tags=["tools"])


async def send_tool_command(server_id: int, command: str, db: AsyncSession, category: str | None = None, resource_id: str | None = None, level: int | None = None) -> ToolResult:
    server, node = await get_server_with_node(server_id, db)
    try:
        client = McsmClient(node.base_url, decrypt_secret(node.api_key_encrypted))
        detail = await client.get_instance_detail(server.remote_daemon_id, server.remote_instance_id)
        if detail.status != "3":
            raise HTTPException(409, detail={"code": "SERVER_NOT_RUNNING", "message": "服务器未处于运行状态，请启动并等待 Minecraft 就绪。"})
        if category:
            entry = require_resource(load_version_data(detail.reported_version), category, resource_id)
            if level is not None and level > entry.max_level:
                raise ValueError(f"目标版本该效果等级不能超过 {entry.max_level}")
        output = None
        if command.startswith("locate "):
            output = await query_locate(client, server.remote_daemon_id, server.remote_instance_id, command)
        else:
            await client.send_command(server.remote_daemon_id, server.remote_instance_id, command)
    except McsmApiError as exc:
        raise HTTPException(status_code=502, detail={"code": exc.code, "message": str(exc)}) from exc
    except VersionDataError as exc:
        raise HTTPException(422, detail={"code": exc.code, "message": str(exc)}) from exc
    except ValueError as exc:
        raise command_error(exc) from exc
    return ToolResult(success=True, command=command, output=output, message="命令已发送；Minecraft 执行结果请以服务器输出为准。" + ("暂未获取查询结果，请在 MCSManager 控制台查看，避免重复提交。" if command.startswith("locate ") and output is None else ""))


def command_error(exc: ValueError) -> HTTPException:
    return HTTPException(status_code=422, detail={"code": "INVALID_COMMAND_ARGUMENT", "message": str(exc)})


options_router = APIRouter(prefix="/servers", tags=["tools"])


@options_router.get("/{server_id}/tools/options", response_model=ToolOptions)
async def tool_options(server_id: int, _: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> ToolOptions:
    server, node = await get_server_with_node(server_id, db)
    try:
        detail = await McsmClient(node.base_url, decrypt_secret(node.api_key_encrypted)).get_instance_detail(server.remote_daemon_id, server.remote_instance_id)
    except McsmApiError as exc:
        raise HTTPException(502, detail={"code": exc.code, "message": str(exc)}) from exc
    return load_version_data(detail.reported_version)


@commands_router.post("/{server_id}/tools/give", response_model=ToolResult)
async def give_item(
    payload: GiveRequest, server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
) -> ToolResult:
    try:
        command = build_give_command(payload.target_player, payload.item_id, payload.count)
    except ValueError as exc:
        raise command_error(exc) from exc
    return await send_tool_command(server_id, command, db, "items", payload.item_id)


@commands_router.post("/{server_id}/tools/effect", response_model=ToolResult)
async def give_effect(
    payload: EffectRequest, server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
) -> ToolResult:
    try:
        command = build_effect_command(payload.target_player, payload.effect_id, payload.level, payload.duration)
    except ValueError as exc:
        raise command_error(exc) from exc
    return await send_tool_command(server_id, command, db, "effects", payload.effect_id, payload.level)


@commands_router.post("/{server_id}/tools/teleport", response_model=ToolResult)
async def teleport_player(
    payload: TeleportRequest, server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
) -> ToolResult:
    try:
        command = build_teleport_command(payload.target_player, payload.x, payload.y, payload.z)
    except ValueError as exc:
        raise command_error(exc) from exc
    return await send_tool_command(server_id, command, db)


@commands_router.post("/{server_id}/tools/fill", response_model=ToolResult)
async def fill_area(
    payload: FillRequest, server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
) -> ToolResult:
    try:
        command = build_fill_command(
            (payload.x1, payload.y1, payload.z1),
            (payload.x2, payload.y2, payload.z2),
            payload.block_id,
            payload.mode,
        )
    except ValueError as exc:
        raise command_error(exc) from exc
    return await send_tool_command(server_id, command, db, "blocks", payload.block_id)


@router.post("/{server_id}/tools/locate", response_model=ToolResult)
async def locate_resource(
    payload: LocateRequest, server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
) -> ToolResult:
    try:
        command = build_locate_command(payload.query_type, payload.resource_id)
    except ValueError as exc:
        raise command_error(exc) from exc
    category = {"structure": "structures", "biome": "biomes", "poi": "pois"}[payload.query_type]
    return await send_tool_command(server_id, command, db, category, payload.resource_id)

from fastapi import APIRouter, Depends, HTTPException, Path
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_current_user, require_admin
from app.api.servers import get_server_with_node
from app.api.tools import command_error, send_tool_command
from app.core.crypto import decrypt_secret
from app.core.database import get_db
from app.models.user import User
from app.schemas.stage4 import MessageRequest, PlayerListResponse, ToolResult
from app.services.mcsm_client import McsmApiError, McsmClient
from app.services.minecraft_commands import (
    build_ban_command,
    build_kick_command,
    build_message_command,
    build_pardon_command,
)
from app.services.player_service import query_players

router = APIRouter(prefix="/servers", tags=["players"])
commands_router = APIRouter(prefix="/servers", tags=["players"])


@router.get("/{server_id}/players", response_model=PlayerListResponse)
async def list_players(server_id: int, _: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> PlayerListResponse:
    server, node = await get_server_with_node(server_id, db)
    client = McsmClient(node.base_url, decrypt_secret(node.api_key_encrypted))
    try:
        detail = await client.get_instance_detail(server.remote_daemon_id, server.remote_instance_id)
        if detail.status != "3":
            return PlayerListResponse(server_id=server_id, players=[], online_count=None, max_players=detail.max_players, refreshed=False, message="服务器未运行，在线名单不可用。")
        try:
            players, count, maximum = await query_players(client, server.remote_daemon_id, server.remote_instance_id)
            return PlayerListResponse(server_id=server_id, players=players, online_count=count, max_players=maximum, refreshed=True)
        except TimeoutError:
            return PlayerListResponse(server_id=server_id, players=[], online_count=detail.current_players, max_players=detail.max_players, refreshed=False, message="尚未获取本次 list 查询结果；可能仍在启动、日志格式不受支持或输出延迟，请稍后刷新。")
    except McsmApiError as exc:
        raise HTTPException(status_code=502, detail={"code": exc.code, "message": str(exc)}) from exc


@commands_router.post("/{server_id}/players/{player}/kick", response_model=ToolResult)
async def kick_player(
    server_id: int,
    player: str = Path(min_length=3, max_length=16),
    _: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> ToolResult:
    try:
        command = build_kick_command(player)
    except ValueError as exc:
        raise command_error(exc) from exc
    return await send_tool_command(server_id, command, db)


@commands_router.post("/{server_id}/players/{player}/ban", response_model=ToolResult)
async def ban_player(
    server_id: int,
    player: str = Path(min_length=3, max_length=16),
    _: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> ToolResult:
    try:
        command = build_ban_command(player)
    except ValueError as exc:
        raise command_error(exc) from exc
    return await send_tool_command(server_id, command, db)


@commands_router.post("/{server_id}/players/{player}/pardon", response_model=ToolResult)
async def pardon_player(
    server_id: int,
    player: str = Path(min_length=3, max_length=16),
    _: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> ToolResult:
    try:
        command = build_pardon_command(player)
    except ValueError as exc:
        raise command_error(exc) from exc
    return await send_tool_command(server_id, command, db)


@commands_router.post("/{server_id}/players/{player}/message", response_model=ToolResult)
async def message_player(
    payload: MessageRequest,
    server_id: int,
    player: str = Path(min_length=3, max_length=16),
    _: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
) -> ToolResult:
    try:
        command = build_message_command(player, payload.message)
    except ValueError as exc:
        raise command_error(exc) from exc
    return await send_tool_command(server_id, command, db)



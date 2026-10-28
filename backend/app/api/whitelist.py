from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_current_user, require_admin
from app.api.stage5_access import remote_context, remote_error
from app.core.database import get_db
from app.models.user import User
from app.schemas.stage4 import ToolResult
from app.schemas.stage5 import WhitelistMemberRequest, WhitelistSnapshot
from app.services.console_query_service import query_console
from app.services.mcsm_client import McsmApiError
from app.services.minecraft_commands import validate_player_name
from app.services.whitelist_service import (
    parse_whitelist_line,
    read_whitelist_file,
    whitelist_enabled,
)

router = APIRouter(prefix="/servers", tags=["whitelist"])


@router.get("/{server_id}/whitelist", response_model=WhitelistSnapshot)
async def get_whitelist(server_id: int, _: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    server, client, detail = await remote_context(server_id, db)
    result = WhitelistSnapshot(server_id=server_id)
    messages = []
    try:
        result.enabled = whitelist_enabled(await client.read_file(server.remote_daemon_id, server.remote_instance_id, "/server.properties"))
        result.status_source = "server.properties" if result.enabled is not None else None
    except McsmApiError:
        messages.append("无法读取白名单配置开关。")
    if result.enabled is None:
        messages.append("白名单开关未知；不能据此判断为关闭。")
    try:
        if detail.status == "3":
            players = await query_console(client, server.remote_daemon_id, server.remote_instance_id, "whitelist list", parse_whitelist_line)
            result.members_source = "console" if players is not None else None
        elif detail.status == "0":
            players = read_whitelist_file(await client.read_file(server.remote_daemon_id, server.remote_instance_id, "/whitelist.json"))
            result.members_source = "whitelist.json"
            messages.append("实例已停止，显示磁盘中的白名单成员。")
        else:
            players = None
        if players is not None:
            result.players = players
            result.members_refreshed = True
        else:
            messages.append("未获取本次白名单成员，可能仍在启动、输出被关闭或格式不受支持。")
    except (McsmApiError, ValueError, TypeError, KeyError):
        messages.append("无法读取白名单成员，请检查实例状态和文件/日志访问权限。")
    result.message = " ".join(messages) or None
    return result


async def send_whitelist(server_id: int, action: str, db: AsyncSession, player: str | None = None):
    server, client, _ = await remote_context(server_id, db, running=True)
    try:
        command = f"whitelist {action}" + (f" {validate_player_name(player)}" if player is not None else "")
        await client.send_command(server.remote_daemon_id, server.remote_instance_id, command)
        return ToolResult(success=True, command=command, message="白名单命令已发送，请刷新并核对服务器输出。")
    except ValueError as exc:
        raise HTTPException(422, detail={"code": "INVALID_PLAYER", "message": str(exc)}) from exc
    except McsmApiError as exc:
        raise remote_error(exc) from exc


@router.post("/{server_id}/whitelist/on", response_model=ToolResult)
async def enable(server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    return await send_whitelist(server_id, "on", db)


@router.post("/{server_id}/whitelist/off", response_model=ToolResult)
async def disable(server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    return await send_whitelist(server_id, "off", db)


@router.post("/{server_id}/whitelist/reload", response_model=ToolResult)
async def reload_whitelist(server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    return await send_whitelist(server_id, "reload", db)


@router.post("/{server_id}/whitelist/players", response_model=ToolResult)
async def add_member(server_id: int, payload: WhitelistMemberRequest, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    return await send_whitelist(server_id, "add", db, payload.player)


@router.delete("/{server_id}/whitelist/players/{player}", response_model=ToolResult)
async def remove_member(server_id: int, player: str, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    return await send_whitelist(server_id, "remove", db, player)

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_current_user, require_admin
from app.core.crypto import decrypt_secret
from app.core.database import get_db
from app.models.backup_job import BackupJob
from app.models.mcsm_node import McsmNode
from app.models.server_instance import ServerInstance
from app.models.user import User
from app.schemas.server import ServerDetail, ServerOperationResult, ServerPublic
from app.services.mcsm_client import McsmApiError, McsmClient, RemoteInstanceDetail

router = APIRouter(prefix="/servers", tags=["servers"])


@router.get("", response_model=list[ServerPublic])
async def list_servers(_: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> list[ServerInstance]:
    return list((await db.scalars(select(ServerInstance).order_by(ServerInstance.name))).all())


async def get_server_with_node(server_id: int, db: AsyncSession) -> tuple[ServerInstance, McsmNode]:
    server = await db.get(ServerInstance, server_id)
    if server is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="服务器不存在")
    node = await db.get(McsmNode, server.node_id)
    if node is None or not node.is_enabled:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="服务器所属节点不可用")
    return server, node


def local_detail(server: ServerInstance, node: McsmNode) -> ServerDetail:
    return ServerDetail(
        id=server.id,
        node_id=server.node_id,
        remote_daemon_id=server.remote_daemon_id,
        remote_instance_id=server.remote_instance_id,
        name=server.name,
        instance_type=server.instance_type,
        reported_version=server.reported_version,
        last_status=server.last_status,
        node_name=node.name,
    )


def merge_remote(server: ServerInstance, node: McsmNode, remote: RemoteInstanceDetail) -> ServerDetail:
    server.name = remote.name
    server.instance_type = remote.instance_type
    server.reported_version = remote.reported_version
    server.last_status = remote.status
    # local_detail already includes optional live fields, so merge before
    # construction instead of passing the same keyword twice.
    fields = local_detail(server, node).model_dump()
    fields.update(
        current_players=remote.current_players,
        max_players=remote.max_players,
        remote_status=remote.status,
        process_info=remote.process_info,
        disk_usage=remote.disk_usage,
    )
    return ServerDetail.model_validate(fields)


async def read_detail(server: ServerInstance, node: McsmNode, db: AsyncSession) -> ServerDetail:
    detail = local_detail(server, node)
    try:
        remote = await McsmClient(node.base_url, decrypt_secret(node.api_key_encrypted)).get_instance_detail(
            server.remote_daemon_id, server.remote_instance_id
        )
    except McsmApiError as exc:
        detail.remote_error_code = exc.code
        detail.remote_error_message = str(exc)
        return detail
    merged = merge_remote(server, node, remote)
    server.last_synced_at = datetime.now(UTC)
    await db.commit()
    return merged


@router.get("/{server_id}", response_model=ServerDetail)
async def get_server(server_id: int, _: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> ServerDetail:
    server, node = await get_server_with_node(server_id, db)
    return await read_detail(server, node, db)


@router.get("/{server_id}/status", response_model=ServerDetail)
async def get_server_status(server_id: int, _: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> ServerDetail:
    server, node = await get_server_with_node(server_id, db)
    return await read_detail(server, node, db)


async def perform_action(server_id: int, action: str, db: AsyncSession) -> ServerOperationResult:
    server, node = await get_server_with_node(server_id, db)
    if action in ("start", "restart") and await db.scalar(select(BackupJob.id).where(BackupJob.active_server_id == server_id)):
        raise HTTPException(409, detail={"code": "BACKUP_BUSY", "message": "备份正在执行或结果待确认，请先在备份页刷新并核对任务。"})
    client = McsmClient(node.base_url, decrypt_secret(node.api_key_encrypted))
    try:
        if action == "save":
            result = await client.send_command(server.remote_daemon_id, server.remote_instance_id, "save-all")
        else:
            result = await client.lifecycle_action(server.remote_daemon_id, server.remote_instance_id, action)
    except McsmApiError as exc:
        raise HTTPException(status_code=502, detail={"code": exc.code, "message": str(exc)}) from exc
    detail = await read_detail(server, node, db)
    return ServerOperationResult(success=result.success, action=action, message=result.message, server=detail)


@router.post("/{server_id}/start", response_model=ServerOperationResult)
async def start_server(server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)) -> ServerOperationResult:
    return await perform_action(server_id, "start", db)


@router.post("/{server_id}/stop", response_model=ServerOperationResult)
async def stop_server(server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)) -> ServerOperationResult:
    return await perform_action(server_id, "stop", db)


@router.post("/{server_id}/restart", response_model=ServerOperationResult)
async def restart_server(server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)) -> ServerOperationResult:
    return await perform_action(server_id, "restart", db)


@router.post("/{server_id}/save", response_model=ServerOperationResult)
async def save_server(server_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)) -> ServerOperationResult:
    return await perform_action(server_id, "save", db)


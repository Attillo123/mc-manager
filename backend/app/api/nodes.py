from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_current_user, require_admin
from app.core.crypto import decrypt_secret, encrypt_secret
from app.core.database import get_db
from app.models.backup_job import BackupJob
from app.models.mcsm_node import McsmNode
from app.models.server_instance import ServerInstance
from app.models.user import User
from app.schemas.node import NodeConnectionResult, NodeCreate, NodePublic, NodeUpdate
from app.schemas.server import ServerPublic
from app.services.mcsm_client import McsmApiError, McsmClient

router = APIRouter(prefix="/nodes", tags=["nodes"])


def to_public(node: McsmNode) -> NodePublic:
    return NodePublic(
        id=node.id,
        name=node.name,
        base_url=node.base_url,
        is_enabled=node.is_enabled,
        has_api_key=bool(node.api_key_encrypted),
        last_tested_at=node.last_tested_at,
        last_test_status=node.last_test_status,
    )


async def get_node(node_id: int, db: AsyncSession) -> McsmNode:
    node = await db.get(McsmNode, node_id)
    if node is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="节点不存在")
    return node


@router.get("", response_model=list[NodePublic])
async def list_nodes(_: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> list[NodePublic]:
    nodes = list((await db.scalars(select(McsmNode).order_by(McsmNode.id))).all())
    return [to_public(node) for node in nodes]


@router.post("", response_model=NodePublic, status_code=status.HTTP_201_CREATED)
async def create_node(payload: NodeCreate, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)) -> NodePublic:
    node = McsmNode(
        name=payload.name,
        base_url=str(payload.base_url).rstrip("/"),
        api_key_encrypted=encrypt_secret(payload.api_key.strip()),
        is_enabled=payload.is_enabled,
    )
    db.add(node)
    await db.commit()
    await db.refresh(node)
    return to_public(node)


@router.patch("/{node_id}", response_model=NodePublic)
async def update_node(node_id: int, payload: NodeUpdate, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)) -> NodePublic:
    node = await get_node(node_id, db)
    if payload.name is not None:
        node.name = payload.name
    if payload.base_url is not None:
        node.base_url = str(payload.base_url).rstrip("/")
    if payload.api_key is not None:
        node.api_key_encrypted = encrypt_secret(payload.api_key.strip())
    if payload.is_enabled is not None:
        node.is_enabled = payload.is_enabled
    await db.commit()
    await db.refresh(node)
    return to_public(node)


@router.delete("/{node_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_node(node_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)) -> None:
    if db.bind.dialect.name == 'postgresql':
        await db.execute(text('SELECT pg_advisory_xact_lock(736302,:node_id)'), {'node_id': node_id})
    node = await get_node(node_id, db)
    if await db.scalar(select(BackupJob.id).join(ServerInstance, ServerInstance.id == BackupJob.active_server_id).where(ServerInstance.node_id == node_id).limit(1)):
        raise HTTPException(409, detail={'code': 'BACKUP_BUSY', 'message': '节点存在执行中或结果待确认的备份，请先在备份页刷新并核对任务。'})
    await db.delete(node)
    await db.commit()


@router.post("/{node_id}/test", response_model=NodeConnectionResult)
async def test_node(node_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)) -> NodeConnectionResult:
    node = await get_node(node_id, db)
    node.last_tested_at = datetime.now(UTC)
    try:
        result = await McsmClient(node.base_url, decrypt_secret(node.api_key_encrypted)).test_connection()
    except McsmApiError as exc:
        node.last_test_status = "failed"
        await db.commit()
        raise HTTPException(status_code=502, detail={"code": exc.code, "message": str(exc)}) from exc
    node.last_test_status = "success"
    await db.commit()
    await db.refresh(node)
    return NodeConnectionResult(node=to_public(node), success=result.success, message=result.message, daemon_count=result.daemon_count)


@router.post("/{node_id}/sync", response_model=list[ServerPublic])
async def sync_node(node_id: int, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)) -> list[ServerInstance]:
    node = await get_node(node_id, db)
    try:
        remote_instances = await McsmClient(node.base_url, decrypt_secret(node.api_key_encrypted)).list_instances()
    except McsmApiError as exc:
        raise HTTPException(status_code=502, detail={"code": exc.code, "message": str(exc)}) from exc
    synced: list[ServerInstance] = []
    for remote in remote_instances:
        server = await db.scalar(
            select(ServerInstance).where(
                ServerInstance.node_id == node.id,
                ServerInstance.remote_daemon_id == remote.daemon_id,
                ServerInstance.remote_instance_id == remote.instance_id,
            )
        )
        if server is None:
            server = ServerInstance(
                node_id=node.id,
                remote_daemon_id=remote.daemon_id,
                remote_instance_id=remote.instance_id,
                name=remote.name,
            )
            db.add(server)
        server.name = remote.name
        server.last_status = remote.status
        server.reported_version = remote.reported_version
        server.last_synced_at = datetime.now(UTC)
        synced.append(server)
    await db.commit()
    for server in synced:
        await db.refresh(server)
    return synced

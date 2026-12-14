from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_current_user, require_admin
from app.api.servers import get_server_with_node
from app.api.stage5_access import remote_context
from app.core.crypto import decrypt_secret
from app.core.database import get_db
from app.models.backup_job import BackupJob
from app.models.user import User
from app.schemas.stage5 import BackupCapability, BackupPublic, BackupRequest
from app.services import backup_service
from app.services.mcsm_client import McsmApiError, McsmClient

router = APIRouter(prefix="/servers", tags=["backups"])


@router.get("/{server_id}/backup/capability", response_model=BackupCapability)
async def capability(server_id: int, _: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    server, client, detail = await remote_context(server_id, db)
    return await backup_service.backup_capability(client, server.remote_daemon_id, server.remote_instance_id, detail.status)


async def reconcile(job: BackupJob, client, server, db, *, commit=True):
    if db.bind.dialect.name == 'postgresql':
        await db.execute(text('SELECT pg_advisory_xact_lock(736303,:server_id)'), {'server_id': job.server_id})
    expired = datetime.now(UTC) > job.deadline_at.replace(tzinfo=UTC)
    if job.status in ("queued", "running") and expired:
        job.status = "unknown"
        job.message = "任务等待超过时限或后端曾中断，备份结果未知；请在 MCSManager 中检查归档。"
        job.finished_at = datetime.now(UTC)
    if job.status == "unknown" and job.active_server_id is not None:
        try:
            state = await client.file_status(server.remote_daemon_id, server.remote_instance_id)
            if state["instanceFileTask"] == 0:
                job.active_server_id = None
                job.message = "远端已无文件任务，备份结果仍未知；请检查归档完整性后决定是否重新备份。"
        except McsmApiError:
            pass
    if commit:
        await db.commit()
    else:
        await db.flush()


@router.get("/{server_id}/backups", response_model=list[BackupPublic])
async def list_backups(server_id: int, _: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    # History remains readable during remote outages. Poll a particular task for recovery.
    await get_server_with_node(server_id, db)
    return list((await db.scalars(select(BackupJob).where(BackupJob.server_id == server_id).order_by(BackupJob.created_at.desc()).limit(50))).all())


@router.get("/{server_id}/backup/{job_id}", response_model=BackupPublic)
async def get_backup(server_id: int, job_id: str, _: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    server, node = await get_server_with_node(server_id, db)
    job = await db.get(BackupJob, job_id)
    if job is None or job.server_id != server_id:
        raise HTTPException(404, detail="备份任务不存在")
    client = McsmClient(node.base_url, decrypt_secret(node.api_key_encrypted))
    await reconcile(job, client, server, db)
    return job


@router.post("/{server_id}/backup", response_model=BackupPublic, status_code=202)
async def create_backup(server_id: int, payload: BackupRequest, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    await get_server_with_node(server_id, db)
    if db.bind.dialect.name == 'postgresql':
        await db.execute(text('SELECT pg_advisory_xact_lock(736303,:server_id)'), {'server_id': server_id})
    existing = await db.get(BackupJob, payload.request_id)
    if existing:
        if existing.server_id != server_id or existing.directories != payload.directories:
            raise HTTPException(409, detail={"code": "BACKUP_REQUEST_CONFLICT", "message": "备份请求 ID 已被其他操作使用。"})
        return existing
    server, client, detail = await remote_context(server_id, db)
    active = await db.scalar(select(BackupJob).where(BackupJob.active_server_id == server_id))
    if active:
        await reconcile(active, client, server, db, commit=False)
        if active.active_server_id is not None:
            # Persist recovery just as before, releasing the instance lock only
            # when this request is about to return without creating a job.
            await db.commit()
            raise HTTPException(409, detail={"code": "BACKUP_BUSY", "message": "该实例已有备份任务或结果待确认，请刷新任务状态。"})
    supported = await backup_service.backup_capability(client, server.remote_daemon_id, server.remote_instance_id, detail.status)
    if not supported.available:
        if active:
            await db.commit()
        raise HTTPException(409, detail={"code": "BACKUP_UNAVAILABLE", "message": supported.message})
    if not set(payload.directories).issubset(supported.directories):
        if active:
            await db.commit()
        raise HTTPException(422, detail={"code": "INVALID_BACKUP_TARGET", "message": "备份目录不存在，请刷新可选目录。"})
    now = datetime.now(UTC)
    job = BackupJob(id=payload.request_id, server_id=server_id, active_server_id=server_id, status="queued", archive=f"/mc-manager-backup-{payload.request_id}.zip", directories=payload.directories, message="备份任务已创建，等待执行。", created_at=now, deadline_at=now + timedelta(seconds=backup_service.BACKUP_TIMEOUT + 60))
    db.add(job)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        existing = await db.get(BackupJob, payload.request_id)
        if existing and existing.server_id == server_id and existing.directories == payload.directories:
            return existing
        raise HTTPException(409, detail={"code": "BACKUP_BUSY", "message": "已存在备份任务，请刷新任务列表。"}) from exc
    backup_service.start_backup_task(job.id, client, server.remote_daemon_id, server.remote_instance_id, job.archive, job.directories)
    return job

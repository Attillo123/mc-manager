"""Stopped-instance ZIP backups via documented MCSManager file operations."""

import asyncio
from datetime import UTC, datetime

from sqlalchemy import update

from app.core.database import SessionFactory
from app.models.backup_job import BackupJob
from app.schemas.stage5 import BackupCapability, validate_backup_target
from app.services.mcsm_client import McsmApiError, McsmClient
from app.services.whitelist_service import property_value

BACKUP_TIMEOUT = 1800.0
_tasks: set[asyncio.Task] = set()


async def backup_capability(client: McsmClient, daemon: str, instance: str, status: str) -> BackupCapability:
    try:
        state = await client.file_status(daemon, instance)
        directories = []
        for name in await client.list_root_directories(daemon, instance):
            try:
                directories.append(validate_backup_target(name))
            except ValueError:
                continue
        suggested = None
        try:
            suggested = property_value(await client.read_file(daemon, instance, "/server.properties"), "level-name")
        except McsmApiError:
            pass
        if state["instanceFileTask"]:
            return BackupCapability(available=False, state="busy", message="实例正在执行文件任务，请等待完成后刷新。", directories=directories)
        if status != "0":
            return BackupCapability(available=False, state="stop_required", message="请先停止服务器，再备份世界文件，以保证文件一致性。", directories=directories, suggested_directory=suggested if suggested in directories else None)
        return BackupCapability(available=bool(directories), state="available" if directories else "unavailable", directories=directories, suggested_directory=suggested if suggested in directories else None, message="文件接口可访问；可尝试 ZIP 备份，压缩是否成功以远端回执为准。" if directories else "实例根目录中没有可备份的文件夹。")
    except McsmApiError as exc:
        unsupported = exc.status_code in (404, 405, 501)
        return BackupCapability(available=False, state="unsupported" if unsupported else "unavailable", message="该节点未提供兼容的文件备份接口。" if unsupported else f"备份能力暂不可用：{exc}")


async def finish_job(job_id: str, status: str, message: str, *, release: bool) -> None:
    async with SessionFactory() as db:
        values = {"status": status, "message": message, "finished_at": datetime.now(UTC)}
        if release:
            values["active_server_id"] = None
        await db.execute(update(BackupJob).where(BackupJob.id == job_id).values(**values))
        await db.commit()


async def run_backup(job_id: str, client: McsmClient, daemon: str, instance: str, archive: str, directories: list[str]) -> None:
    try:
        async with SessionFactory() as db:
            await db.execute(update(BackupJob).where(BackupJob.id == job_id).values(status="running", message="正在请求 MCSManager 压缩，等待远端完成回执。"))
            await db.commit()
        # Recheck immediately before sending, including jobs queued just before a restart.
        detail = await client.get_instance_detail(daemon, instance)
        if detail.status != "0":
            await finish_job(job_id, "failed", "备份开始前实例已不再停止，未发送压缩请求。", release=True)
            return
        state = await client.file_status(daemon, instance)
        if state["instanceFileTask"]:
            await finish_job(job_id, "failed", "备份开始前出现其他文件任务，未发送压缩请求。", release=True)
            return
        async with asyncio.timeout(BACKUP_TIMEOUT):
            await client.compress_backup(daemon, instance, archive, directories)
        await finish_job(job_id, "succeeded", "MCSManager 已确认 ZIP 压缩完成，文件保存在远端实例根目录。", release=True)
    except asyncio.CancelledError:
        await finish_job(job_id, "unknown", "后端中断，未取得备份最终回执；请检查 MCSManager 文件任务及归档。", release=False)
        raise
    except (TimeoutError, McsmApiError) as exc:
        # A connection failure may occur after remote execution began. Never resend.
        uncertain = isinstance(exc, TimeoutError) or getattr(exc, "code", "") in ("REMOTE_TIMEOUT", "REMOTE_UNREACHABLE", "REMOTE_BACKUP_UNCONFIRMED", "REMOTE_INVALID_RESPONSE") or (getattr(exc, "code", "") == "REMOTE_HTTP_ERROR" and (exc.status_code or 0) >= 500)
        await finish_job(job_id, "unknown" if uncertain else "failed", "未取得备份完成回执，请检查 MCSManager 文件任务及归档；不会自动重试。" if uncertain else f"备份失败：{exc}", release=not uncertain)
    except Exception:  # noqa: BLE001 - background boundary; never persist sensitive exception text
        # Do not persist arbitrary exceptions which may contain credentials or URLs.
        await finish_job(job_id, "unknown", "后端任务异常，备份结果未知；请在 MCSManager 中核对。", release=False)


def start_backup_task(*args) -> None:
    task = asyncio.create_task(run_backup(*args))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def close_backup_tasks() -> None:
    tasks = list(_tasks)
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)

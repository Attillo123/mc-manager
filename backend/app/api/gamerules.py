from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_current_user, require_admin
from app.api.stage5_access import remote_context, remote_error
from app.core.database import get_db
from app.models.user import User
from app.schemas.stage4 import ToolResult
from app.schemas.stage5 import RuleCatalog, RuleCurrent, RuleValueRequest
from app.services.console_query_service import query_console
from app.services.gamerule_service import (
    build_rule_command,
    load_gamerules,
    parse_rule_line,
    require_rule,
)
from app.services.mcsm_client import McsmApiError
from app.services.version_data_service import VersionDataError

router = APIRouter(prefix="/servers", tags=["gamerules"])


@router.get("/{server_id}/gamerules", response_model=RuleCatalog)
async def list_rules(server_id: int, _: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    server, _, detail = await remote_context(server_id, db)
    version = detail.reported_version or (server.reported_version if detail.status == "0" else None)
    return load_gamerules(version)


@router.get("/{server_id}/gamerules/{rule_name}", response_model=RuleCurrent)
async def get_rule(server_id: int, rule_name: str, _: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    server, client, detail = await remote_context(server_id, db, running=True)
    try:
        rule = require_rule(load_gamerules(detail.reported_version), rule_name)
        value = await query_console(client, server.remote_daemon_id, server.remote_instance_id, f"gamerule {rule.name}", lambda line: parse_rule_line(line, rule))
        return RuleCurrent(name=rule.name, value=value, refreshed=value is not None, message=None if value is not None else "未获取本次规则查询结果；输出可能已关闭、格式不受支持或仍在启动。")
    except VersionDataError as exc:
        raise HTTPException(422, detail={"code": exc.code, "message": str(exc)}) from exc
    except ValueError as exc:
        raise HTTPException(422, detail={"code": "INVALID_RULE", "message": str(exc)}) from exc
    except McsmApiError as exc:
        raise remote_error(exc) from exc


@router.put("/{server_id}/gamerules/{rule_name}", response_model=ToolResult)
async def set_rule(server_id: int, rule_name: str, payload: RuleValueRequest, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    server, client, detail = await remote_context(server_id, db, running=True)
    try:
        rule = require_rule(load_gamerules(detail.reported_version), rule_name)
        command = build_rule_command(rule, payload.value)
        await client.send_command(server.remote_daemon_id, server.remote_instance_id, command)
        return ToolResult(success=True, command=command, message="规则修改命令已发送，请重新查询确认当前值。")
    except VersionDataError as exc:
        raise HTTPException(422, detail={"code": exc.code, "message": str(exc)}) from exc
    except ValueError as exc:
        raise HTTPException(422, detail={"code": "INVALID_RULE_VALUE", "message": str(exc)}) from exc
    except McsmApiError as exc:
        raise remote_error(exc) from exc

"""Native instances have their own IDs; legacy MCSManager APIs stay unchanged."""

import re
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator

from app.api.dependencies import get_current_user, require_admin
from app.core.config import get_settings
from app.models.user import User

router = APIRouter(prefix="/runtime/instances", tags=["native instances"])
InstanceID = Annotated[str, Path(pattern=r"^[a-z0-9][a-z0-9-]{0,47}$")]


class Confirm(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirm: StrictBool

    @field_validator("confirm")
    @classmethod
    def confirmed(cls, value: bool) -> bool:
        if not value:
            raise ValueError("Explicit confirmation is required")
        return value


class Registration(Confirm):
    id: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,47}$")
    name: str = Field(min_length=1, max_length=100)
    jar: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}\.jar$")
    memory_mb: int = Field(ge=256, le=16384, strict=True)


class Command(Confirm):
    command: str = Field(min_length=1, max_length=512)

    @field_validator("command")
    @classmethod
    def single_game_command(cls, value: str) -> str:
        if value.strip() != value or any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError("One printable game command is required")
        if value.startswith("/") or value.split()[0].lower() == "stop":
            raise ValueError("Use the lifecycle API for stop; omit the leading slash")
        return value


class Restore(Confirm):
    backup_id: str = Field(pattern=r"^[a-f0-9]{32}$")


async def call_runtime(method: str, path: str, payload: BaseModel | None = None, params: dict | None = None):
    settings = get_settings()
    if not settings.runtime_url:
        raise HTTPException(503, detail={"code": "RUNTIME_DISABLED", "message": "Go runtime is not configured"})
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(120, connect=3), follow_redirects=False, trust_env=False) as client:
            response = await client.request(
                method, f"{settings.runtime_url.rstrip('/')}/v1/instances{path}",
                headers={"Authorization": f"Bearer {settings.runtime_token}"},
                json=payload.model_dump() if payload else None, params=params,
            )
            if response.status_code in (404, 409, 413, 422, 504):
                code = response.json().get("error", {}).get("code", "RUNTIME_REJECTED")
                if not isinstance(code, str) or not re.fullmatch(r"[A-Z_]{1,64}", code):
                    code = "RUNTIME_REJECTED"
                raise HTTPException(response.status_code, detail={"code": code, "message": "Native operation rejected; inspect status before retrying writes"})
            response.raise_for_status()
            data = response.json()
            if not isinstance(data, (dict, list)):
                raise TypeError("invalid runtime response")
            return data
    except (httpx.HTTPError, ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(502, detail={"code": "RUNTIME_UNAVAILABLE", "message": "Native request failed; outcome of a write may be unknown"}) from exc


@router.get("")
async def instances(_: User = Depends(get_current_user)):
    return await call_runtime("GET", "")


@router.post("")
async def register(payload: Registration, _: User = Depends(require_admin)):
    return await call_runtime("POST", "", payload)


@router.get("/{instance_id}")
async def status(instance_id: InstanceID, _: User = Depends(get_current_user)):
    return await call_runtime("GET", f"/{instance_id}")


@router.get("/{instance_id}/logs")
async def logs(instance_id: InstanceID, after: Annotated[int, Query(ge=0, le=2**64-1)] = 0,
               epoch: Annotated[str, Query(max_length=32, pattern=r"^[a-f0-9]*$")] = "", _: User = Depends(get_current_user)):
    return await call_runtime("GET", f"/{instance_id}/logs", params={"after": after, "epoch": epoch})


@router.get("/{instance_id}/players")
async def players(instance_id: InstanceID, _: User = Depends(get_current_user)):
    return await call_runtime("GET", f"/{instance_id}/players")


@router.get("/{instance_id}/backups")
async def backups(instance_id: InstanceID, _: User = Depends(get_current_user)):
    return await call_runtime("GET", f"/{instance_id}/backups")


@router.post("/{instance_id}/start")
async def start(instance_id: InstanceID, payload: Confirm, _: User = Depends(require_admin)):
    return await call_runtime("POST", f"/{instance_id}/start", payload)


@router.post("/{instance_id}/stop")
async def stop(instance_id: InstanceID, payload: Confirm, _: User = Depends(require_admin)):
    return await call_runtime("POST", f"/{instance_id}/stop", payload)


@router.post("/{instance_id}/backups")
async def backup(instance_id: InstanceID, payload: Confirm, _: User = Depends(require_admin)):
    return await call_runtime("POST", f"/{instance_id}/backups", payload)


@router.post("/{instance_id}/command")
async def command(instance_id: InstanceID, payload: Command, _: User = Depends(require_admin)):
    return await call_runtime("POST", f"/{instance_id}/command", payload)


@router.post("/{instance_id}/restore")
async def restore(instance_id: InstanceID, payload: Restore, _: User = Depends(require_admin)):
    return await call_runtime("POST", f"/{instance_id}/restore", payload)

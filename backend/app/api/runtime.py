from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.api.dependencies import get_current_user
from app.core.config import get_settings
from app.models.user import User

router = APIRouter(prefix="/runtime", tags=["runtime"])


class RuntimeHealth(BaseModel):
    service: Literal["mc-runtime"]
    api_version: Literal["v1"]
    status: Literal["ok"]
    capabilities: list[str]


@router.get("/health", response_model=RuntimeHealth)
async def runtime_health(_: User = Depends(get_current_user)) -> RuntimeHealth:
    settings = get_settings()
    if not settings.runtime_url:
        raise HTTPException(503, detail={"code": "RUNTIME_DISABLED", "message": "Go runtime is not configured"})
    try:
        async with httpx.AsyncClient(timeout=5, follow_redirects=False, trust_env=False) as client:
            response = await client.get(
                f"{settings.runtime_url.rstrip('/')}/v1/health",
                headers={"Authorization": f"Bearer {settings.runtime_token}"},
            )
            response.raise_for_status()
            return RuntimeHealth.model_validate(response.json())
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(502, detail={"code": "RUNTIME_UNAVAILABLE", "message": "Go runtime health probe failed"}) from exc

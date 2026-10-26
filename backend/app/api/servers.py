from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_current_user
from app.core.database import get_db
from app.models.server_instance import ServerInstance
from app.models.user import User
from app.schemas.server import ServerPublic

router = APIRouter(prefix="/servers", tags=["servers"])


@router.get("", response_model=list[ServerPublic])
async def list_servers(_: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> list[ServerInstance]:
    return list((await db.scalars(select(ServerInstance).order_by(ServerInstance.name))).all())


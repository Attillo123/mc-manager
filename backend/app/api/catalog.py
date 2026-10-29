from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse

from app.api.dependencies import get_current_user
from app.models.user import User
from app.services import version_data_service as versions

router = APIRouter(prefix="/catalog", tags=["catalog"])


@router.get("/{version}/icons/{icon:path}")
async def resource_icon(version: str, icon: str, _: User = Depends(get_current_user)) -> FileResponse:
    data = versions.load_version_data(version)
    # Serve only referenced files; never expose arbitrary package/client resources.
    allowed = {entry.icon for category in versions.CATEGORIES for entry in getattr(data, category) if entry.icon}
    if not data.available or icon not in allowed:
        raise HTTPException(404, detail="图标不存在")
    root = (versions.DATA_ROOT / version / "icons").resolve()
    path = (root / icon).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise HTTPException(404, detail="图标不存在")
    if path.read_bytes()[:8] != b"\x89PNG\r\n\x1a\n":
        raise HTTPException(404, detail="图标格式无效")
    return FileResponse(Path(path), media_type="image/png", headers={
        "X-Content-Type-Options": "nosniff",
        # Versioned PNGs can be reused by browsers and shared caches for a week.
        "Cache-Control": "public, max-age=604800",
    })

"""Exact-version registries shared by the UI and command validation.

No fallback between releases: missing data must never silently authorize an ID.
"""

import json
import re
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.services.minecraft_commands import validate_resource_id

DATA_ROOT = Path(__file__).resolve().parents[1] / "data" / "minecraft"
VERSION_RE = re.compile(r"(?:1\.(?:2[0-9]|[3-9][0-9])(?:\.\d+)?|(?:2[6-9]|[3-9][0-9])\.\d+(?:\.\d+)?)")
CATEGORIES = ("items", "blocks", "effects", "structures", "biomes", "pois")


class VersionDataError(ValueError):
    def __init__(self, message: str, code: str = "VERSION_DATA_UNAVAILABLE") -> None:
        super().__init__(message)
        self.code = code


class ResourceEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str
    name_zh: str = ""
    name_en: str = ""
    aliases: list[str] = Field(default_factory=list)
    category: str = "uncategorized"
    max_stack_size: int | None = Field(default=None, ge=1, le=99)
    max_level: int = Field(default=255, ge=1, le=255)
    icon: str | None = None
    since: str | None = None
    until: str | None = None

    @field_validator("icon")
    @classmethod
    def safe_icon(cls, value: str | None) -> str | None:
        if value is not None and not re.fullmatch(r"[a-z0-9_-]+(?:/[a-z0-9_-]+)*\.png", value):
            raise ValueError("图标必须是 icons 目录内的相对 PNG 路径")
        return value

    @field_validator("since", "until")
    @classmethod
    def release_bound(cls, value: str | None) -> str | None:
        if value is not None and not VERSION_RE.fullmatch(value):
            raise ValueError("资源版本边界必须是精确版本")
        return value


class ToolOptions(BaseModel):
    version: str | None
    available: bool
    message: str | None = None
    items: list[ResourceEntry] = Field(default_factory=list)
    blocks: list[ResourceEntry] = Field(default_factory=list)
    effects: list[ResourceEntry] = Field(default_factory=list)
    structures: list[ResourceEntry] = Field(default_factory=list)
    biomes: list[ResourceEntry] = Field(default_factory=list)
    pois: list[ResourceEntry] = Field(default_factory=list)


def load_version_data(version: str | None) -> ToolOptions:
    # Require the exact reported release, including patch version; no substring guessing.
    if not version or not VERSION_RE.fullmatch(version):
        return ToolOptions(version=version, available=False, message="服务器未报告可识别的 Java 版本，无法选择版本数据。")
    folder = DATA_ROOT / version
    try:
        metadata = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
        if metadata["version"] != version or metadata["command_profile"] != "java-1.20+" or not metadata["source"]:
            raise ValueError("Invalid manifest")
        content = {}
        for category in CATEGORIES:
            rows = json.loads((folder / f"{category}.json").read_text(encoding="utf-8"))
            entries = [ResourceEntry.model_validate(row) for row in rows]
            ids = [entry.id for entry in entries]
            if len(set(ids)) != len(ids) or any(validate_resource_id(item) != item for item in ids):
                raise ValueError("Invalid registry IDs")
            def release(value: str) -> tuple[int, ...]:
                return tuple(int(part) for part in value.split(".")) + (0,) * (3 - len(value.split(".")))
            content[category] = [entry for entry in entries if (not entry.since or release(entry.since) <= release(version)) and (not entry.until or release(version) <= release(entry.until))]
        return ToolOptions(version=version, available=True, **content)
    except (OSError, ValueError, KeyError, TypeError):
        return ToolOptions(version=version, available=False, message=f"缺少或无法读取 {version} 版本数据，请导入对应版本注册表后刷新。")


def require_resource(data: ToolOptions, category: str, resource_id: str) -> ResourceEntry:
    if not data.available:
        raise VersionDataError(data.message or "版本数据不可用")
    for entry in getattr(data, category):
        if entry.id == resource_id:
            return entry
    raise VersionDataError(f"{resource_id} 不在目标版本 {data.version} 的 {category} 数据中", "RESOURCE_NOT_SUPPORTED")

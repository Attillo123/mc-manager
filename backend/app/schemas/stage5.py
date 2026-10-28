import math
import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.services.minecraft_commands import validate_player_name

RULE_RE = re.compile(r"(?:[a-z0-9_.-]+:)?[A-Za-z][A-Za-z0-9_]*")


def validate_rule_name(value: str) -> str:
    if len(value) > 128 or not RULE_RE.fullmatch(value):
        raise ValueError("世界规则名称格式无效")
    return value


class RuleDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    name: str
    name_zh: str = ""
    description: str = ""
    type: Literal["bool", "int", "float"]
    default: bool | int | float
    minimum: int | float | None = None
    maximum: int | float | None = None

    @field_validator("name")
    @classmethod
    def name_valid(cls, value: str) -> str:
        return validate_rule_name(value)

    @model_validator(mode="after")
    def definition_valid(self):
        if self.type == "bool":
            if type(self.default) is not bool or self.minimum is not None or self.maximum is not None:
                raise ValueError("布尔规则须有布尔默认值且不能指定数值范围")
        else:
            if self.minimum is None or self.maximum is None or type(self.minimum) is bool or type(self.maximum) is bool:
                raise ValueError("数值规则须提供实际版本的最小值和最大值")
            if self.minimum > self.maximum:
                raise ValueError("规则范围无效")
            if self.type == "int" and any(type(v) is not int for v in (self.default, self.minimum, self.maximum)):
                raise ValueError("整数规则的默认值和范围须为整数")
            validate_rule_value(self, self.default)
        return self


def validate_rule_value(rule: RuleDefinition, value: bool | float) -> bool | int | float:
    if rule.type == "bool":
        if type(value) is not bool:
            raise ValueError("该规则只接受布尔值")
    else:
        if type(value) not in (int, float) or (rule.type == "int" and type(value) is not int):
            raise ValueError("该规则需要整数" if rule.type == "int" else "该规则需要数值")
        if (type(value) is float and not math.isfinite(value)) or not rule.minimum <= value <= rule.maximum:
            raise ValueError(f"规则值须在 {rule.minimum} 到 {rule.maximum} 之间")
    return value


class RuleValueRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    value: bool | int | float


class RuleCatalog(BaseModel):
    version: str | None
    available: bool
    rules: list[RuleDefinition] = Field(default_factory=list)
    message: str | None = None


class RuleCurrent(BaseModel):
    name: str
    value: bool | int | float | None = None
    refreshed: bool
    message: str | None = None


class WhitelistMemberRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    player: str

    @field_validator("player")
    @classmethod
    def valid_player(cls, value: str) -> str:
        return validate_player_name(value)


class WhitelistSnapshot(BaseModel):
    server_id: int
    enabled: bool | None = None
    status_source: str | None = None
    players: list[str] = Field(default_factory=list)
    members_refreshed: bool = False
    members_source: str | None = None
    message: str | None = None


def validate_backup_target(value: str) -> str:
    # Only top-level directory names; no shell metacharacters, switches or traversal.
    if not re.fullmatch(r"[^\x00-\x1f\x7f/\\:<>\"'|?*&;$`!]+", value) or value in (".", "..") or value.startswith(("-", " ")) or value.endswith((" ", ".")) or len(value) > 128:
        raise ValueError("备份目标须为实例根目录下的文件夹名称")
    return value


class BackupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    request_id: str = Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
    directories: list[str] = Field(min_length=1, max_length=16)

    @field_validator("directories")
    @classmethod
    def valid_directories(cls, values: list[str]) -> list[str]:
        for value in values:
            validate_backup_target(value)
        if len(set(values)) != len(values):
            raise ValueError("备份文件夹不能重复")
        return sorted(values)


class BackupCapability(BaseModel):
    available: bool
    state: Literal["available", "unsupported", "unavailable", "busy", "stop_required"]
    message: str
    directories: list[str] = Field(default_factory=list)
    suggested_directory: str | None = None


class BackupPublic(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    server_id: int
    status: str
    archive: str
    directories: list[str]
    message: str
    created_at: datetime
    finished_at: datetime | None

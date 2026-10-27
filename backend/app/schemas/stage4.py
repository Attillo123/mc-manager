from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

from app.services.minecraft_commands import (
    build_message_command,
    validate_coordinate,
    validate_player_name,
    validate_resource_id,
)


class PlayerSummary(BaseModel):
    name: str


class PlayerListResponse(BaseModel):
    server_id: int
    players: list[PlayerSummary]
    online_count: int | None
    max_players: int | None
    refreshed: bool
    message: str | None = None


class ToolRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class MessageRequest(ToolRequest):
    message: str = Field(min_length=1, max_length=256)

    @field_validator("message")
    @classmethod
    def validate_message(cls, value: str) -> str:
        build_message_command("Validator", value)
        return value.strip()


class ToolResult(BaseModel):
    success: bool
    command: str
    message: str
    output: str | None = None


class GiveRequest(ToolRequest):
    target_player: str
    item_id: str = Field(min_length=1, max_length=128)
    count: int = Field(ge=1, le=64)

    @field_validator("target_player")
    @classmethod
    def validate_target(cls, value: str) -> str:
        return validate_player_name(value)

    @field_validator("item_id")
    @classmethod
    def validate_item(cls, value: str) -> str:
        return validate_resource_id(value, "物品 ID")


class EffectRequest(ToolRequest):
    target_player: str
    effect_id: str = Field(min_length=1, max_length=128)
    level: int = Field(ge=1, le=255)
    duration: StrictInt | Literal["inf"]

    @field_validator("target_player")
    @classmethod
    def validate_target(cls, value: str) -> str:
        return validate_player_name(value)

    @field_validator("effect_id")
    @classmethod
    def validate_effect(cls, value: str) -> str:
        return validate_resource_id(value, "效果 ID")

    @field_validator("duration")
    @classmethod
    def validate_duration(cls, value: int | str) -> int | str:
        if value != "inf" and not 1 <= value <= 1_000_000:
            raise ValueError("持续时间必须在 1-1000000 秒之间或使用 inf")
        return value


class TeleportRequest(ToolRequest):
    target_player: str
    x: float
    y: float
    z: float

    @field_validator("target_player")
    @classmethod
    def validate_target(cls, value: str) -> str:
        return validate_player_name(value)

    @field_validator("x", "y", "z")
    @classmethod
    def validate_coordinate_value(cls, value: float) -> float:
        return validate_coordinate(value)


class FillRequest(ToolRequest):
    x1: int
    y1: int
    z1: int
    x2: int
    y2: int
    z2: int
    block_id: str = Field(min_length=1, max_length=128)
    mode: Literal["replace", "destroy", "keep", "hollow", "outline"] = "replace"

    @field_validator("block_id")
    @classmethod
    def validate_block(cls, value: str) -> str:
        return validate_resource_id(value, "方块 ID")


class LocateRequest(ToolRequest):
    query_type: Literal["structure", "biome", "poi"]
    resource_id: str = Field(min_length=1, max_length=128)

    @field_validator("resource_id")
    @classmethod
    def validate_resource(cls, value: str) -> str:
        return validate_resource_id(value, "查询 ID")

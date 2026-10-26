from datetime import datetime

from pydantic import AnyHttpUrl, BaseModel, ConfigDict, Field, field_validator


class NodeCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    base_url: AnyHttpUrl
    api_key: str = Field(min_length=1, max_length=512)
    is_enabled: bool = True

    @field_validator("api_key")
    @classmethod
    def validate_api_key(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("API Key 不能为空")
        return value


class NodeUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    base_url: AnyHttpUrl | None = None
    api_key: str | None = Field(default=None, min_length=1, max_length=512)
    is_enabled: bool | None = None

    @field_validator("api_key")
    @classmethod
    def validate_api_key(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if not value:
            raise ValueError("API Key 不能为空")
        return value


class NodePublic(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    base_url: str
    is_enabled: bool
    has_api_key: bool
    last_tested_at: datetime | None
    last_test_status: str | None


class NodeConnectionResult(BaseModel):
    node: NodePublic
    success: bool
    message: str
    daemon_count: int

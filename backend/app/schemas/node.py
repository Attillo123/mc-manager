from datetime import datetime

from pydantic import AnyHttpUrl, BaseModel, ConfigDict, Field, field_validator


def validate_panel_url(value: AnyHttpUrl | None) -> AnyHttpUrl | None:
    if value and (value.username or value.password or value.query or value.fragment):
        raise ValueError("Panel 地址不能包含账号密码、查询参数或片段；API Key 请填写在独立字段中")
    return value


class NodeCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    base_url: AnyHttpUrl
    api_key: str = Field(min_length=1, max_length=512)
    is_enabled: bool = True
    _safe_url = field_validator("base_url")(validate_panel_url)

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
    _safe_url = field_validator("base_url")(validate_panel_url)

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

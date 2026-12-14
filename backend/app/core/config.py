import json
from functools import lru_cache
from typing import Annotated, Literal
from urllib.parse import urlsplit

from cryptography.fernet import Fernet
from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "MC Manager API"
    app_env: Literal["development", "test", "production"] = "development"
    app_secret_key: str = "change-me-development-secret-key-32"
    app_encryption_key: str | None = None
    database_url: str = "sqlite+aiosqlite:///./data/mc_manager.db"
    backend_cors_origins: Annotated[list[str], NoDecode] = ["http://127.0.0.1:5173", "http://localhost:5173"]
    session_cookie_secure: bool | None = None
    sql_echo: bool = False
    access_token_expire_minutes: int = Field(default=480, ge=1, le=1440)
    initial_admin_username: str | None = None
    initial_admin_password: str | None = None
    runtime_url: str | None = None
    runtime_token: str | None = Field(default=None, repr=False)
    auth_users_owner: Literal['python', 'typescript'] = 'python'
    nodes_owner: Literal['python', 'typescript'] = 'python'
    lifecycle_owner: Literal['python', 'typescript'] = 'python'
    catalog_owner: Literal['python', 'typescript'] = 'python'
    commands_owner: Literal['python','typescript'] = 'python'
    shared_game_owner: Literal['python','typescript'] = 'python'
    backups_owner: Literal['python','typescript'] = 'python'
    nodes_service_origin: str = 'http://backend-ts:3000'

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore", hide_input_in_errors=True)

    @field_validator("backend_cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, value: str | list[str]) -> list[str]:
        if isinstance(value, str):
            if value.strip().startswith("["):
                return json.loads(value)
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value

    @model_validator(mode="after")
    def production_config(self) -> "Settings":
        if self.runtime_url:
            address = urlsplit(self.runtime_url)
            if address.scheme not in ("http", "https") or not address.hostname or address.username is not None or address.password is not None or address.query or address.fragment or address.path not in ("", "/"):
                raise ValueError("RUNTIME_URL must be an HTTP(S) origin without credentials, path or query")
            token = self.runtime_token or ""
            if len(token) < 32 or token.strip() != token or "\r" in token or "\n" in token:
                raise ValueError("RUNTIME_TOKEN must contain at least 32 characters without surrounding whitespace")
        if self.shared_game_owner == 'typescript' and self.nodes_owner != 'typescript':
            raise ValueError('TypeScript shared game requires TypeScript nodes ownership')
        if self.commands_owner == 'typescript' and self.nodes_owner != 'typescript':
            raise ValueError('TypeScript commands require TypeScript nodes ownership')
        if self.lifecycle_owner == 'typescript' and self.nodes_owner != 'typescript':
            raise ValueError('TypeScript lifecycle requires TypeScript nodes ownership')
        if self.backups_owner == 'typescript' and self.nodes_owner != 'typescript':
            raise ValueError('TypeScript backups require TypeScript nodes ownership')
        if self.nodes_owner == 'typescript':
            origin = urlsplit(self.nodes_service_origin)
            if origin.scheme not in {'http', 'https'} or not origin.netloc or origin.username or origin.password or origin.path not in {'', '/'} or origin.query or origin.fragment:
                raise ValueError('NODES_SERVICE_ORIGIN must be a trusted server-configured origin')
        if self.app_encryption_key:
            Fernet(self.app_encryption_key.encode("ascii"))
        if self.app_env == "production":
            if len(self.app_secret_key) < 32 or self.app_secret_key.startswith(("change-me", "replace-with")):
                raise ValueError("生产环境 APP_SECRET_KEY 必须是至少 32 字符的随机密钥")
            if not self.app_encryption_key:
                raise ValueError("生产环境必须配置 APP_ENCRYPTION_KEY 并在升级时保留")
            if self.session_cookie_secure is False:
                raise ValueError("生产环境必须启用 Secure Cookie，并通过 HTTPS 访问")
            if self.sql_echo or "*" in self.backend_cors_origins:
                raise ValueError("生产环境不能启用 SQL_ECHO 或通配 CORS 来源")
        return self

    @property
    def secure_cookie(self) -> bool:
        return self.session_cookie_secure if self.session_cookie_secure is not None else self.app_env == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()

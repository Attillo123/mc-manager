from functools import lru_cache

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "MC Manager API"
    app_env: str = "development"
    app_secret_key: str = "change-me-development-secret-key-32"
    app_encryption_key: str | None = None
    database_url: str = "sqlite+aiosqlite:///./data/mc_manager.db"
    backend_cors_origins: list[str] = ["http://127.0.0.1:5173", "http://localhost:5173"]
    sql_echo: bool = False
    access_token_expire_minutes: int = 480
    initial_admin_username: str | None = None
    initial_admin_password: str | None = None

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    @field_validator("backend_cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, value: str | list[str]) -> list[str]:
        if isinstance(value, str):
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()

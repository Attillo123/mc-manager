"""Verify PostgreSQL DDL even when no local PostgreSQL service is available."""

from io import StringIO
from pathlib import Path

from alembic.config import Config

from alembic import command


def migration_config(monkeypatch):
    root = Path(__file__).resolve().parents[1]
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://test:test@localhost/test")
    output = StringIO()
    config = Config(str(root / "alembic.ini"), output_buffer=output)
    config.set_main_option("script_location", str(root / "alembic"))
    config.set_main_option("path_separator", "os")
    return config, output


def test_postgres_upgrade_creates_user_role_once_before_users(monkeypatch):
    config, output = migration_config(monkeypatch)
    command.upgrade(config, "head", sql=True)
    sql = output.getvalue()
    definition = "CREATE TYPE user_role AS ENUM ('admin', 'viewer');"
    assert sql.count(definition) == 1
    assert sql.index(definition) < sql.index("CREATE TABLE users")
    assert "role user_role NOT NULL" in sql
    assert "CREATE TABLE backup_jobs" in sql


def test_postgres_initial_downgrade_drops_enum_after_users(monkeypatch):
    config, output = migration_config(monkeypatch)
    command.downgrade(config, "0001_initial:base", sql=True)
    sql = output.getvalue()
    assert sql.count("DROP TYPE user_role;") == 1
    assert sql.index("DROP TABLE users;") < sql.index("DROP TYPE user_role;")

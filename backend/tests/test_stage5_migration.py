from pathlib import Path

import sqlalchemy as sa
from alembic.config import Config

from alembic import command


def test_backup_migration_upgrade_and_downgrade_preserve_existing_tables(tmp_path, monkeypatch):
    root = Path(__file__).resolve().parents[1]
    database = tmp_path / "migration.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{database.as_posix()}")
    config = Config(str(root / "alembic.ini"))
    config.set_main_option("script_location", str(root / "alembic"))
    config.set_main_option("path_separator", "os")
    command.upgrade(config, "0002_remote_daemon")
    engine = sa.create_engine(f"sqlite:///{database.as_posix()}")
    with engine.begin() as connection:
        connection.execute(sa.text("INSERT INTO users (username, password_hash, role, is_active) VALUES ('existing', 'hash', 'viewer', 1)"))
    command.upgrade(config, "head")
    inspection = sa.inspect(engine)
    assert "backup_jobs" in inspection.get_table_names()
    assert any(row["column_names"] == ["active_server_id"] for row in inspection.get_unique_constraints("backup_jobs"))
    with engine.connect() as connection:
        assert connection.scalar(sa.text("SELECT username FROM users")) == "existing"
    command.downgrade(config, "0002_remote_daemon")
    assert "backup_jobs" not in sa.inspect(engine).get_table_names()
    with engine.connect() as connection:
        assert connection.scalar(sa.text("SELECT username FROM users")) == "existing"
    engine.dispose()

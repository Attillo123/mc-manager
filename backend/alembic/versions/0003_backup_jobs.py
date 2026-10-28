"""Persistent backup operation state and per-instance active job constraint."""

import sqlalchemy as sa

from alembic import op

revision = "0003_backup_jobs"
down_revision = "0002_remote_daemon"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "backup_jobs",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("server_id", sa.Integer(), sa.ForeignKey("server_instances.id", ondelete="CASCADE"), nullable=False),
        sa.Column("active_server_id", sa.Integer(), unique=True),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("archive", sa.String(128), nullable=False),
        sa.Column("directories", sa.JSON(), nullable=False),
        sa.Column("message", sa.String(512), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("deadline_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_backup_jobs_server_id", "backup_jobs", ["server_id"])


def downgrade() -> None:
    op.drop_index("ix_backup_jobs_server_id", table_name="backup_jobs")
    op.drop_table("backup_jobs")

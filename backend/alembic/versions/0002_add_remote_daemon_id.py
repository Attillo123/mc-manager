"""track the remote daemon for each server instance

Revision ID: 0002_remote_daemon
Revises: 0001_initial
"""
import sqlalchemy as sa

from alembic import op

revision = "0002_remote_daemon"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("server_instances") as batch_op:
        batch_op.add_column(sa.Column("remote_daemon_id", sa.String(length=128), nullable=False, server_default=""))
        batch_op.drop_constraint("uq_server_node_remote_id", type_="unique")
        batch_op.create_unique_constraint("uq_server_daemon_instance", ["node_id", "remote_daemon_id", "remote_instance_id"])


def downgrade() -> None:
    with op.batch_alter_table("server_instances") as batch_op:
        batch_op.drop_constraint("uq_server_daemon_instance", type_="unique")
        batch_op.create_unique_constraint("uq_server_node_remote_id", ["node_id", "remote_instance_id"])
        batch_op.drop_column("remote_daemon_id")

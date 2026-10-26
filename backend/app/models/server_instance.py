from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class ServerInstance(Base):
    __tablename__ = "server_instances"
    __table_args__ = (UniqueConstraint("node_id", "remote_daemon_id", "remote_instance_id", name="uq_server_daemon_instance"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    node_id: Mapped[int] = mapped_column(ForeignKey("mcsm_nodes.id", ondelete="CASCADE"), nullable=False)
    remote_daemon_id: Mapped[str] = mapped_column(String(128), nullable=False)
    remote_instance_id: Mapped[str] = mapped_column(String(128), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    instance_type: Mapped[str | None] = mapped_column(String(64))
    reported_version: Mapped[str | None] = mapped_column(String(64))
    last_status: Mapped[str | None] = mapped_column(String(32))
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    node = relationship("McsmNode", back_populates="servers")

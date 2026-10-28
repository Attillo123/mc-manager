from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class BackupJob(Base):
    __tablename__ = "backup_jobs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    server_id: Mapped[int] = mapped_column(ForeignKey("server_instances.id", ondelete="CASCADE"), index=True)
    # NULL for finished jobs, unique server ID for active/uncertain operations.
    # This guards concurrent workers, not just double clicks in one process.
    active_server_id: Mapped[int | None] = mapped_column(Integer, unique=True)
    status: Mapped[str] = mapped_column(String(24))
    archive: Mapped[str] = mapped_column(String(128))
    directories: Mapped[list[str]] = mapped_column(JSON)
    message: Mapped[str] = mapped_column(String(512))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    deadline_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

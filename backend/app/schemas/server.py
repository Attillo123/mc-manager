from pydantic import BaseModel, ConfigDict


class ServerPublic(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    node_id: int
    remote_daemon_id: str
    remote_instance_id: str
    name: str
    instance_type: str | None
    reported_version: str | None
    last_status: str | None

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


class ServerDetail(ServerPublic):
    node_name: str
    instance_type: str | None
    current_players: int | None = None
    max_players: int | None = None
    remote_status: str | None = None
    process_info: dict[str, object] | None = None
    disk_usage: int | None = None
    remote_error_code: str | None = None
    remote_error_message: str | None = None


class ServerOperationResult(BaseModel):
    success: bool
    action: str
    message: str
    server: ServerDetail

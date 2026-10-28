from fastapi import HTTPException

from app.api.servers import get_server_with_node
from app.core.crypto import decrypt_secret
from app.services.mcsm_client import McsmApiError, McsmClient


def remote_error(exc: McsmApiError) -> HTTPException:
    return HTTPException(502, detail={"code": exc.code, "message": str(exc)})


async def remote_context(server_id, db, *, running=False):
    server, node = await get_server_with_node(server_id, db)
    client = McsmClient(node.base_url, decrypt_secret(node.api_key_encrypted))
    try:
        detail = await client.get_instance_detail(server.remote_daemon_id, server.remote_instance_id)
    except McsmApiError as exc:
        raise remote_error(exc) from exc
    if running and detail.status != "3":
        raise HTTPException(409, detail={"code": "SERVER_NOT_RUNNING", "message": "服务器未运行，请启动并等待 Minecraft 就绪。"})
    return server, client, detail

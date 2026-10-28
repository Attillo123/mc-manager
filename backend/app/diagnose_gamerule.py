"""Diagnose a single read-only gamerule query using saved node credentials.

Run from backend/: python -m app.diagnose_gamerule
Only relevant escaped lines are printed; API keys and unrelated logs are omitted.
"""

import argparse
import asyncio
import json
from time import monotonic

from sqlalchemy import select

from app.core.crypto import decrypt_secret
from app.core.database import SessionFactory, close_database
from app.models.mcsm_node import McsmNode
from app.models.server_instance import ServerInstance
from app.schemas.stage5 import RuleDefinition, validate_rule_name
from app.services.gamerule_service import load_gamerules, parse_rule_line, require_rule
from app.services.mcsm_client import McsmApiError, McsmClient
from app.services.player_service import console_message, new_log_lines, query_lock


def inspect_output(baseline: str, output: str, rule: RuleDefinition, secret: str) -> dict:
    fresh = new_log_lines(baseline, output)
    token = rule.name.split(":", 1)[-1]
    candidates = []
    for line in output.splitlines()[-500:]:
        if token not in line:
            continue
        clean = console_message(line)
        value = parse_rule_line(clean, rule)
        candidates.append({
            "raw": line.replace(secret, "[REDACTED]")[:2000] if secret else line[:2000],
            "cleaned": clean.replace(secret, "[REDACTED]")[:2000] if secret else clean[:2000],
            "parsed_value": value,
            "occurs_in_new_lines": line in fresh,
        })
    value = next((value for line in reversed(fresh)
                  if (value := parse_rule_line(console_message(line), rule)) is not None), None)
    return {
        "baseline_chars": len(baseline), "output_chars": len(output),
        "baseline_ends_with_newline": baseline.endswith(("\n", "\r")),
        "output_ends_with_newline": output.endswith(("\n", "\r")),
        "output_changed": output != baseline, "output_starts_with_baseline": output.startswith(baseline),
        "new_line_count": len(fresh), "candidates": candidates[-8:],
        "value": value, "refreshed": value is not None,
    }


async def diagnose(client: McsmClient, daemon: str, instance: str, rule: RuleDefinition) -> dict:
    async with query_lock(client, daemon, instance):
        baseline = await client.get_output_log(daemon, instance)
        command = f"gamerule {rule.name}"
        await client.send_command(daemon, instance, command)
        deadline = monotonic() + 6.0
        polls = 0
        result = {}
        while monotonic() < deadline:
            output = await client.get_output_log(daemon, instance)
            polls += 1
            result = inspect_output(baseline, output, rule, client.api_key)
            if result["refreshed"]:
                break
            await asyncio.sleep(0.3)
        return {"diagnostic_revision": 2, "command": command, "polls": polls, **result}


async def run(server_id: int | None, rule_name: str) -> dict:
    try:
        async with SessionFactory() as db:
            query = select(ServerInstance, McsmNode).join(McsmNode, ServerInstance.node_id == McsmNode.id)
            rows = (await db.execute(query.order_by(ServerInstance.id))).all()
        selected = [row for row in rows if row[0].id == server_id] if server_id is not None else rows
        if len(selected) != 1:
            return {
                "message": "请用 --server-id 指定实例；可选实例如下。" if rows else "当前数据库没有实例，请在启动后端的同一目录和环境执行。",
                "servers": [{"id": server.id, "name": server.name} for server, _ in rows],
            }
        server, node = selected[0]
        if not node.is_enabled:
            return {"error": "节点已停用"}
        client = McsmClient(node.base_url, decrypt_secret(node.api_key_encrypted))
        detail = await client.get_instance_detail(server.remote_daemon_id, server.remote_instance_id)
        if detail.status != "3":
            return {"error": "实例未运行，请等待服务器启动完成"}
        rule = require_rule(load_gamerules(detail.reported_version), rule_name)
        result = await diagnose(client, server.remote_daemon_id, server.remote_instance_id, rule)
        return {"server_id": server.id, "version": detail.reported_version, **result}
    except McsmApiError as error:
        # Never print an httpx traceback or request URL containing apikey.
        return {"error": str(error), "code": error.code, "status_code": error.status_code}
    except ValueError:
        return {"error": "无法读取版本规则或解密节点凭据，请使用启动后端的相同环境和配置"}
    finally:
        await close_database()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server-id", type=int, help="面板实例数字 ID；仅有一个实例时可省略")
    parser.add_argument("--rule", default="minecraft:freeze_damage", help="只发送 gamerule <名称> 查询，不修改规则")
    args = parser.parse_args()
    try:
        validate_rule_name(args.rule)
    except ValueError:
        parser.error("规则名称无效")
    result = asyncio.run(run(args.server_id, args.rule))
    # ASCII escaping preserves invisible controls and is portable across PowerShell encodings.
    print(json.dumps(result, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()

"""Fixed read commands, serialized with stage 4 queries, using only fresh log lines."""

import asyncio
from collections.abc import Callable

from app.services.mcsm_client import McsmClient
from app.services.player_service import console_message, new_log_lines, query_lock

QUERY_TIMEOUT = 6.0
POLL_INTERVAL = 0.3


async def query_console[T](client: McsmClient, daemon: str, instance: str, command: str, parser: Callable[[str], T | None]) -> T | None:
    async with query_lock(client, daemon, instance):
        # Errors before delivery propagate; no command is ever resent on timeout.
        baseline = await client.get_output_log(daemon, instance)
        await client.send_command(daemon, instance, command)
        try:
            async with asyncio.timeout(QUERY_TIMEOUT):
                while True:
                    output = await client.get_output_log(daemon, instance)
                    for raw in reversed(new_log_lines(baseline, output)):
                        value = parser(console_message(raw))
                        if value is not None:
                            return value
                    await asyncio.sleep(POLL_INTERVAL)
        except TimeoutError:
            return None

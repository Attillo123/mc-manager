import asyncio
import re
from weakref import WeakValueDictionary

from app.schemas.stage4 import PlayerSummary
from app.services.mcsm_client import McsmApiError, McsmClient
from app.services.minecraft_commands import PLAYER_NAME_RE

ANSI_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
# Accept original Java/Paper INFO prefixes, but never arbitrary chat prefixes.
PREFIX_RE = re.compile(r"^(?:\[\d{2}:\d{2}:\d{2}\] \[Server thread/INFO\]: |\[\d{2}:\d{2}:\d{2} INFO\]: )?")
PLAYER_LIST_RE = re.compile(r"There are (\d+) of a max of (\d+) players online:\s*(.*)", re.IGNORECASE)
QUERY_TIMEOUT = 6.0
POLL_INTERVAL = 0.3
_locks: WeakValueDictionary[tuple, asyncio.Lock] = WeakValueDictionary()


def console_message(raw: str) -> str:
    # Recent Java versions label console command feedback as system chat.
    # Strip only this exact wrapper, never arbitrary player/chat prefixes.
    return PREFIX_RE.sub("", ANSI_RE.sub("", raw), count=1).removeprefix("System chat: ")


def query_lock(client: McsmClient, daemon: str, instance: str) -> asyncio.Lock:
    key = (client.base_url, daemon, instance)
    lock = _locks.get(key)
    if lock is None:
        lock = asyncio.Lock()
        _locks[key] = lock
    return lock


def _log_overlap(baseline: str, output: str) -> int:
    """Longest baseline suffix matching the output prefix, in linear time."""
    # Log byte limits may cut the first line in half, so whole-line matching
    # cannot find the overlap even when almost all of a 64 KB window is shared.
    prefix = [0] * len(output)
    for index in range(1, len(output)):
        size = prefix[index - 1]
        while size and output[index] != output[size]:
            size = prefix[size - 1]
        if output[index] == output[size]:
            size += 1
        prefix[index] = size
    size = 0
    for char in baseline:
        while size and (size == len(output) or char != output[size]):
            size = prefix[size - 1]
        if char == output[size]:
            size += 1
    return size


def new_log_lines(baseline: str, output: str) -> list[str]:
    if not output or output == baseline:
        return []
    if output.startswith(baseline):
        overlap = len(baseline)
    else:
        # A byte window can start inside a UTF-8 character; decoding then adds
        # replacement characters at the head. Match the intact text after them.
        intact_output = output.lstrip("\ufffd")
        if not intact_output:
            return []
        overlap = _log_overlap(baseline, intact_output)
        # A few shared characters (especially just a newline) do not establish
        # continuity. Require at least one whole, nonempty existing line at
        # the end of the baseline; without it, fail closed as before.
        anchor = 0
        for line in reversed(baseline.splitlines(keepends=True)):
            anchor += len(line)
            if line.rstrip("\r\n"):
                break
        else:
            return []
        if overlap < anchor:
            return []
        overlap += len(output) - len(intact_output)
    suffix = output[overlap:]
    lines = suffix.splitlines()
    if baseline and not baseline.endswith(("\n", "\r")):
        # Do not reinterpret the continuation of a pre-query partial line.
        return lines[1:]
    return lines


def parse_player_lines(lines: list[str]) -> tuple[list[PlayerSummary], int, int] | None:
    for raw in reversed(lines):
        line = console_message(raw)
        match = PLAYER_LIST_RE.fullmatch(line)
        if not match:
            continue
        count, maximum = int(match[1]), int(match[2])
        names = [name.strip() for name in match[3].split(",") if name.strip()]
        if count != len(names) or len(set(names)) != len(names) or any(not PLAYER_NAME_RE.fullmatch(name) for name in names):
            continue
        if count > maximum:
            continue
        return [PlayerSummary(name=name) for name in names], count, maximum
    return None


async def query_players(client: McsmClient, daemon: str, instance: str):
    async with asyncio.timeout(QUERY_TIMEOUT), query_lock(client, daemon, instance):
        baseline = await client.get_output_log(daemon, instance)
        await client.send_command(daemon, instance, "list")
        while True:
            output = await client.get_output_log(daemon, instance)
            snapshot = parse_player_lines(new_log_lines(baseline, output))
            if snapshot is not None:
                return snapshot
            await asyncio.sleep(POLL_INTERVAL)


async def query_locate(client: McsmClient, daemon: str, instance: str, command: str) -> str | None:
    # Log access may fail independently of command delivery; send only once.
    async with query_lock(client, daemon, instance):
        baseline = await client.get_output_log(daemon, instance)
        await client.send_command(daemon, instance, command)
        try:
            async with asyncio.timeout(QUERY_TIMEOUT):
                while True:
                    output = await client.get_output_log(daemon, instance)
                    for raw in new_log_lines(baseline, output):
                        line = console_message(raw)
                        if re.fullmatch(r"(?:The nearest .+ is at .+|Could not find .+)", line) and command.split()[-1] in line.split(" is at ")[0]:
                            return line[:1000]
                    await asyncio.sleep(POLL_INTERVAL)
        except (TimeoutError, McsmApiError):
            return None

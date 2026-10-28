import json
import re

from app.services.minecraft_commands import PLAYER_NAME_RE, validate_player_name


def property_value(text: str, key: str) -> str | None:
    value = None
    for line in text.splitlines():
        line = line.strip()
        if line.startswith(("#", "!")):
            continue
        match = re.fullmatch(re.escape(key) + r"\s*[=:]\s*(.*)", line)
        if match:
            value = match[1].strip()
    return value


def whitelist_enabled(text: str) -> bool | None:
    value = property_value(text, "white-list")
    return {"true": True, "false": False}.get(value)


def parse_whitelist_line(line: str) -> list[str] | None:
    if line == "There are no whitelisted players":
        return []
    match = re.fullmatch(r"There are (\d+) whitelisted player(?:\(s\)|s)?:\s*(.*)", line)
    if not match:
        return None
    players = [part.strip() for part in match[2].split(",") if part.strip()]
    if int(match[1]) != len(players) or len(set(players)) != len(players) or any(not PLAYER_NAME_RE.fullmatch(name) for name in players):
        return None
    return players


def read_whitelist_file(text: str) -> list[str]:
    rows = json.loads(text)
    if not isinstance(rows, list):
        raise TypeError("白名单文件格式无效")
    names = [validate_player_name(row["name"]) for row in rows]
    if len(set(names)) != len(names):
        raise ValueError("白名单文件包含重复名称")
    return names

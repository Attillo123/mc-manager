import math
import re
from decimal import Decimal

PLAYER_NAME_RE = re.compile(r"^[A-Za-z0-9_]{3,16}$")
RESOURCE_ID_RE = re.compile(r"^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$")
MAX_COORDINATE = 30_000_000


def validate_player_name(value: str) -> str:
    if not PLAYER_NAME_RE.fullmatch(value):
        raise ValueError("玩家名称必须是 3-16 位字母、数字或下划线")
    return value


def validate_resource_id(value: str, label: str = "资源 ID") -> str:
    if not RESOURCE_ID_RE.fullmatch(value):
        raise ValueError(f"{label}格式不正确")
    return value if ":" in value else f"minecraft:{value}"


def validate_coordinate(value: float, label: str = "坐标") -> float:
    if isinstance(value, bool) or not math.isfinite(value) or abs(value) > MAX_COORDINATE:
        raise ValueError(f"{label}必须在 -30000000 到 30000000 之间")
    return value


def validate_integer_coordinate(value: int, label: str = "坐标") -> int:
    if type(value) is not int or abs(value) > MAX_COORDINATE:
        raise ValueError(f"{label}必须在 -30000000 到 30000000 之间")
    return value


def build_kick_command(player: str) -> str:
    return f"kick {validate_player_name(player)}"


def build_ban_command(player: str) -> str:
    return f"ban {validate_player_name(player)}"


def build_pardon_command(player: str) -> str:
    return f"pardon {validate_player_name(player)}"


def build_message_command(player: str, message: str) -> str:
    player = validate_player_name(player)
    if not message.strip() or len(message) > 256 or any(ord(char) < 32 or ord(char) == 127 for char in message):
        raise ValueError("消息长度必须为 1-256 个字符，且不能包含控制字符")
    message = message.strip()
    return f"tell {player} {message}"


def build_give_command(player: str, item_id: str, count: int) -> str:
    player = validate_player_name(player)
    item_id = validate_resource_id(item_id, "物品 ID")
    if type(count) is not int or count < 1 or count > 64:
        raise ValueError("物品数量必须在 1-64 之间")
    return f"give {player} {item_id} {count}"


def build_effect_command(player: str, effect_id: str, level: int, duration: int | str) -> str:
    player = validate_player_name(player)
    effect_id = validate_resource_id(effect_id, "效果 ID")
    if type(level) is not int or level < 1 or level > 255:
        raise ValueError("效果等级必须在 1-255 之间")
    if duration == "inf":
        duration_text = "infinite"
    elif type(duration) is int and 1 <= duration <= 1_000_000:
        duration_text = str(duration)
    else:
        raise ValueError("持续时间必须是 1-1000000 秒或 inf")
    return f"effect give {player} {effect_id} {duration_text} {level - 1}"


def build_teleport_command(player: str, x: float, y: float, z: float) -> str:
    return f"tp {validate_player_name(player)} {format_coordinate(x)} {format_coordinate(y)} {format_coordinate(z)}"


def build_fill_command(first: tuple[int, int, int], second: tuple[int, int, int], block_id: str, mode: str) -> str:
    if mode not in {"replace", "destroy", "keep", "hollow", "outline"}:
        raise ValueError("填充模式不受支持")
    for index, value in enumerate((*first, *second), start=1):
        validate_integer_coordinate(value, f"第 {index} 个坐标")
    volume = (abs(second[0] - first[0]) + 1) * (abs(second[1] - first[1]) + 1) * (abs(second[2] - first[2]) + 1)
    if volume > 32_768:
        raise ValueError("填充区域不能超过 32768 个方块")
    return f"fill {first[0]} {first[1]} {first[2]} {second[0]} {second[1]} {second[2]} {validate_resource_id(block_id, '方块 ID')} {mode}"


def build_locate_command(query_type: str, resource_id: str) -> str:
    if query_type not in {"structure", "biome", "poi"}:
        raise ValueError("查询类型不受支持")
    return f"locate {query_type} {validate_resource_id(resource_id, '查询 ID')}"


def format_coordinate(value: float) -> str:
    value = validate_coordinate(value)
    # Preserve precision and avoid scientific notation in Minecraft coordinates.
    number = Decimal(str(value))
    if number == number.to_integral_value():
        return str(int(number))
    return format(number, "f")

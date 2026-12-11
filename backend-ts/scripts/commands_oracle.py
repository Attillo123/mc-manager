"""Fixed synthetic command vectors only; never reads app DB or credentials."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))
from app.schemas.stage4 import (
    EffectRequest,
    FillRequest,
    GiveRequest,
    MessageRequest,
    TeleportRequest,
)
from app.services import minecraft_commands as commands
from pydantic import ValidationError

for row in json.load(sys.stdin):
    action, body = row["action"], row["body"]
    try:
        model = {"give": GiveRequest, "effect": EffectRequest, "teleport": TeleportRequest, "fill": FillRequest, "message": MessageRequest}[action].model_validate(body)
        values = model.model_dump()
        if action == "give":
            command = commands.build_give_command(values["target_player"], values["item_id"], values["count"])
        elif action == "effect":
            command = commands.build_effect_command(values["target_player"], values["effect_id"], values["level"], values["duration"])
        elif action == "teleport":
            command = commands.build_teleport_command(values["target_player"], values["x"], values["y"], values["z"])
        elif action == "fill":
            command = commands.build_fill_command(tuple(values[key] for key in ("x1", "y1", "z1")), tuple(values[key] for key in ("x2", "y2", "z2")), values["block_id"], values["mode"])
        else:
            command = commands.build_message_command("Steve", values["message"])
        result = {"command": command}
    except ValidationError as error:
        result = {"detail": [{**{key: issue[key] for key in ("type", "msg")}, "loc": ["body", *issue["loc"]]} for issue in error.errors()]}
    except ValueError as error:
        result = {"detail": {"code": "INVALID_COMMAND_ARGUMENT", "message": str(error)}}
    print(json.dumps(result, ensure_ascii=True))

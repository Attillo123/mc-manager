import json
import re
from decimal import Decimal

from app.schemas.stage5 import (
    RuleCatalog,
    RuleDefinition,
    validate_rule_name,
    validate_rule_value,
)
from app.services import version_data_service as versions
from app.services.version_data_service import VersionDataError


def load_gamerules(version: str | None) -> RuleCatalog:
    if not version or not versions.VERSION_RE.fullmatch(version):
        return RuleCatalog(version=version, available=False, message="服务器未报告可识别的精确版本，世界规则不可用。")
    try:
        # Kept separate from item registries: installing rules must not require a full atlas.
        data = json.loads((versions.DATA_ROOT / version / "gamerules.json").read_text(encoding="utf-8"))
        if data["version"] != version or not isinstance(data["source"], str) or not data["source"].strip():
            raise ValueError("Invalid rule source")
        rules = [RuleDefinition.model_validate(row) for row in data["rules"]]
        if not rules or len(rules) > 512 or len({r.name for r in rules}) != len(rules):
            raise ValueError("Invalid rule catalog")
        return RuleCatalog(version=version, available=True, rules=rules)
    except (OSError, ValueError, TypeError, KeyError):
        return RuleCatalog(version=version, available=False, message=f"缺少或无法读取 {version} 的 gamerules.json，请导入该精确版本的规则定义。")


def require_rule(catalog: RuleCatalog, name: str) -> RuleDefinition:
    validate_rule_name(name)
    if not catalog.available:
        raise VersionDataError(catalog.message or "规则数据不可用")
    for rule in catalog.rules:
        if rule.name == name:
            return rule
    raise VersionDataError("目标版本不支持该世界规则", "RULE_NOT_SUPPORTED")


def build_rule_command(rule: RuleDefinition, value: bool | float) -> str:
    validate_rule_name(rule.name)
    validate_rule_value(rule, value)
    text = str(value).lower() if type(value) is bool else format(Decimal(str(value)), "f")
    return f"gamerule {rule.name} {text}"


def parse_rule_line(line: str, rule: RuleDefinition) -> bool | int | float | None:
    # Java releases differ in the label, namespace and colon before the value.
    names = [rule.name]
    if rule.name.startswith("minecraft:"):
        names.append(rule.name.removeprefix("minecraft:"))
    match = re.fullmatch(r"(?:Game rule |Gamerule )?(?:" + "|".join(re.escape(n) for n in names) + r") is currently set to:? (true|false|-?\d+(?:\.\d+)?)", line)
    if not match:
        return None
    raw = match[1]
    try:
        value = (raw == "true") if rule.type == "bool" and raw in ("true", "false") else int(raw) if rule.type == "int" else float(raw)
        return validate_rule_value(rule, value)
    except ValueError:
        return None

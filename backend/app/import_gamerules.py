"""Install a sourced gamerule catalog for one exact Minecraft Java release."""

import argparse
import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path

from app.schemas.stage5 import RuleDefinition
from app.services.version_data_service import DATA_ROOT, VERSION_RE


def import_rules(path: Path, version: str, source: str, destination_root: Path = DATA_ROOT) -> Path:
    if not VERSION_RE.fullmatch(version) or not source.strip():
        raise ValueError("须提供精确版本号和非空来源说明")
    raw = path.read_bytes()
    data = json.loads(raw)
    if not isinstance(data, dict) or data.get("version") != version:
        raise ValueError("输入文件 version 必须与导入版本完全一致")
    rules = [RuleDefinition.model_validate(row) for row in data["rules"]]
    if not rules or len(rules) > 512 or len({r.name for r in rules}) != len(rules):
        raise ValueError("规则列表须非空、不超过 512 条且名称唯一")
    folder = destination_root / version
    folder.mkdir(parents=True, exist_ok=True)
    destination = folder / "gamerules.json"
    content = {"version": version, "source": source.strip(), "source_sha256": hashlib.sha256(raw).hexdigest(), "generated_at": datetime.now(UTC).isoformat(), "rules": [rule.model_dump() for rule in rules]}
    # Exclusive creation: never replace an existing ruleset or item catalog.
    with destination.open("x", encoding="utf-8") as output:
        output.write(json.dumps(content, ensure_ascii=False, indent=2) + "\n")
    return destination


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--input", type=Path, required=True, help="从该实际版本整理的规则类型、范围和默认值 JSON")
    parser.add_argument("--source", required=True, help="实际核心版本、导出方法或经过核对的版本资料来源")
    args = parser.parse_args()
    try:
        destination = import_rules(args.input, args.version, args.source)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.error(f"导入失败：{exc}")
    print(f"已导入到 {destination}。导入器只校验格式，不证明数据符合实际版本，请核对来源。")


if __name__ == "__main__":
    main()

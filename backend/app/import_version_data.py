"""Import registries exported from the exact Minecraft release; never fetch data."""

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

from app.services.minecraft_commands import validate_resource_id
from app.services.version_data_service import DATA_ROOT, VERSION_RE, ResourceEntry

REGISTRIES = {
    "items": "minecraft:item",
    "blocks": "minecraft:block",
    "effects": "minecraft:mob_effect",
    "structures": "minecraft:worldgen/structure",
    "biomes": "minecraft:worldgen/biome",
    "pois": "minecraft:point_of_interest_type",
}


def convert_registries(raw: dict, version: str, translations: dict[str, dict]) -> dict[str, list[dict]]:
    result = {}
    for category, registry in REGISTRIES.items():
        entries = raw.get(registry, {}).get("entries", {})
        if not isinstance(entries, dict):
            raise TypeError(f"{registry}.entries 必须是 ID 为键的对象")
        rows = []
        for identifier in sorted(entries):
            if validate_resource_id(identifier) != identifier:
                raise ValueError(f"无效的带命名空间 ID：{identifier}")
            namespace, path = identifier.split(":", 1)
            prefix = {"items": "item", "blocks": "block", "effects": "effect", "biomes": "biome"}.get(category, category)
            key = f"{prefix}.{namespace}.{path.replace('/', '.')}"
            # Block items generally use their block translation key.
            fallback = f"block.{namespace}.{path.replace('/', '.')}"
            names = {lang: values.get(key, values.get(fallback, "")) for lang, values in translations.items()}
            rows.append(ResourceEntry(id=identifier, name_zh=names.get("zh_cn", ""), name_en=names.get("en_us", ""), since=version).model_dump())
        result[category] = rows
    if any(not result[category] for category in ("items", "blocks", "effects")):
        raise ValueError("注册表必须至少包含非空的 minecraft:item、minecraft:block 和 minecraft:mob_effect；不使用其他版本补齐。")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True, help="资源实际对应的精确 Java 版本")
    parser.add_argument("--registries", type=Path, required=True, help="该版本导出的 registries.json")
    parser.add_argument("--source", required=True, help="来源说明，例如导出方式及服务端构建号")
    parser.add_argument("--assets", type=Path, help="解包后的客户端 assets 目录（可选）")
    args = parser.parse_args()
    if not VERSION_RE.fullmatch(args.version) or not args.source.strip():
        parser.error("需要受支持的精确版本号和非空来源说明")
    destination = DATA_ROOT / args.version
    if destination.exists() and (not destination.is_dir() or any(path.name != "gamerules.json" for path in destination.iterdir())):
        parser.error(f"目录已有注册表或其他文件：{destination}；请先人工备份并移走后重新导入")
    raw_bytes = args.registries.read_bytes()
    translations = {}
    if args.assets:
        for lang in ("zh_cn", "en_us"):
            path = args.assets / "minecraft" / "lang" / f"{lang}.json"
            if path.is_file():
                translations[lang] = json.loads(path.read_text(encoding="utf-8"))
    converted = convert_registries(json.loads(raw_bytes), args.version, translations)
    manifest = {
        "version": args.version,
        "command_profile": "java-1.20+",
        "source": args.source.strip(),
        "registries_sha256": hashlib.sha256(raw_bytes).hexdigest(),
        "generated_at": datetime.now(timezone.utc).isoformat(),  # noqa: UP017 - standalone importer supports Python 3.10
        "counts": {category: len(rows) for category, rows in converted.items()},
    }
    destination.mkdir(parents=True, exist_ok=True)
    for category, rows in converted.items():
        with (destination / f"{category}.json").open("x", encoding="utf-8") as output:
            output.write(json.dumps(rows, ensure_ascii=False, indent=2) + "\n")
    with (destination / "manifest.json").open("x", encoding="utf-8") as output:
        output.write(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    print(f"已导入 {args.version} 到 {destination}。请确认来源版本；导入不会验证实际服务端命令兼容性。")


if __name__ == "__main__":
    main()

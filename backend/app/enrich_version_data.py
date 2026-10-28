"""Enrich an imported registry from the same release's client JAR, into a NEW directory."""

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZipFile

from app.services.version_data_service import (
    CATEGORIES,
    DATA_ROOT,
    ResourceEntry,
    load_version_data,
)


def asset_path(identifier: str, kind: str, extension: str) -> str:
    namespace, name = identifier.split(":", 1) if ":" in identifier else ("minecraft", identifier)
    if any(part in {"", ".", ".."} for part in name.split("/")) or "\\" in identifier:
        raise ValueError("客户端资源路径无效")
    return f"assets/{namespace}/{kind}/{name}.{extension}"


def read_json(jar: ZipFile, path: str) -> dict:
    try:
        value = json.loads(jar.read(path))
    except KeyError:
        return {}
    if not isinstance(value, dict):
        raise TypeError(f"资源不是 JSON 对象：{path}")
    return value


def flat_item_texture(jar: ZipFile, identifier: str) -> str | None:
    definition = read_json(jar, asset_path(identifier, "items", "json"))
    if definition:
        model = definition.get("model", {})
        if model.get("type") != "minecraft:model" or model.get("tints"):
            return None  # Composite, conditional and special renderers need a real renderer.
        model_id = model.get("model")
    else:
        namespace, name = identifier.split(":", 1)
        model_id = f"{namespace}:item/{name}"
    textures = {}
    visited = set()
    while model_id and model_id not in visited and len(visited) < 16:
        visited.add(model_id)
        if model_id in {"minecraft:item/generated", "item/generated", "minecraft:item/handheld", "item/handheld", "minecraft:item/handheld_rod", "item/handheld_rod"}:
            layers = [key for key in textures if key.startswith("layer")]
            texture = textures.get("layer0")
            return texture if layers == ["layer0"] and isinstance(texture, str) and not texture.startswith("#") else None
        model = read_json(jar, asset_path(model_id, "models", "json"))
        if not model or "elements" in model or "overrides" in model:
            return None
        textures = {**model.get("textures", {}), **textures}
        model_id = model.get("parent")
    return None


def enrich(version: str, client_jar: Path, output: Path, source: str, zh_cn: Path | None = None, metadata: Path | None = None) -> dict:
    data = load_version_data(version)
    if not data.available:
        raise ValueError(data.message)
    original = DATA_ROOT / version
    # Preserve the entire imported registry, including entries currently hidden
    # by since/until. Enrichment must not remove IDs or invalidate manifest counts.
    catalogs = {category: [ResourceEntry.model_validate(row) for row in json.loads((original / f"{category}.json").read_text(encoding="utf-8"))] for category in CATEGORIES}
    output = output.resolve()
    if output.exists() or output.is_relative_to(original.resolve()):
        raise ValueError("输出目录必须不存在，且不能位于原版本目录内；原数据不会被覆盖")
    if not source.strip():
        raise ValueError("请提供客户端及语言文件的版本来源说明")
    updates = {}
    if metadata:
        updates = json.loads(metadata.read_text(encoding="utf-8"))
        if updates.get("version") != version or not updates.get("source"):
            raise ValueError("补充元数据必须注明相同精确版本和来源")
        for category in CATEGORIES:
            allowed_ids = {entry.id for entry in catalogs[category]}
            for identifier, fields in updates.get(category, {}).items():
                if identifier not in allowed_ids or set(fields) - {"category", "max_stack_size", "aliases"}:
                    raise ValueError("补充元数据包含未注册 ID 或不支持的字段")
    icons = {}
    converted = {}
    with ZipFile(client_jar) as jar:
        if read_json(jar, "version.json").get("id") != version:
            raise ValueError("客户端 JAR 的 version.json 与指定版本不一致")
        if not any(name.startswith("assets/minecraft/textures/") and name.endswith(".png") for name in jar.namelist()):
            raise ValueError("该 JAR 不含客户端 PNG 纹理，可能传入了 server.jar；--client-jar 必须使用启动器 versions 目录中对应版本的客户端 JAR。中文语言文件只能补充名称，不能提供图标。")
        languages = {lang: read_json(jar, f"assets/minecraft/lang/{lang}.json") for lang in ("zh_cn", "en_us")}
        if zh_cn:
            languages["zh_cn"] = json.loads(zh_cn.read_text(encoding="utf-8"))
        for category in CATEGORIES:
            rows = []
            for entry in catalogs[category]:
                row = entry.model_dump()
                namespace, name = entry.id.split(":", 1)
                prefix = {"items": "item", "blocks": "block", "effects": "effect", "biomes": "biome"}.get(category, category)
                key = f"{prefix}.{namespace}.{name.replace('/', '.')}"
                for language, field in (("zh_cn", "name_zh"), ("en_us", "name_en")):
                    values = languages[language]
                    row[field] = values.get(key, values.get(f"block.{namespace}.{name}", row[field]) if category == "items" else row[field])
                texture = flat_item_texture(jar, entry.id) if category == "items" else f"{namespace}:mob_effect/{name}" if category == "effects" else None
                if texture:
                    path = asset_path(texture, "textures", "png")
                    try:
                        png = jar.read(path)
                    except KeyError:
                        png = b""
                    if png.startswith(b"\x89PNG\r\n\x1a\n") and len(png) <= 4 * 1024 * 1024:
                        icon = f"{category}/{namespace}/{name}.png"
                        row["icon"] = icon
                        icons[icon] = png
                row.update(updates.get(category, {}).get(entry.id, {}))
                rows.append(ResourceEntry.model_validate(row).model_dump())
            converted[category] = rows
    manifest = json.loads((original / "manifest.json").read_text(encoding="utf-8"))
    manifest["enrichment"] = {
        "source": source.strip(), "client_sha256": hashlib.sha256(client_jar.read_bytes()).hexdigest(),
        "generated_at": datetime.now(timezone.utc).isoformat(), "flat_icons": len(icons),  # noqa: UP017 - keep standalone import tooling compatible with Python 3.10
        "zh_cn_sha256": hashlib.sha256(zh_cn.read_bytes()).hexdigest() if zh_cn else None,
        "metadata_source": updates.get("source"),
    }
    # All parsing/validation completes before creating the new directory.
    output.mkdir(parents=True)
    for category, rows in converted.items():
        (output / f"{category}.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for path in original.glob("*.json"):
        if path.name not in {"manifest.json", *(f"{category}.json" for category in CATEGORIES)}:
            (output / path.name).write_bytes(path.read_bytes())  # Preserve independently imported gamerules.
    for category in CATEGORIES:
        for entry in catalogs[category]:
            if entry.icon and entry.icon not in icons:
                path = (original / "icons" / entry.icon).resolve()
                if path.is_relative_to((original / "icons").resolve()) and path.is_file():
                    icons[entry.icon] = path.read_bytes()
    for icon, png in icons.items():
        path = output / "icons" / icon
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(png)
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--client-jar", type=Path, required=True, help="同版本客户端 JAR（启动器 versions 目录中），不能使用服务端 server.jar")
    parser.add_argument("--output", type=Path, required=True, help="新的输出目录，禁止覆盖现有数据")
    parser.add_argument("--source", required=True)
    parser.add_argument("--zh-cn", type=Path, help="该版本下载的 zh_cn.json；通常不在客户端 JAR 内")
    parser.add_argument("--metadata", type=Path, help="带 version/source 的分类、堆叠数、别名补充文件")
    args = parser.parse_args()
    try:
        manifest = enrich(args.version, args.client_jar, args.output, args.source, args.zh_cn, args.metadata)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.exit(1, f"补充失败：{exc}\n")
    print(f"已生成到 {args.output}，包含 {manifest['enrichment']['flat_icons']} 个平面图标。原目录未修改；三维/动态物品保留占位图。")


if __name__ == "__main__":
    main()

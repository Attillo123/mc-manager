"""Merge exact-version client-rendered inventory PNGs into a NEW version directory."""

import argparse
import hashlib
import json
import re
import struct
from datetime import UTC, datetime
from pathlib import Path

from app.services import version_data_service as versions


def read_icon(root: Path, relative: str, digest: str | None = None) -> bytes:
    # Share the same allowlist as the authenticated icon-serving endpoint.
    versions.ResourceEntry(id="minecraft:validation", icon=relative)
    path = (root / relative).resolve()
    if not path.is_relative_to(root.resolve()) or not path.is_file():
        raise ValueError(f"图标缺失或路径越界：{relative}")
    if path.stat().st_size > 4 * 1024 * 1024:
        raise ValueError(f"图标文件过大：{relative}")
    content = path.read_bytes()
    if not content.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError(f"不是 PNG 文件：{relative}")
    if digest is not None:
        if not re.fullmatch(r"[a-f0-9]{64}", digest) or hashlib.sha256(content).hexdigest() != digest:
            raise ValueError(f"图标哈希不一致：{relative}")
        if len(content) < 33 or content[12:16] != b"IHDR" or struct.unpack(">II", content[16:24]) != (64, 64):
            raise ValueError(f"渲染图标必须是 64×64 PNG：{relative}")
    return content


def import_rendered(version: str, export: Path, output: Path, replace_existing: bool = False) -> dict:
    catalog = versions.load_version_data(version)
    if not catalog.available:
        raise ValueError(catalog.message)
    original = (versions.DATA_ROOT / version).resolve()
    output = output.resolve()
    export = export.resolve()
    if output.exists() or output.is_relative_to(original) or output.is_relative_to(export):
        raise ValueError("输出目录必须不存在，且不能位于原版本目录或导出目录内部")
    manifest_bytes = (export / "export-manifest.json").read_bytes()
    manifest = json.loads(manifest_bytes)
    if (manifest.get("schema") != 1 or manifest.get("version") != version
            or manifest.get("status") != "complete" or not manifest.get("source")
            or manifest.get("size") != 64):
        raise ValueError("需要相同精确版本且 status=complete 的渲染导出清单；取消/失败的导出不能导入")
    rows = {category: json.loads((original / f"{category}.json").read_text(encoding="utf-8")) for category in versions.CATEGORIES}
    items = {row["id"]: row for row in rows["items"]}
    icons = {}
    # Carry over existing flat item and effect icons, as well as independently imported rule JSON.
    for category in versions.CATEGORIES:
        for row in rows[category]:
            entry = versions.ResourceEntry.model_validate(row)
            if entry.icon:
                icons[entry.icon] = read_icon(original / "icons", entry.icon)
    existing_count = len(icons)
    exported = manifest.get("items")
    if not isinstance(exported, list) or not exported or len(exported) > len(items):
        raise ValueError("渲染清单 items 必须为非空列表，且数量不能超过目标版本物品数")
    seen = set()
    installed = 0
    for row in exported:
        identifier = row["id"]
        if identifier not in items or identifier in seen:
            raise ValueError(f"未注册或重复的物品 ID：{identifier}")
        seen.add(identifier)
        namespace, name = identifier.split(":", 1)
        expected = f"items/{namespace}/{name}.png"
        if row["icon"] != expected:
            raise ValueError(f"图标路径与物品 ID 不匹配：{identifier}")
        content = read_icon(export / "icons", expected, row["sha256"])
        target = items[identifier]
        # Stack size is exported from the real default ItemStack; do not infer it from a texture.
        target["max_stack_size"] = row["max_stack_size"]
        if replace_existing or not target.get("icon"):
            target["icon"] = expected
            icons[expected] = content
            installed += 1
        versions.ResourceEntry.model_validate(target)
    metadata = json.loads((original / "manifest.json").read_text(encoding="utf-8"))
    metadata["rendered_icons"] = {
        "source": manifest["source"], "export_sha256": hashlib.sha256(manifest_bytes).hexdigest(),
        "generated_at": datetime.now(UTC).isoformat(), "installed": installed,
        "existing_icons": existing_count, "background": manifest.get("background"),
        "animation": manifest.get("animation"), "replace_existing": replace_existing,
    }
    # All validation completes before making any output files. Existing inputs remain untouched.
    output.mkdir(parents=True)
    for category, content in rows.items():
        (output / f"{category}.json").write_text(json.dumps(content, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for path in original.glob("*.json"):
        if path.name not in {"manifest.json", *(f"{category}.json" for category in versions.CATEGORIES)}:
            (output / path.name).write_bytes(path.read_bytes())
    (output / "manifest.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for relative, content in icons.items():
        path = output / "icons" / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    return metadata["rendered_icons"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--export", type=Path, required=True, help="游戏生成的目录，包含 export-manifest.json")
    parser.add_argument("--output", type=Path, required=True, help="新的版本资源输出目录，不覆盖原数据")
    parser.add_argument("--replace-existing", action="store_true", help="用渲染图替换已有平面图，默认只补缺失图标")
    args = parser.parse_args()
    try:
        result = import_rendered(args.version, args.export, args.output, args.replace_existing)
    except (OSError, ValueError, TypeError, KeyError) as exc:
        parser.exit(1, f"导入失败：{exc}\n")
    print(f"已写入 {args.output}，安装渲染图标 {result['installed']} 个。原目录和导出文件未修改。请核对样例后再启用新目录。")


if __name__ == "__main__":
    main()

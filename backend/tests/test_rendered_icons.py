import hashlib
import json
import struct
import zlib

import pytest

from app.import_rendered_icons import import_rendered
from app.services import version_data_service as versions


def png(size=64):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress((b"\x00" + b"\x12\x34\x56\xff" * size) * size)) + chunk(b"IEND", b"")


@pytest.fixture
def resources(tmp_path, monkeypatch):
    root = tmp_path / "data"
    folder = root / "26.3"
    folder.mkdir(parents=True)
    monkeypatch.setattr(versions, "DATA_ROOT", root)
    (folder / "manifest.json").write_text(json.dumps({"version": "26.3", "source": "synthetic", "command_profile": "java-1.20+"}))
    for category in versions.CATEGORIES:
        rows = []
        if category == "items":
            rows = [{"id": "minecraft:diamond", "name_zh": "钻石", "icon": "items/minecraft/diamond.png"}, {"id": "minecraft:stone", "name_zh": "石头"}]
        if category == "effects":
            rows = [{"id": "minecraft:speed", "icon": "effects/minecraft/speed.png"}]
        (folder / f"{category}.json").write_text(json.dumps(rows), encoding="utf-8")
        for row in rows:
            if row.get("icon"):
                path = folder / "icons" / row["icon"]
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(png(16))
    (folder / "gamerules.json").write_text('{"preserve":true}')
    export = tmp_path / "export"
    export.mkdir()
    manifest = {"schema": 1, "version": "26.3", "source": "synthetic native renderer", "status": "complete", "size": 64, "background": "#161e2e", "items": []}
    for identifier in ("diamond", "stone"):
        relative = f"items/minecraft/{identifier}.png"
        path = export / "icons" / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(png())
        manifest["items"].append({"id": f"minecraft:{identifier}", "icon": relative, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "max_stack_size": 64})
    (export / "export-manifest.json").write_text(json.dumps(manifest))
    return folder, export, tmp_path / "output", manifest


def test_import_fills_missing_and_preserves_original(resources):
    original, export, output, _ = resources
    before = (original / "items.json").read_bytes()
    result = import_rendered("26.3", export, output)
    assert result["installed"] == 1
    items = json.loads((output / "items.json").read_text(encoding="utf-8"))
    assert items[1]["icon"] == "items/minecraft/stone.png"
    assert items[1]["name_zh"] == "石头" and items[1]["max_stack_size"] == 64
    assert (output / "icons/items/minecraft/stone.png").read_bytes() == png()
    assert (output / "icons/items/minecraft/diamond.png").read_bytes() == png(16)
    assert (output / "icons/effects/minecraft/speed.png").read_bytes() == png(16)
    assert (output / "gamerules.json").read_bytes() == (original / "gamerules.json").read_bytes()
    assert (original / "items.json").read_bytes() == before


def test_explicit_replace_uses_rendered_icons(resources):
    _, export, output, _ = resources
    assert import_rendered("26.3", export, output, replace_existing=True)["installed"] == 2
    assert (output / "icons/items/minecraft/diamond.png").read_bytes() == png()


@pytest.mark.parametrize("mutation", ["version", "cancelled", "failed", "traversal", "sha", "size", "unknown", "duplicate", "stack"])
def test_invalid_exports_rejected_before_writing(resources, mutation):
    original, export, output, manifest = resources
    if mutation == "version": manifest["version"] = "26.4"
    elif mutation in {"cancelled", "failed"}: manifest["status"] = mutation
    elif mutation == "traversal": manifest["items"][0]["icon"] = "../secret.png"
    elif mutation == "sha": manifest["items"][0]["sha256"] = "0" * 64
    elif mutation == "size":
        path = export / "icons/items/minecraft/diamond.png"
        path.write_bytes(png(16))
        manifest["items"][0]["sha256"] = hashlib.sha256(path.read_bytes()).hexdigest()
    elif mutation == "unknown": manifest["items"][0]["id"] = "minecraft:fake"
    elif mutation == "duplicate": manifest["items"][1] = manifest["items"][0]
    elif mutation == "stack": manifest["items"][0]["max_stack_size"] = True
    (export / "export-manifest.json").write_text(json.dumps(manifest))
    with pytest.raises(ValueError):
        import_rendered("26.3", export, output)
    assert not output.exists()
    assert (original / "items.json").exists()


def test_import_never_overwrites_existing_output(resources):
    _, export, output, _ = resources
    output.mkdir()
    with pytest.raises(ValueError, match="输出目录"):
        import_rendered("26.3", export, output)

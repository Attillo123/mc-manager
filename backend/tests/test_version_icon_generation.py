import importlib.util
import io
import json
import sys
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))
SPEC = importlib.util.spec_from_file_location("mc_version_generator", ROOT / "tools/version-data/generate.py")
assert SPEC and SPEC.loader
GENERATOR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(GENERATOR)


def test_blockstate_icon_resolution_follows_models_parents_and_texture_aliases():
    buffer = io.BytesIO()
    with ZipFile(buffer, "w") as client:
        client.writestr("assets/minecraft/blockstates/test.json", json.dumps({
            "variants": {
                "axis=x": {"model": "minecraft:block/test_x"},
                "axis=z": {"model": "block/test_z"},
            }
        }))
        client.writestr("assets/minecraft/models/block/test_x.json", json.dumps({
            "parent": "minecraft:block/cube_all", "textures": {"side": "block/stone", "all": "#side"}
        }))
        client.writestr("assets/minecraft/models/block/test_z.json", json.dumps({
            "parent": "minecraft:block/cube_column", "textures": {"side": "block/andesite", "end": "block/polished_andesite"}
        }))
        client.writestr("assets/minecraft/models/block/cube_all.json", json.dumps({"textures": {"all": "block/dirt"}}))
        client.writestr("assets/minecraft/models/block/cube_column.json", json.dumps({"textures": {"side": "block/stone", "end": "block/stone"}}))
    with ZipFile(buffer, "r") as client:
        assert set(GENERATOR.blockstate_textures(client, "test")) == {
            "block/stone", "block/andesite", "block/polished_andesite"
        }


def test_block_icon_fallbacks_only_reuse_corresponding_same_release_items():
    data = {
        "items": [
            {"id": "minecraft:blue_banner", "icon": "items/minecraft/blue_banner.png"},
            {"id": "minecraft:brick_wall", "icon": "items/minecraft/brick_wall.png"},
        ],
        "blocks": [
            {"id": "minecraft:blue_wall_banner", "icon": None},
            {"id": "minecraft:brick_wall", "icon": None},
            {"id": "minecraft:stone", "icon": "blocks/minecraft/stone.png"},
            {"id": "minecraft:brittle_ice", "icon": None},
        ],
    }
    GENERATOR.apply_block_icon_fallbacks(data)
    assert data["blocks"][0]["icon"] == "items/minecraft/blue_banner.png"
    assert data["blocks"][1]["icon"] == "items/minecraft/brick_wall.png"
    assert data["blocks"][2]["icon"] == "blocks/minecraft/stone.png"
    assert data["blocks"][3]["icon"] is None


def test_supplement_uses_color_and_model_textures_without_overwriting_catalog(tmp_path):
    destination = tmp_path / '26.4'
    work = tmp_path / 'work'
    work.mkdir()
    destination.mkdir()
    (destination / 'items.json').write_text('[]')
    rows = [{'id': 'minecraft:' + name} for name in ('blue_wall_banner', 'brown_bed', 'brittle_ice', 'missing')]
    rows.append({'id': 'minecraft:stone', 'icon': 'custom.png'})
    original = json.dumps(rows)
    (destination / 'blocks.json').write_text(original)
    buffer = io.BytesIO()
    signature = b'\x89PNG\r\n\x1a\n'
    with ZipFile(buffer, 'w') as client:
        for texture in ('map/decorations/blue_banner', 'block/brown_bed_head_up', 'block/brittle_ice_0',
                        'block/oak_planks', 'block/stone'):
            client.writestr(f'assets/minecraft/textures/{texture}.png', signature + texture.encode())
        for block, model in [('blue_wall_banner', 'banner'), ('brittle_ice', 'brittle_ice_0')]:
            client.writestr(f'assets/minecraft/blockstates/{block}.json', json.dumps({
                'multipart': [{'apply': [{'model': 'minecraft:block/' + model}]}],
            }))
        client.writestr('assets/minecraft/models/block/banner.json', '{"textures":{"particle":"block/oak_planks"}}')
        client.writestr('assets/minecraft/models/block/brittle_ice_0.json', json.dumps({
            'textures': {'particle': 'block/oak_planks', 'all': 'block/brittle_ice_0'},
        }))
    with ZipFile(buffer) as client:
        GENERATOR.supplement_icons(destination, work, client)
        GENERATOR.supplement_icons(destination, work, client)
    icons = destination / 'icons/model-v1/blocks/minecraft'
    assert (icons / 'blue_wall_banner.png').read_bytes() == signature + b'map/decorations/blue_banner'
    assert (icons / 'brown_bed.png').read_bytes() == signature + b'block/brown_bed_head_up'
    assert (icons / 'brittle_ice.png').read_bytes() == signature + b'block/brittle_ice_0'
    assert not (icons / 'stone.png').exists()
    assert not (icons / 'missing.png').exists()
    assert (destination / 'blocks.json').read_text() == original

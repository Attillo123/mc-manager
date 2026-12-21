"""Build a vanilla catalog from verified Mojang artifacts, outside any live world."""
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parents[1] / 'backend'
sys.path.insert(0, str(BACKEND))
from app.enrich_version_data import asset_path, flat_item_texture, read_json
from app.import_rendered_icons import import_rendered
from app.import_version_data import convert_registries
from app.services import version_data_service
from app.services.version_data_service import VERSION_RE

MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
HOSTS = {'piston-meta.mojang.com', 'piston-data.mojang.com', 'launchermeta.mojang.com',
         'launcher.mojang.com', 'resources.download.minecraft.net'}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(info, limit=32 << 20):
    url = urlsplit(info['url'])
    if url.scheme != 'https' or url.netloc not in HOSTS:
        raise ValueError('Unexpected asset origin')
    with urllib.request.build_opener(NoRedirect).open(info['url'], timeout=60) as response:
        data = response.read(limit + 1)
    if len(data) > limit or len(data) != info.get('size', len(data)):
        raise ValueError('Invalid artifact length')
    if info['url'] != MANIFEST and hashlib.sha1(data).hexdigest() != info['sha1']:
        raise ValueError('Invalid Mojang artifact checksum')
    return data


def write(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def rules(work, reports, version, zh, out):
    classpath = os.pathsep.join(str(p.relative_to(work)) for d in ('versions', 'libraries')
                                for p in (work / d).rglob('*.jar'))
    subprocess.run(['java', '-Xmx512m', '-cp', classpath, str(HERE / 'ExportRules.java'), 'defaults.json'],
                   cwd=work, check=True, timeout=120)
    defaults = json.loads((work / 'defaults.json').read_bytes())
    commands = json.loads((reports / 'commands.json').read_bytes())['children']['gamerule']['children']
    # Reuse editorial translations by exact ID only, never definitions or version membership.
    notes = BACKEND / 'app/data/minecraft/26.3/gamerules.json'
    labels = {row['name']: row for row in json.loads(notes.read_bytes())['rules']} if notes.exists() else {}
    rows = []
    for key, default in sorted(defaults.items()):
        arg = commands[key]['children']['value']
        spec = arg.get('argument') or {'type': arg['parser'], **arg.get('properties', {})}
        kind = spec['type'].split(':')[-1]
        label = labels.get(key, {})
        lang = 'gamerule.' + key.replace(':', '.')
        row = {'name': key, 'default': default, 'name_zh': zh.get(lang, label.get('name_zh', '')),
                   'description': zh.get(lang + '.description', label.get('description', ''))}
        if kind == 'bool' and type(default) is bool:
            row.update(type='bool')
        elif kind == 'integer' and type(default) is int:
            row.update(type='int', minimum=spec.get('min', -2147483648), maximum=spec.get('max', 2147483647))
        elif kind in ('float', 'double'):
            limit = 3.4028234663852886e38 if kind == 'float' else sys.float_info.max
            row.update(type='float', minimum=spec.get('min', -limit), maximum=spec.get('max', limit))
        else:
            raise ValueError('Unsupported rule type: ' + key)
        rows.append(row)
    if not rows:
        raise ValueError('Empty rule report')
    write(out / 'gamerules.json', {'version': version, 'source': 'Mojang Vanilla ' + version, 'rules': rows})


def blockstate_textures(client, name):
    """Resolve textures from every model referenced by a vanilla blockstate."""
    state = read_json(client, f'assets/minecraft/blockstates/{name}.json')
    models = set()

    def collect(value):
        if isinstance(value, dict):
            model = value.get('model')
            if isinstance(model, str):
                models.add(model)
            for child in value.values():
                collect(child)
        elif isinstance(value, list):
            for child in value:
                collect(child)

    def resolve(model_id, visited):
        if not isinstance(model_id, str) or model_id in visited or len(visited) >= 32:
            return {}
        visited.add(model_id)
        model = read_json(client, asset_path(model_id, 'models', 'json'))
        inherited = resolve(model.get('parent'), visited)
        inherited.update({key: value for key, value in model.get('textures', {}).items()
                          if isinstance(value, str)})
        return inherited

    collect(state)
    textures = []
    for identifier in sorted(models):
        values = resolve(identifier, set())
        # A particle-only model (e.g. banner) can reference an unrelated material.
        for key in sorted(values, key=lambda k: k not in ('all', 'side', 'up', 'front')):
            if key == 'particle':
                continue
            value = values[key]
            seen = set()
            while value.startswith('#') and value[1:] in values and value[1:] not in seen:
                seen.add(value[1:])
                value = values[value[1:]]
            if not value.startswith('#'):
                textures.append(value)
    return list(dict.fromkeys(textures))


def extract_icons(client, data, out, reports=None):
    names = set(client.namelist())
    for category in ('items', 'blocks', 'effects'):
        for row in data[category]:
            namespace, name = row['id'].split(':', 1)
            if row.get('icon') or namespace != 'minecraft' or not re.fullmatch('[a-z0-9_-]+', name):
                continue
            textures = []
            if category == 'items':
                components = reports and reports / 'minecraft/components/item' / (name + '.json')
                if components and components.exists():
                    row['max_stack_size'] = json.loads(components.read_bytes())['components'].get('minecraft:max_stack_size')
                textures.extend([flat_item_texture(client, row['id']), 'item/' + name])
            if category == 'effects':
                textures.append('mob_effect/' + name)
            else:
                textures.extend('block/' + name + suffix for suffix in ('', '_side', '_front', '_top', '_planks'))
                if name.endswith('_banner'):
                    textures.append('map/decorations/' + name.replace('_wall_banner', '_banner'))
                if name.endswith('_bed'):
                    textures.append('block/' + name + '_head_up')
                textures.extend(blockstate_textures(client, name))
                model = read_json(client, 'assets/minecraft/models/block/' + name + '.json')
                textures.extend(value for key, value in model.get('textures', {}).items() if key != 'particle')
            for texture in textures:
                if not isinstance(texture, str) or texture.startswith('#'):
                    continue
                path = asset_path(texture, 'textures', 'png')
                if path not in names or client.getinfo(path).file_size > 4 << 20:
                    continue
                png = client.read(path)
                if not png.startswith(b'\x89PNG\r\n\x1a\n'):
                    continue
                icon = f'{category}/minecraft/{name}.png'
                target = out / 'icons' / icon
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(png)
                row['icon'] = icon
                break


def apply_block_icon_fallbacks(data):
    """Reuse same-release item renders for block variants without their own icon."""
    item_icons = {row['id']: row.get('icon') for row in data['items'] if row.get('icon')}
    for block in data['blocks']:
        if block.get('icon'):
            continue
        candidates = [block['id']]
        wall_banner = re.fullmatch(r'(minecraft:[a-z0-9_]+)_wall_banner', block['id'])
        if wall_banner:
            candidates.append(wall_banner.group(1) + '_banner')
        for identifier in candidates:
            if item_icons.get(identifier):
                block['icon'] = item_icons[identifier]
                break


def add_labels(data, zh):
    # Only decorate IDs present in this release. Do not carry over registry entries.
    reference = BACKEND / 'app/data/minecraft/26.3/structures.json'
    if reference.is_file():
        names = {row['id']: row.get('name_zh', '') for row in json.loads(reference.read_bytes())}
        for row in data['structures']:
            if not row['name_zh']:
                row['name_zh'] = names.get(row['id'], '')
    for row in data['blocks']:
        if not row['name_zh'] and row['id'].endswith('_wall_banner'):
            key = 'block.' + row['id'].replace(':', '.').replace('_wall_banner', '_banner')
            row['name_zh'] = zh.get(key, '')
    labels = {'home': '家', 'meeting': '集会点', 'test_instance': '测试实例'}
    for row in data['pois']:
        key = row['id'].split(':')[1]
        if not row['name_zh']:
            row['name_zh'] = zh.get('entity.minecraft.villager.' + key, labels.get(key, ''))


def with_rendered_icons(version, root, output):
    export = root / 'rendered' / version
    if not (export / 'export-manifest.json').is_file():
        return output
    # The existing importer checks version, item membership, PNG dimensions and SHA-256.
    merged = output.parent / 'merged'
    original = version_data_service.DATA_ROOT
    try:
        version_data_service.DATA_ROOT = output.parent
        import_rendered(version, export, merged, replace_existing=True)
        return merged
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as error:
        print('Ignoring invalid client export:', error, file=sys.stderr)
        return output
    finally:
        version_data_service.DATA_ROOT = original


def release_metadata(version):
    if not VERSION_RE.fullmatch(version):
        raise ValueError('Unsupported version')
    releases = json.loads(fetch({'url': MANIFEST}))['versions']
    release = next(r for r in releases if r['type'] == 'release' and r['id'] == version)
    meta = json.loads(fetch(release))
    if meta['id'] != version:
        raise ValueError('Wrong release')
    return release, meta


def supplement_icons(destination, work, client):
    # Publish only new files, separately from imported PNGs and registry JSON.
    icons = destination / 'icons'
    if icons.is_symlink():
        raise ValueError('Invalid icon directory')
    icons.mkdir(exist_ok=True)
    target = icons / 'model-v1'
    if target.exists():
        return
    data = {key: json.loads((destination / (key + '.json')).read_bytes()) for key in ('items', 'blocks')}
    data['effects'] = []
    (work / 'icons').mkdir()
    extract_icons(client, data, work)
    (work / 'icons').rename(target)


def generate(version, out, work):
    release, meta = release_metadata(version)
    for side in ('server', 'client'):
        (work / (side + '.jar')).write_bytes(fetch(meta['downloads'][side], 128 << 20))
    index = json.loads(fetch(meta['assetIndex']))
    language = index['objects']['minecraft/lang/zh_cn.json']
    digest = language['hash']
    zh = json.loads(fetch({'url': f'https://resources.download.minecraft.net/{digest[:2]}/{digest}',
                               'sha1': digest, 'size': language['size']}))
    subprocess.run(['java', '-Xmx768m', '-DbundlerMainClass=net.minecraft.data.Main', '-jar', 'server.jar',
                    '--reports', '--output', 'generated'], cwd=work, check=True, timeout=240)
    reports = work / 'generated/reports'
    raw = json.loads((reports / 'registries.json').read_bytes())
    with ZipFile(work / 'versions' / version / f'server-{version}.jar') as server:
        for group in ('biome', 'structure'):
            prefix = 'data/minecraft/worldgen/' + group + '/'
            ids = {'minecraft:' + key[len(prefix):-5]: {} for key in server.namelist()
                   if key.startswith(prefix) and key.endswith('.json')}
            if ids:
                raw['minecraft:worldgen/' + group] = {'entries': ids}
    with ZipFile(work / 'client.jar') as client:
        if read_json(client, 'version.json').get('id') != version:
            raise ValueError('Wrong client release')
        data = convert_registries(raw, version, {'zh_cn': zh, 'en_us': read_json(client, 'assets/minecraft/lang/en_us.json')})
        add_labels(data, zh)
        extract_icons(client, data, out, reports)
        apply_block_icon_fallbacks(data)
    for category, rows in data.items():
        write(out / (category + '.json'), rows)
    # Obfuscated releases may not expose the named Java API. Never invent defaults.
    if int(version.split('.')[0]) >= 26:
        rules(work, reports, version, zh, out)
    counts = {key: len(rows) for key, rows in data.items()}
    write(out / 'manifest.json', {'version': version, 'command_profile': 'java-1.20+', 'source': 'Mojang Vanilla ' + version,
                                     'metadata_sha1': release['sha1'], 'counts': counts, 'icon_revision': 1})
    print(counts, {k: sum(bool(r['icon']) for r in v) for k, v in data.items()})


if __name__ == '__main__':
    version, root = sys.argv[1:]
    if not VERSION_RE.fullmatch(version):
        raise ValueError('Invalid release')
    destination = Path(root).resolve() / version
    existing = destination.exists()
    if existing:
        if destination.is_symlink():
            raise ValueError('Invalid existing catalog')
        manifest = json.loads((destination / 'manifest.json').read_bytes())
        if manifest.get('version') != version:
            raise ValueError('Invalid existing catalog')
        need_rules = not version.startswith('1.') and not (destination / 'gamerules.json').exists()
        need_icons = (manifest.get('source') == 'Mojang Vanilla ' + version and not manifest.get('icon_revision')
                      and not (destination / 'icons/model-v1').exists())
        if not need_rules and not need_icons:
            sys.exit(0)
    with tempfile.TemporaryDirectory(dir=root) as temp:
        work = Path(temp).resolve()
        output = work / version
        output.mkdir()
        if not existing or need_rules:
            generate(version, output, work)
            if not existing:
                with_rendered_icons(version, destination.parent, output).rename(destination)
                sys.exit(0)
            os.link(output / 'gamerules.json', destination / 'gamerules.json')
        if need_icons:
            if not need_rules:
                _, meta = release_metadata(version)
                (work / 'client.jar').write_bytes(fetch(meta['downloads']['client'], 128 << 20))
            with ZipFile(work / 'client.jar') as client:
                if read_json(client, 'version.json').get('id') != version:
                    raise ValueError('Wrong client release')
                supplement_icons(destination, work, client)

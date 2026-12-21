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


def extract_icons(client, data, out, reports):
    names = set(client.namelist())
    for category in ('items', 'blocks', 'effects'):
        for row in data[category]:
            name = row['id'].split(':')[1]
            if not re.fullmatch('[a-z0-9_-]+', name):
                continue
            textures = []
            if category == 'items':
                components = reports / 'minecraft/components/item' / (name + '.json')
                if components.exists():
                    row['max_stack_size'] = json.loads(components.read_bytes())['components'].get('minecraft:max_stack_size')
                textures.extend([flat_item_texture(client, row['id']), 'item/' + name])
            if category == 'effects':
                textures.append('mob_effect/' + name)
            else:
                textures.extend('block/' + name + suffix for suffix in ('', '_side', '_front', '_top', '_planks'))
                model = read_json(client, 'assets/minecraft/models/block/' + name + '.json')
                textures.extend(model.get('textures', {}).values())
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


def generate(version, out, work):
    if not VERSION_RE.fullmatch(version):
        raise ValueError('Unsupported version')
    releases = json.loads(fetch({'url': MANIFEST}))['versions']
    release = next(r for r in releases if r['type'] == 'release' and r['id'] == version)
    meta = json.loads(fetch(release))
    if meta['id'] != version:
        raise ValueError('Wrong release')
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
    for category, rows in data.items():
        write(out / (category + '.json'), rows)
    # Obfuscated releases may not expose the named Java API. Never invent defaults.
    if int(version.split('.')[0]) >= 26:
        rules(work, reports, version, zh, out)
    counts = {key: len(rows) for key, rows in data.items()}
    write(out / 'manifest.json', {'version': version, 'command_profile': 'java-1.20+', 'source': 'Mojang Vanilla ' + version,
                                     'metadata_sha1': release['sha1'], 'counts': counts})
    print(counts, {k: sum(bool(r['icon']) for r in v) for k, v in data.items()})


if __name__ == '__main__':
    version, root = sys.argv[1:]
    if not VERSION_RE.fullmatch(version):
        raise ValueError('Invalid release')
    destination = Path(root).resolve() / version
    # Publish atomically. For an existing catalog, only add the missing rule file;
    # never replace manually imported registries, client-rendered icons or rules.
    if destination.exists():
        manifest = json.loads((destination / 'manifest.json').read_bytes())
        if manifest.get('version') != version or destination.is_symlink():
            raise ValueError('Invalid existing catalog')
        if (destination / 'gamerules.json').exists() or version.startswith('1.'):
            sys.exit(0)
    with tempfile.TemporaryDirectory(dir=root) as temp:
        work = Path(temp).resolve()
        output = work / version
        output.mkdir()
        generate(version, output, work)
        if destination.exists():
            os.link(output / 'gamerules.json', destination / 'gamerules.json')
        else:
            with_rendered_icons(version, destination.parent, output).rename(destination)

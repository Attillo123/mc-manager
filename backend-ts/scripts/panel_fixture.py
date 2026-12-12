"""Disposable Panel HTTP substitute; fixture keys never enter its access logs."""
import asyncio
import json
import os
from pathlib import Path

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response

app = FastAPI()
control = Path(os.environ['PILOT_TEST_CONTROL'])
audit = Path(os.environ['PANEL_TEST_AUDIT'])
instance_states = {}
instance_logs = {}
timed_out_commands_completed = 0


def record(event):
    with audit.open('a', encoding='utf-8') as stream:
        stream.write(json.dumps(event) + '\n')


@app.api_route('/{path:path}', methods=['GET', 'POST', 'PUT'])
async def panel(request: Request, path: str):
    global timed_out_commands_completed
    if path == 'health':
        return {'status': 'ok', 'timed_out_commands_completed': timed_out_commands_completed}
    record({'path': request.url.path, 'method': request.method, 'daemon': request.query_params.get('daemonId'), 'instance': request.query_params.get('uuid'), 'page': request.query_params.get('page'), 'command': request.query_params.get('command'), 'identity_headers': any(name in request.headers for name in ['x-user', 'x-role']), 'has_key': 'apikey' in request.query_params})
    state = json.loads(control.read_text(encoding='utf-8'))
    route = '/api/' + request.url.path.split('/api/', 1)[1] if '/api/' in request.url.path else ''
    mode = state.get('panel_mode')
    if route.startswith('/api/protected_instance/'):
        mode = state.get('command_mode', mode)
        if state.get('command_delay'):
            await asyncio.sleep(0.4)
    if route == '/api/instance':
        mode = state.get('detail_mode', mode)
        if state.get('detail_delay'):
            await asyncio.sleep(0.4)
    if mode == 'timeout':
        await asyncio.sleep(16)
    if mode == 'auth-http' or request.query_params.get('apikey') != 'fixture-key':
        return JSONResponse({'fixture-sensitive': 'never reflect response bodies'}, status_code=403)
    if mode == 'http':
        return JSONResponse({'fixture-sensitive': 'never reflect response bodies'}, status_code=500)
    if mode == 'invalid-json':
        return Response('fixture-sensitive-invalid-json', media_type='text/plain')
    if mode in {'auth-api', 'api'}:
        return {'status': 401 if mode == 'auth-api' else 500, 'data': 'fixture-sensitive-payload'}
    if mode == 'shape':
        return {'status': 200, 'data': 'fixture-sensitive-shape'}
    if '/api/' not in request.url.path:
        return JSONResponse({'status': 404}, status_code=404)
    route = '/api/' + request.url.path.split('/api/', 1)[1]
    if route == '/api/service/remote_services_list':
        data = [{'uuid': 'daemon-a', 'available': True}, {'uuid': 'daemon-b', 'available': True}, {'uuid': 'offline-daemon', 'available': False}]
    elif route == '/api/service/remote_service_instances':
        if state.get('empty_sync'):
            return {'status': 200, 'data': {'maxPage': 1, 'data': []}}
        if state.get('invalid_sync'):
            return {'status': 200, 'data': {'maxPage': 1, 'data': [{'instanceUuid': 'valid-before-error', 'config': {'nickname': 'valid'}}, {'instanceUuid': 'oversize-after', 'config': {'nickname': 'x' * 300}}]}}
        daemon = request.query_params.get('daemonId')
        page = int(request.query_params.get('page', '1'))
        rows = [{'instanceUuid': 'same', 'config': {'nickname': '同步实例'}, 'status': 0, 'info': {'version': ' 26.3 '}}]
        if daemon == 'daemon-a' and page == 1:
            rows.append({'instanceUuid': 'same', 'config': {'nickname': '同步实例更新'}, 'status': 3, 'info': {'version': None}})
        if page == 2:
            rows = [{'instanceUuid': 'other', 'config': {'nickname': '另一个实例'}, 'status': 0, 'info': {'version': ''}}]
        data = {'data': rows, 'maxPage': 2 if daemon == 'daemon-a' else 1}
    elif route == '/api/instance':
        instance = request.query_params.get('uuid')
        if instance == 'offline':
            return JSONResponse({'status': 403}, status_code=403)
        status = 0 if state.get('backup_stopped') else instance_states.get((request.query_params.get('daemonId'), instance), 0 if instance == 'stopped' else 3) if state.get('lifecycle_state') else 0 if instance == 'stopped' else 3
        data = {'instanceUuid': instance, 'config': {'nickname': 'Fixture survival' if instance == 'live' else 'Remote fixture', 'type': 'minecraft/java'}, 'status': state.get('reported_status', status), 'info': {'version': state.get('reported_version'), 'currentPlayers': 0, 'maxPlayers': 20}, 'processInfo': {'cpu': 0}, 'space': 0}
    elif route in {'/api/protected_instance/open', '/api/protected_instance/stop', '/api/protected_instance/restart', '/api/protected_instance/command'}:
        data = True
        identity = (request.query_params.get('daemonId'), request.query_params.get('uuid'))
        if state.get('shared_queries') and not state.get('stale_queries') and route.endswith('/command'):
            command = request.query_params.get('command', '')
            baseline = instance_logs.get(identity, 'There are 1 of a max of 20 players online: OldPlayer\n')
            if command == 'list':
                instance_logs[identity] = baseline + 'There are 1 of a max of 20 players online: Steve\n'
            elif command.startswith('locate '):
                instance_logs[identity] = baseline + 'The nearest ' + command.split()[-1] + ' is at [1, 64, 2]\n'
            elif command == 'whitelist list':
                instance_logs[identity] = baseline + 'There are 1 whitelisted players: Steve\n'
            elif command.startswith('gamerule ') and len(command.split()) == 2:
                instance_logs[identity] = baseline + 'Game rule ' + command.split()[1] + ' is currently set to: true\n'
        if state.get('lifecycle_state') and not state.get('reject_save'):
            identity = (request.query_params.get('daemonId'), request.query_params.get('uuid'))
            if route.endswith('/stop'):
                instance_states[identity] = 0
            elif route.endswith(('/open', '/restart')):
                instance_states[identity] = 3
        if route.endswith('/command'):
            data = False if state.get('reject_save') else {'instanceUuid': request.query_params.get('uuid')} if state.get('ack_save') else True
    elif route == '/api/protected_instance/outputlog' and state.get('shared_queries'):
        identity = (request.query_params.get('daemonId'), request.query_params.get('uuid'))
        data = instance_logs.get(identity, 'There are 1 of a max of 20 players online: OldPlayer\n')
        if state.get('rotated_queries'):
            data = data.splitlines(keepends=True)[-1] if len(data.splitlines()) > 1 else data
        if state.get('partial_window'):
            data = '\ufffd' + data[3:]
    elif route == '/api/files/status':
        data = {'instanceFileTask': 1 if state.get('file_busy') or state.get('backup_remote_busy') else 0}
    elif route == '/api/files/list':
        data = {'items': [{'name': 'world', 'type': 0}, {'name': 'world_nether', 'type': 0}], 'total': 2}
    elif route == '/api/files/':
        payload = await request.json()
        data = '[{"name":"Steve"}]' if payload.get('target') == '/whitelist.json' else 'level-name=world\nonline-mode=true\nwhite-list=false\n'
    elif route == '/api/files/compress':
        backup_mode = state.get('backup_mode')
        await asyncio.sleep(5 if backup_mode == 'delay' else 0.8 if state.get('compress_delay') else 0.2)
        if backup_mode == 'timeout':
            return JSONResponse({'fixture-sensitive': 'remote compression result unknown'}, status_code=504)
        if backup_mode == 'failed':
            return {'status': 500, 'data': 'fixture-sensitive'}
        if backup_mode == 'unconfirmed':
            data = False
        else:
            data = True
    else:
        return JSONResponse({'status': 404}, status_code=404)
    if mode == 'timeout' and route.startswith('/api/protected_instance/'):
        timed_out_commands_completed += 1
    return {'status': 200, 'data': data}


if __name__ == '__main__':
    uvicorn.run(app, host='127.0.0.1', port=18005, access_log=False)

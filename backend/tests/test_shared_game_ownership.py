import os
import subprocess
import sys
from pathlib import Path


def test_shared_typescript_mode_has_only_nonexecuting_method_boundaries():
    script = """
import asyncio
import httpx
from app.main import app

async def check():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://fixture') as client:
        for method,path,allow in (
            ('GET','players','GET'),('POST','tools/locate','POST'),
            ('GET','gamerules','GET'),('PUT','gamerules/minecraft:advance_time','HEAD, GET'),
            ('GET','whitelist','GET'),('POST','whitelist/on','POST'),
            ('POST','whitelist/players','POST'),('DELETE','whitelist/players/Steve','DELETE'),
            ('GET','backup/capability','GET'),('GET','backups','GET'),
            ('GET','backup/00000000-0000-4000-8000-000000000001','GET'),('POST','backup','POST'),
        ):
            result=await client.request(method,'/api/v1/servers/1/'+path)
            assert result.status_code==405,(path,result.status_code)
            assert set(result.headers['allow'].split(', '))==set(allow.split(', ')),(path,result.headers.get('allow'))
        assert (await client.post('/api/v1/servers/1/start')).status_code==401
        assert (await client.get('/api/v1/servers/1/backups')).status_code==405
    assert not any(getattr(route,'name','') in ('list_players','locate_resource','get_rule','set_rule','get_whitelist') for route in app.routes)
asyncio.run(check())
"""
    environment = {
        **os.environ,
        "APP_ENV": "test",
        "DATABASE_URL": "sqlite+aiosqlite:///:memory:",
        "INITIAL_ADMIN_USERNAME": "",
        "INITIAL_ADMIN_PASSWORD": "",
        "AUTH_USERS_OWNER": "typescript",
        "NODES_OWNER": "typescript",
        "SHARED_GAME_OWNER": "typescript",
        "BACKUPS_OWNER": "typescript",
        "LIFECYCLE_OWNER": "python",
    }
    result = subprocess.run(
        [sys.executable, "-c", script],
        cwd=Path(__file__).resolve().parents[1],
        env=environment,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stderr

"""Linux process/Fastify/PostgreSQL/mcctl integration; optional operator-supplied JAR.

The default compiles a deterministic Java fixture. An actual Minecraft run requires
--jar and MINECRAFT_EULA_ACCEPTED=true set explicitly by the operator.
"""

import argparse
import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def free_game_port():
    start = secrets.randbelow(100)
    for offset in range(100):
        port = 25565 + (start + offset) % 100
        with socket.socket() as sock:
            try:
                sock.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("No available local game port in 25565-25664")


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_for(check, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.1)
    raise AssertionError("condition timed out")


def alive(pid):
    try:
        # A killed orphan may briefly await reaping by the runner's PID 1.
        return ") Z " not in Path(f"/proc/{pid}/stat").read_text()
    except FileNotFoundError:
        return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--jar", type=Path)
    options = parser.parse_args()
    if sys.platform != "linux":
        raise SystemExit("native integration requires Linux")
    if not os.getenv("NATIVE_TEST_ADMIN_URL"):
        raise SystemExit("Set NATIVE_TEST_ADMIN_URL to a disposable PostgreSQL database")
    if options.jar and os.getenv("MINECRAFT_EULA_ACCEPTED") != "true":
        raise SystemExit("The operator must explicitly accept Minecraft's EULA before --jar")
    with tempfile.TemporaryDirectory(prefix="mc-native-") as folder:
        root = Path(folder)
        daemon, cli = root / "mc-runtime", root / "mcctl"
        for name in ("mc-runtime", "mcctl"):
            subprocess.run(["go", "build", "-o", str(root / name), f"./cmd/{name}"], cwd=REPO / "runtime", check=True)
        data = root / "data"
        instance = data / "instances/smoke"
        instance.mkdir(parents=True)
        if options.jar:
            (instance / "server.jar").write_bytes(options.jar.read_bytes())
        else:
            classes = root / "classes"
            classes.mkdir()
            subprocess.run(["javac", "-d", str(classes), str(REPO / "runtime/testdata/FixtureServer.java")], check=True)
            subprocess.run(["jar", "--create", "--file", str(instance / "server.jar"), "--main-class", "FixtureServer", "-C", str(classes), "."], check=True)
        (instance / "eula.txt").write_text("eula=true\n")
        game_port, runtime_port, backend_port = free_game_port(), free_port(), free_port()
        (instance / "server.properties").write_text(
            f"server-ip=127.0.0.1\nserver-port={game_port}\nonline-mode=false\n"
            "level-seed=1\nview-distance=2\nsimulation-distance=2\nmax-players=4\n"
        )
        marker = instance / "operator-marker.txt"
        marker.write_text("before-backup")
        database_url = os.environ["NATIVE_TEST_DATABASE_URL"]
        admin_url = os.environ["NATIVE_TEST_ADMIN_URL"]
        auth_password, nodes_password = secrets.token_hex(32), secrets.token_hex(32)
        from urllib.parse import urlsplit, urlunsplit
        parts = urlsplit(database_url)
        auth_db_url = urlunsplit((parts.scheme, f"mc_manager_auth:{auth_password}@{parts.hostname}:{parts.port}", parts.path, "", ""))
        nodes_db_url = urlunsplit((parts.scheme, f"mc_manager_nodes:{nodes_password}@{parts.hostname}:{parts.port}", parts.path, "", ""))
        env = {**os.environ, "APP_ENV": "test", "APP_SECRET_KEY": secrets.token_hex(32),
               "APP_ENCRYPTION_KEY": "", "DATABASE_URL": database_url.replace("postgresql://", "postgresql+asyncpg://", 1),
               "MC_RUNTIME_TOKEN": secrets.token_hex(32), "MC_RUNTIME_LISTEN": f"127.0.0.1:{runtime_port}",
               "MC_RUNTIME_DATA": str(data), "MC_RUNTIME_JAVA": subprocess.check_output(["which", "java"], text=True).strip(),
               "NATIVE_RUNTIME_URL": f"http://127.0.0.1:{runtime_port}", "SESSION_COOKIE_SECURE": "false",
               "INITIAL_ADMIN_USERNAME": "smoke-admin", "INITIAL_ADMIN_PASSWORD": "native-fixture-password",
               "PILOT_DATABASE_URL": auth_db_url, "NODES_DATABASE_URL": nodes_db_url,
               "AUTH_USERS_OWNER": "typescript", "NODES_OWNER": "python",
               "NATIVE_TEST_ADMIN_URL": admin_url, "NATIVE_TEST_DATABASE_URL": database_url,
               "TS_AUTH_PASSWORD": auth_password, "TS_NODES_PASSWORD": nodes_password,
               "HOST": "127.0.0.1", "PORT": str(backend_port),
               "NATIVE_RUNTIME_TOKEN": "", "MC_MANAGER_URL": f"http://127.0.0.1:{backend_port}"}
        env["NATIVE_RUNTIME_TOKEN"] = env["MC_RUNTIME_TOKEN"]
        env["MC_MANAGER_USERNAME"], env["MC_MANAGER_PASSWORD"] = env["INITIAL_ADMIN_USERNAME"], env["INITIAL_ADMIN_PASSWORD"]
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=REPO / "backend", env=env, check=True, capture_output=True)
        subprocess.run(["node", "dist/provision-roles.js"], cwd=REPO / "backend-ts", env={**env, "DATABASE_ADMIN_URL": admin_url}, check=True, capture_output=True)
        processes, log_files = [], []

        def spawn(args, cwd=None):
            log = (root / f"service-{len(log_files)}.log").open("w+")
            log_files.append(log)
            process = subprocess.Popen(args, cwd=cwd, env=env, stdout=log, stderr=log)
            processes.append(process)
            return process

        def reachable(url):
            try:
                urllib.request.urlopen(url, timeout=1).close()
                return True
            except (OSError, urllib.error.HTTPError):
                return False

        def call(*args, expected=0):
            result = subprocess.run([str(cli), "native", *args], env=env, capture_output=True, text=True, timeout=180, check=False)
            assert result.returncode == expected, (args, result.returncode, result.stdout)
            response = json.loads(result.stdout).get("data")
            return response.get("data") if isinstance(response, dict) and response.get("success") is True else response

        def runtime():
            process = spawn([str(daemon)])
            wait_for(lambda: reachable(f"http://127.0.0.1:{runtime_port}/healthz"))
            return process

        try:
            process = runtime()
            backend = spawn(["node", "dist/main.js"], REPO / "backend-ts")
            wait_for(lambda: reachable(f"http://127.0.0.1:{backend_port}/api/v1/health"))
            assert backend.poll() is None
            call("register", "smoke", "server.jar", "1024", str(game_port), "--confirm")
            process.terminate()
            process.wait(timeout=45)
            process = runtime()
            assert call("list")[0]["id"] == "smoke", "registration must survive a daemon restart"
            call("start", "smoke", expected=2)
            first = call("start", "smoke", "--confirm")
            wait_for(lambda: call("status", "smoke")["ready"], timeout=180)
            call("backup", "smoke", "--confirm", expected=4)
            call("command", "smoke", "say integration hello", "--confirm")
            wait_for(lambda: any("integration hello" in line["text"] for line in call("logs", "smoke")["lines"]))
            players = call("players", "smoke")
            assert players["refreshed"] and players["online_count"] == (0 if options.jar else 1)
            stopped = call("stop", "smoke", "--confirm")
            assert stopped["state"] == "stopped" and stopped["exit_code"] == 0
            assert not alive(first["pid"])
            backup = call("backup", "smoke", "--confirm")
            assert call("backups", "smoke")[0]["id"] == backup["id"]
            marker.write_text("after-backup")
            call("restore", "smoke", backup["id"], "--confirm")
            assert marker.read_text() == "before-backup"
            second = call("start", "smoke", "--confirm")
            wait_for(lambda: call("status", "smoke")["ready"], timeout=180)
            if not options.jar:
                os.kill(process.pid, signal.SIGKILL)
                process.wait(timeout=10)
                wait_for(lambda: not alive(second["pid"]))
                process = runtime()
                assert call("status", "smoke")["state"] == "stopped"
                second = call("start", "smoke", "--confirm")
            process.terminate()
            process.wait(timeout=45)
            wait_for(lambda: not alive(second["pid"]))
            print("PASS: authenticated CLI/Fastify/PostgreSQL, persistent registration, Java start/stop, logs, console, fresh players, offline backup/restore, daemon restart" + (", parent-death cleanup" if not options.jar else " (operator-supplied JAR)"))
        except BaseException:
            for log in log_files:
                log.flush()
                log.seek(0)
                print(log.read()[-12000:], file=sys.stderr)
            raise
        finally:
            for process in reversed(processes):
                if process.poll() is None:
                    process.terminate()
                try:
                    process.wait(timeout=45)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=10)
            for log in log_files:
                log.close()


if __name__ == "__main__":
    main()

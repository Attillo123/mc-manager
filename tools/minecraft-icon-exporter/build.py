"""Compile the exact 26.3 client-only mod using an existing local launcher installation.

No Gradle, network downloads, game JAR redistribution, or installation into mods/.
"""

import argparse
import hashlib
import json
import os
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent


def build(game_dir: Path, version: str, java_home: Path) -> Path:
    javac = java_home / "bin" / ("javac.exe" if os.name == "nt" else "javac")
    profile_dir = game_dir / "versions" / version
    config = json.loads((profile_dir / f"{version}.json").read_text(encoding="utf-8-sig"))
    client_jar = profile_dir / f"{version}.jar"
    with ZipFile(client_jar) as jar:
        if json.loads(jar.read("version.json"))["id"] != "26.3":
            raise ValueError("This helper must compile against the exact Minecraft 26.3 client JAR")
    if not javac.is_file():
        raise ValueError(f"Java 25 JDK compiler not found: {javac}")
    compiler_version = subprocess.run([str(javac), "-version"], check=True, capture_output=True, text=True)
    if not (compiler_version.stdout + compiler_version.stderr).startswith("javac 25"):
        raise ValueError("Use the matching Java 25 JDK to build this exact-version helper")
    classpath = [client_jar]
    for library in config.get("libraries", []):
        if not isinstance(library, dict):
            continue
        artifact = library.get("downloads", {}).get("artifact", {})
        relative = artifact.get("path")
        if not relative:
            parts = library["name"].split(":")
            group, artifact_name, release = parts[:3]
            classifier = f"-{parts[3]}" if len(parts) > 3 else ""
            relative = f"{group.replace('.', '/')}/{artifact_name}/{release}/{artifact_name}-{release}{classifier}.jar"
        path = game_dir / "libraries" / relative
        if path.is_file():
            classpath.append(path)
    api_dir = ROOT / ".build" / "api"
    api_dir.mkdir(parents=True, exist_ok=True)
    candidates = list((profile_dir / "mods").glob("fabric-api-*.jar")) + list((game_dir / "mods").glob("fabric-api-*.jar"))
    if len(candidates) != 1:
        raise ValueError("Keep exactly one matching Fabric API in the selected profile mods/ (or shared mods/)")
    required_modules = ("fabric-api-base-", "fabric-command-api-v2-", "fabric-lifecycle-events-v1-")
    found = set()
    with ZipFile(candidates[0]) as api:
        for name in api.namelist():
            for prefix in required_modules:
                if name.startswith(f"META-INF/jars/{prefix}") and name.endswith(".jar"):
                    path = api_dir / Path(name).name
                    path.write_bytes(api.read(name))
                    classpath.append(path)
                    found.add(prefix)
    if found != set(required_modules):
        raise ValueError("The local Fabric API is missing required modules")
    classes = ROOT / ".build" / "classes"
    classes.mkdir(parents=True, exist_ok=True)
    sources = sorted((ROOT / "src/main/java").rglob("*.java"))
    args = ["-source", "25", "-target", "25", "-encoding", "UTF-8", "-proc:none", "-implicit:none", "-classpath", os.pathsep.join(str(p.resolve()) for p in classpath), "-d", str(classes), *(str(p) for p in sources)]
    # javac argfile avoids Windows command-line length limits. Paths are escaped for javac, not a shell.
    argfile = ROOT / ".build" / "javac.args"
    argfile.write_text("\n".join('"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"' for value in args), encoding="utf-8")
    subprocess.run([str(javac), "-J-Duser.language=en", f"@{argfile}"], check=True, cwd=ROOT)
    output = ROOT / "dist" / "mc-manager-icon-exporter-0.1.0+26.3.jar"
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w", ZIP_DEFLATED) as jar:
        for path in sorted((classes / "local/mcmanager/icons").rglob("*.class")):
            jar.write(path, path.relative_to(classes).as_posix())
        for path in sorted((ROOT / "src/main/resources").rglob("*")):
            if path.is_file():
                jar.write(path, path.relative_to(ROOT / "src/main/resources").as_posix())
    print(json.dumps({"jar": str(output), "sha256": hashlib.sha256(output.read_bytes()).hexdigest(), "client_sha256": hashlib.sha256(client_jar.read_bytes()).hexdigest()}, indent=2))
    return output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game-dir", type=Path, required=True)
    parser.add_argument("--profile", default="26.3-Fabric 0.19.5")
    parser.add_argument("--java-home", type=Path, required=True)
    args = parser.parse_args()
    build(args.game_dir, args.profile, args.java_home)


if __name__ == "__main__":
    main()

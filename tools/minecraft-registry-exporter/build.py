"""Build the exact Minecraft 26.3 server-side registry exporter from local launcher files."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT.parent / "minecraft-icon-exporter" / "dist" / "mc-manager-registry-exporter-0.2.0+26.3.jar"


def build(game_dir: Path, profile: str, java_home: Path) -> Path:
    profile_dir = game_dir / "versions" / profile
    config = json.loads((profile_dir / f"{profile}.json").read_text(encoding="utf-8-sig"))
    game_jar = profile_dir / f"{profile}.jar"
    with ZipFile(game_jar) as jar:
        if json.loads(jar.read("version.json"))["id"] != "26.3":
            raise ValueError("The selected profile must use the exact Minecraft 26.3 game JAR")

    javac = java_home / "bin" / ("javac.exe" if os.name == "nt" else "javac")
    if not javac.is_file():
        raise ValueError(f"Java 25 JDK compiler not found: {javac}")
    compiler_version = subprocess.run([str(javac), "-version"], check=True, capture_output=True, text=True)
    if not (compiler_version.stdout + compiler_version.stderr).startswith("javac 25"):
        raise ValueError("Use the matching Java 25 JDK to build this exact-version helper")

    classpath = [game_jar]
    libraries = game_dir / "libraries"
    for library in config.get("libraries", []):
        if not isinstance(library, dict):
            continue
        artifact = library.get("downloads", {}).get("artifact", {})
        relative = artifact.get("path")
        if not relative:
            parts = library["name"].split(":")
            if len(parts) < 3:
                continue
            group, artifact_name, release = parts[:3]
            classifier = f"-{parts[3]}" if len(parts) > 3 else ""
            relative = f"{group.replace('.', '/')}/{artifact_name}/{release}/{artifact_name}-{release}{classifier}.jar"
        dependency = libraries / relative
        if dependency.is_file():
            classpath.append(dependency)

    api_candidates = list((profile_dir / "mods").glob("fabric-api-*.jar"))
    if len(api_candidates) != 1:
        raise ValueError("Keep exactly one matching Fabric API JAR in the selected profile's mods/ directory")
    api_dir = ROOT / ".build" / "api"
    api_dir.mkdir(parents=True, exist_ok=True)
    required_modules = ("fabric-api-base-", "fabric-lifecycle-events-v1-")
    found = set()
    with ZipFile(api_candidates[0]) as api:
        for name in api.namelist():
            for prefix in required_modules:
                if name.startswith(f"META-INF/jars/{prefix}") and name.endswith(".jar"):
                    extracted = api_dir / Path(name).name
                    extracted.write_bytes(api.read(name))
                    classpath.append(extracted)
                    found.add(prefix)
    if found != set(required_modules):
        raise ValueError("The local Fabric API is missing lifecycle event modules required by the exporter")

    classes = ROOT / ".build" / "classes"
    if classes.resolve().parent != (ROOT / ".build").resolve():
        raise ValueError("Refusing to clean classes outside this tool's build directory")
    if classes.exists():
        shutil.rmtree(classes)
    classes.mkdir(parents=True)
    sources = sorted((ROOT / "src/main/java").rglob("*.java"))
    args = [
        "-source", "25", "-target", "25", "-encoding", "UTF-8", "-proc:none", "-implicit:none",
        "-classpath", os.pathsep.join(str(path.resolve()) for path in classpath),
        "-d", str(classes), *(str(path) for path in sources),
    ]
    argfile = ROOT / ".build" / "javac.args"
    argfile.write_text("\n".join('"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"' for value in args), encoding="utf-8")
    subprocess.run([str(javac), "-J-Duser.language=en", f"@{argfile}"], check=True, cwd=ROOT)

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(OUTPUT, "w", ZIP_DEFLATED) as jar:
        for path in sorted(classes.rglob("*.class")):
            jar.write(path, path.relative_to(classes).as_posix())
        for path in sorted((ROOT / "src/main/resources").rglob("*")):
            if path.is_file():
                jar.write(path, path.relative_to(ROOT / "src/main/resources").as_posix())
    print(json.dumps({"jar": str(OUTPUT), "sha256": hashlib.sha256(OUTPUT.read_bytes()).hexdigest()}, indent=2))
    return OUTPUT


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game-dir", type=Path, required=True, help="Existing local Minecraft launcher game directory")
    parser.add_argument("--profile", default="26.3-Fabric 0.19.5", help="Exact installed 26.3 Fabric profile")
    parser.add_argument("--java-home", type=Path, required=True, help="Java 25 JDK directory containing bin/javac")
    args = parser.parse_args()
    build(args.game_dir, args.profile, args.java_home)


if __name__ == "__main__":
    main()

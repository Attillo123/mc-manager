"""Fetch the pinned official server for opt-in integration; never accepts EULA."""

import argparse
import hashlib
import json
import urllib.parse
import urllib.request
from pathlib import Path


def load(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        return json.load(response)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    manifest = load("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json")
    release = next(row for row in manifest["versions"] if row["id"] == "1.21.1")
    assert urllib.parse.urlsplit(release["url"]).hostname == "piston-meta.mojang.com"
    version = load(release["url"])
    server = version["downloads"]["server"]
    address = urllib.parse.urlsplit(server["url"])
    assert address.scheme == "https" and address.hostname == "piston-data.mojang.com"
    assert 0 < server["size"] < 100 << 20
    assert not args.output.exists(), "refusing to overwrite an existing JAR"
    digest = hashlib.sha1()  # Official release metadata uses SHA-1 for artifact identity.
    total = 0
    with urllib.request.urlopen(server["url"], timeout=60) as response, args.output.open("xb") as output:
        while chunk := response.read(1 << 20):
            total += len(chunk)
            assert total <= server["size"], "download exceeds declared size"
            digest.update(chunk)
            output.write(chunk)
    assert total == server["size"] and digest.hexdigest() == server["sha1"]
    print(json.dumps({"version": version["id"], "java": version["javaVersion"], "sha1": digest.hexdigest(), "bytes": total}))


if __name__ == "__main__":
    main()

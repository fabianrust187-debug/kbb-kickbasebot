#!/usr/bin/env python3
"""Build a minimal Discloud *commit* archive without local runtime data."""
import argparse
import json
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

APP_ID = "1522263294826774610"


def package(root: Path, output: Path, commit: str) -> list[str]:
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("Expected the exact 40-character Git commit SHA")
    config = root / "discloud.config"
    package_json = root / "package.json"
    if config.is_symlink() or package_json.is_symlink():
        raise ValueError("Configuration symlinks are not allowed")
    settings = dict(line.split("=", 1) for line in config.read_text().splitlines() if "=" in line)
    if settings.get("ID") != APP_ID or settings.get("TYPE") != "bot" or settings.get("MAIN") != "src/bot.js":
        raise ValueError("Discloud configuration does not target the existing KBB bot")
    release = json.loads(package_json.read_text())
    version = release.get("version")
    if not isinstance(version, str) or not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Invalid KBB package version")
    lock = root / "package-lock.json"
    if lock.is_symlink() or not lock.is_file():
        raise ValueError("Missing or unsafe dependency lockfile")
    paths = [config, package_json, lock]
    for path in sorted((root / "src").rglob("*.js")):
        relative = path.relative_to(root)
        if "data" in relative.parts or any(part.startswith(".") for part in relative.parts):
            continue
        if path.is_symlink() or not path.is_file() or root.resolve() not in path.resolve().parents:
            raise ValueError("Refusing a source path outside the project")
        paths.append(path)
    filenames = [p.relative_to(root).as_posix() for p in paths]
    if "src/bot.js" not in filenames:
        raise ValueError("Missing bot entry point")
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        for path, name in zip(paths, filenames):
            archive.write(path, name)
        archive.writestr("src/release-info.json", json.dumps({"version": version, "commit": commit}))
    return filenames + ["src/release-info.json"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path.cwd())
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--commit", required=True)
    args = parser.parse_args()
    names = package(args.root.resolve(), args.output.resolve(), args.commit)
    print(f"Packaged {len(names)} runtime files; local JSON data, .env, tests and dependencies excluded.")

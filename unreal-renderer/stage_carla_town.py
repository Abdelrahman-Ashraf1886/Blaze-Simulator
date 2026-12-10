"""Fetch the pinned CARLA Town10HD package and selected Unreal asset references."""
import argparse
import filecmp
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

TOWN = "Maps/Town10HD_Opt.umap"
ROAD_FILES = {
    *(f"Static/Road/RoadsTown10HD/SM_Town10HD_Road_{i}.uasset" for i in range(1, 5)),
    *(f"Static/RoadLine/Town10HDLaneMarkings/SM_Town10HD_LaneMarking_{i}.uasset" for i in range(1, 5)),
}
REF = re.compile(rb"/Game/Carla/[A-Za-z0-9_/. +\-]+")
LFS = re.compile(rb"version https://git-lfs.github.com/spec/v1\s+oid sha256:([a-f0-9]{64})\s+size (\d+)")
SKIP = ("Static/Car/", "Static/Pedestrians/", "Animations/", "Maps/Sublevels/Town10HD_Opt/Weathers/")


def dependencies(root, relative):
    with (root / relative).open("rb") as stream:
        header = stream.read(4 * 2**20)
    for match in REF.finditer(header):
        stem = match[0].decode().split(".", 1)[0].strip().removeprefix("/Game/Carla/")
        if stem.startswith(SKIP):
            continue
        path = Path(stem)
        if path.is_absolute() or ".." in path.parts:
            continue
        for ext in (".uasset", ".umap"):
            candidate = f"{stem}{ext}"
            if (root / candidate).is_file():
                yield candidate
                break


def fetch(root, target, available_only=False, prefixes=(), skip_prefixes=(), fetch_only=False):
    pending = {TOWN, *ROAD_FILES}
    visited = set()
    available = set()
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    while batch := sorted(pending - visited):
        visited.update(batch)
        pointers = {}
        for name in batch:
            with (root / name).open("rb") as stream:
                match = LFS.match(stream.read(256))
            if match:
                oid, size = match.groups()
                pointers[name] = (oid.decode(), int(size))
            else:
                available.add(name)
        if available_only or prefixes or skip_prefixes:
            pointers = {name: info for name, info in pointers.items()
                        if not available_only and (not prefixes or name.startswith(prefixes))
                        and not name.startswith(skip_prefixes)}
            batch = [name for name in batch if name in available or name in pointers]
        if pointers:
            need = sum(size for oid, size in pointers.values() if
                       not (root / ".git/lfs/objects" / oid[:2] / oid[2:4] / oid).is_file())
            if need >= shutil.disk_usage(root).free:
                raise RuntimeError(f"The selected CARLA packages require {need / 2**30:.1f} GiB of additional disk space")
            print(f"Fetching {len(pointers)} assets ({need / 2**20:.0f} MiB remaining)", flush=True)
            with tempfile.TemporaryDirectory(prefix="blaze-carla-lfs-") as work:
                cfg = Path(work) / "fetch.cfg"
                cfg.write_text('[lfs]\n\tfetchinclude = "' + ",".join(pointers) + '"\n', encoding="utf-8")
                subprocess.run(["git", "-C", str(root), "-c", f"include.path={cfg.as_posix()}",
                                "-c", "credential.interactive=never", "lfs", "fetch", "origin", "HEAD", "--exclude="],
                               env=env, check=True)
            for name, (oid, size) in pointers.items():
                obj = root / ".git/lfs/objects" / oid[:2] / oid[2:4] / oid
                if obj.stat().st_size != size:
                    raise RuntimeError(f"Unexpected object size: {name}")
                output = root / name
                part = output.with_suffix(output.suffix + ".incoming")
                os.link(obj, part)
                part.replace(output)
                available.add(name)
        for name in batch:
            pending.update(dependencies(root, name))
    if fetch_only:
        return
    for name in sorted(available):
        output = target / name
        output.parent.mkdir(parents=True, exist_ok=True)
        original = root / name
        if output.exists():
            if output.samefile(original) or filecmp.cmp(output, original, shallow=False):
                continue
            raise RuntimeError(f"Staged package differs from CARLA source: {output}")
        part = output.with_suffix(output.suffix + ".stage")
        part.unlink(missing_ok=True)
        try:
            os.link(original, part)
        except OSError:
            shutil.copy2(original, part)
        part.replace(output)
    print(f"Staged {len(available)} source packages in {target}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("checkout", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--available-only", action="store_true")
    parser.add_argument("--fetch-prefix", action="append", default=[])
    parser.add_argument("--skip-fetch-prefix", action="append", default=[])
    parser.add_argument("--fetch-only", action="store_true")
    args = parser.parse_args()
    fetch(args.checkout.resolve(strict=True), args.destination.resolve(), args.available_only,
          tuple(args.fetch_prefix), tuple(args.skip_fetch_prefix), args.fetch_only)

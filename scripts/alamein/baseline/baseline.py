#!/usr/bin/env python3
"""Local checks for Blaze P00. The tool never starts the simulator or edits its inputs."""

import argparse
import csv
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import struct
import subprocess
import sys
import zlib

SCHEMA = "blaze.alamein.baseline/1"
ROUTES = {
    "Engineering": ("floor_nominal_m", "Landing Door Reception Turn Passage Exhibits Hall"),
    "Portal": ("floor_z_m", "Landing Banner Gallery Passage Foyer Court Court_centerline"),
}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def identity(path):
    return {"name": path.name, "sha256": digest(path), "bytes": path.stat().st_size}


def probe(*cmd, cwd=None):
    """Read one version line, without a shell or Git's optional index writes."""
    try:
        return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              cwd=cwd, check=True, timeout=6, encoding="utf-8",
                              errors="replace").stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None


def environment(repo, overrides):
    def git(*args):
        return probe("git", "--no-optional-locks", *args, cwd=repo)

    check(repo.is_dir(), f"Missing repository folder {repo}")
    revision = git("rev-parse", "--verify", "HEAD")
    status = git("status", "--porcelain=v1", "--untracked-files=normal")
    versions = {"python": platform.python_version(), "os": platform.system(),
                "os_release": platform.release(), "cpu_arch": platform.machine(),
                "ros2": os.environ.get("ROS_DISTRO"), "px4": None,
                "ardupilot": None, "unreal": None, "rapier": None}
    for name, cmd in {
        "rustc": ("rustc", "--version"), "cargo": ("cargo", "--version"),
        "node": ("node", "--version"), "blender": ("blender", "--version"),
        "nvidia_driver": ("nvidia-smi", "--query-gpu=driver_version", "--format=csv,noheader"),
    }.items():
        output = probe(*cmd)
        versions[name] = output.splitlines()[0] if output else None
    lock = repo / "simulation-engine/Cargo.lock"
    if lock.is_file():
        versions["rapier"] = re.findall(
            r'^name = "(rapier3d(?:-f64)?)"\s+version = "([^"]+)"',
            lock.read_text(encoding="utf-8"), re.M) or None
    locks = {str(p.relative_to(repo)): digest(p) for p in (lock, repo / "package-lock.json")
             if p.is_file()}
    return {"git": {"revision": revision, "branch": git("symbolic-ref", "--short", "HEAD"),
                    "dirty": bool(status) if status is not None else None},
            "versions": versions, "declared_versions": overrides, "lockfiles_sha256": locks,
            "tool_sha256": digest(Path(__file__))}


# Versions the repository names for tools that may not be on this machine:
# (label, pinned version as written, file that states it).
PINS = {
    "unreal": ("5.9", "5.9", "unreal-renderer/BlazeUnreal.uproject"),
    "blender": ("4.3.2", "Blender 4.3.2", "documentation/alamein/lighting-pass.md"),
    "px4": ("v1.16.0", "v1.16.0", "documentation/alamein/px4-square.md"),
    "arducopter": ("4.7.3 (d9c5097c)", "d9c5097c", "documentation/alamein/gps-cold-start.md"),
    "betaflight": ("2025.12.2", "2025.12.2", "documentation/alamein/firmware-support.md"),
    "inav": ("9.0.1", "9.0.1", "documentation/alamein/firmware-support.md"),
    "esp_idf": ("5.4.2", "5.4.2", "documentation/alamein/firmware-support.md"),
}


def manifest(repo, overrides):
    """A00.1. Every component is present, pinned-elsewhere or absent on this machine.
    None of these states is a test result."""
    record = environment(repo, overrides)
    versions = record["versions"]
    gpu = probe("nvidia-smi", "--query-gpu=name,driver_version", "--format=csv,noheader")
    found = {
        "rustc": versions["rustc"], "cargo": versions["cargo"], "node": versions["node"],
        "python": versions["python"], "os": f"{versions['os']} {versions['os_release']} {versions['cpu_arch']}",
        "rapier": " ".join("=".join(pair) for pair in versions["rapier"] or []) or None,
        "gpu": gpu, "blender": versions["blender"], "ros2": versions["ros2"],
        "unreal": None, "px4": None, "arducopter": None, "betaflight": None, "inav": None,
        "esp_idf": probe("idf.py", "--version"),
    }
    components = {}
    for name, detected in found.items():
        entry = {"status": "present" if detected else "absent", "detected": detected}
        if name in PINS:
            version, text, source = PINS[name]
            path = repo / source
            if path.is_file() and text in path.read_text(encoding="utf-8"):
                entry.update(pinned=version, pinned_in=source)
                if not detected:
                    entry["status"] = "pinned-elsewhere"
        components[name] = entry
    return {"git": record["git"], "components": components,
            "lockfiles_sha256": record["lockfiles_sha256"], "tool_sha256": record["tool_sha256"]}


def finite(value):
    return type(value) in (float, int) and math.isfinite(value)


def vector(values, where):
    check(isinstance(values, list) and len(values) == 3 and all(map(finite, values)),
          f"{where}: expected 3 finite numbers")
    return values


def check_png(path, dimensions):
    """V8 exports non-interlaced 8-bit RGB PNGs. Check CRCs and scanline sizes too."""
    data = path.read_bytes()
    check(data.startswith(b"\x89PNG\r\n\x1a\n"), f"{path.name}: invalid PNG signature")
    offset, size, compressed = 8, None, bytearray()
    while offset + 12 <= len(data):
        length, chunk = struct.unpack_from(">I4s", data, offset)
        end = offset + 8 + length
        check(end + 4 <= len(data), f"{path.name}: truncated PNG chunk")
        payload = data[offset + 8:end]
        check(zlib.crc32(chunk + payload) == struct.unpack_from(">I", data, end)[0],
              f"{path.name}: bad PNG CRC")
        if chunk == b"IHDR":
            check(offset == 8 and length == 13, f"{path.name}: invalid PNG header")
            w, h, depth, color, comp, filt, interlace = struct.unpack(">IIBBBBB", payload)
            check([w, h] == dimensions and 0 < w * h <= 16_777_216,
                  f"{path.name}: dimensions differ from materials.json or exceed 16 MP")
            check((depth, color, comp, filt, interlace) == (8, 2, 0, 0, 0),
                  f"{path.name}: expected non-interlaced RGB8")
            stride = 1 + 3 * w
            size = stride * h
        elif chunk == b"IDAT":
            compressed.extend(payload)
        elif chunk == b"IEND":
            check(size and not length and end + 4 == len(data), f"{path.name}: invalid PNG end")
            inflater = zlib.decompressobj()
            try:
                raw = inflater.decompress(compressed, size + 1)
            except zlib.error as exc:
                raise ValueError(f"{path.name}: corrupt image data") from exc
            check(inflater.eof and not inflater.unused_data and len(raw) == size
                  and max(raw[::stride]) <= 4, f"{path.name}: invalid PNG scanlines")
            return
        offset = end + 4
    raise ValueError(f"{path.name}: incomplete PNG")


def check_shape(shape):
    sid = shape["id"]
    check(isinstance(sid, str) and sid.strip(), "Empty collider ID")
    center = vector(shape["center"], sid)
    if shape["type"] == "box":
        w, d, h = vector(shape["size"], sid)
        check(min(w, d, h) > 0 and finite(shape["yaw"]), f"{sid}: invalid box")
        c, s = math.cos(shape["yaw"]), math.sin(shape["yaw"])
        half = (w / 2, d / 2)
        reach = math.hypot(*half)
    else:
        check(shape["type"] == "cylinder", f"{sid}: unsupported shape")
        reach, h = shape["radius"], shape["height"]
        check(all(finite(v) and v > 0 for v in (reach, h)), f"{sid}: invalid cylinder")
        half, c, s = None, None, None
    a, b, z = center
    return sid, a, b, z - h/2, z + h/2, reach, half, c, s


def corridor(name, data, shapes):
    """Same V8 clearance cylinder and centerline floor probe as Checks/verify.py."""
    floor_column, expected = ROUTES[name]
    rows = csv.reader(data.splitlines())
    check(next(rows, []) == ["point", "east_m", "north_m", floor_column, "yaw_rad"],
          f"{name}: wrong headers")
    points, labels = [], []
    for row in rows:
        check(len(row) == 5, f"{name}: wrong column count")
        values = [float(field) for field in row[1:]]
        check(all(map(finite, values)), f"{name}: non-finite route coordinate")
        labels.append(row[0])
        points.append(values[:3])
    check(labels == expected.split(), f"{name}: missing or reordered waypoint")
    samples = 0
    for i, (start, stop) in enumerate(zip(points, points[1:])):
        segments = math.ceil(math.dist(start, stop) / .05)
        check(0 < segments <= 20_000, f"{name}: repeated waypoint or segment over 1 km")
        for step in range(segments + 1):
            x, y, z = (a + (b - a) * step / segments for a, b in zip(start, stop))
            samples += 1
            support = False
            for sid, a, b, low, high, reach, half, c, s in shapes:
                dx, dy = x - a, y - b
                if abs(dx) > reach + .626 or abs(dy) > reach + .626:
                    continue
                if half is None:
                    gap = math.hypot(dx, dy) - reach
                else:
                    gap = math.hypot(max(0, abs(dx*c + dy*s) - half[0]),
                                     max(0, abs(dy*c - dx*s) - half[1]))
                if low < z + 2 and high > z + .02 and gap < .626:
                    raise ValueError(f"{name} after {labels[i]} sample {samples} hits {sid}")
                if low < z + .005 and high > z - .04 and gap < .001:
                    support = True
            check(support, f"{name} after {labels[i]} sample {samples}: missing floor")
    return {"waypoints": labels, "samples": samples}


def preflight(kit):
    """Read only declared V8 assets. Never execute or import scripts in the supplied kit."""
    base = kit.resolve()
    hashes = {}

    def asset(relative):
        path = (base / relative).resolve()
        check(base in path.parents and path.is_file(), f"Missing or external asset {relative}")
        hashes[relative] = digest(path)
        return path

    def load(relative):
        return json.loads(asset(relative).read_text(encoding="utf-8"))

    parts, materials = load("Unreal/parts.json"), load("Unreal/materials.json")
    colliders = load("Blaze/alamein-colliders.json")
    for mat in materials.values():
        png = mat["png"]
        check(Path(png).name == png and png.endswith(".png"), f"Invalid filename {png}")
        check_png(asset("Unreal/Textures/" + png), mat["dimensions"])
    names, slots, triangles = set(), set(), 0
    for part in parts:
        name = part["name"]
        check(name and Path(name).name == name and name not in names, f"Invalid or duplicate {name}")
        names.add(name)
        bounds = [vector(part[key], name) for key in ("min_m", "max_m")]
        check(all(a <= b for a, b in zip(*bounds)), f"{name}: invalid bounds")
        pivot = vector(part["pivot_m"], name)
        ue = vector(part["unreal_pivot_cm"], name)
        check(all(abs(a*s - b) <= .001 for a, b, s in zip(pivot, ue, [100, -100, 100])),
              f"{name}: incorrect UE pivot")
        obj = asset(f"Unreal/Geometry/{name}.obj")
        mtl = asset(f"Unreal/Geometry/{name}.mtl")
        faces, used = 0, set()
        with obj.open(encoding="utf-8") as stream:
            for line in stream:
                if line.startswith("f "):
                    check(len(line.split()) == 4, f"{name}: non-triangular face")
                    faces += 1
                elif line.startswith("usemtl "):
                    used.add(line.split(maxsplit=1)[1].strip())
        check(faces > 0 and faces == part["triangles"], f"{name}: triangle count mismatch")
        check(used == set(part["slots"]), f"{name}: material slots differ from mesh")
        mtl_text = mtl.read_text(encoding="utf-8")
        maps = {}
        current = None
        for line in mtl_text.splitlines():
            if line.startswith("newmtl "):
                current = line[7:].strip()
            elif line.startswith("map_Kd "):
                check(current and current not in maps, f"{name}: missing or duplicate material")
                maps[current] = line[7:].strip()
        check(maps == {slot: "../Textures/" + materials[slot]["png"] for slot in used},
              f"{name}: material texture references differ")
        triangles += faces
        slots.update(used)
    check(slots == set(materials), "Unused or missing material")
    shapes = [check_shape(shape) for shape in colliders]
    check(len({s[0] for s in shapes}) == len(shapes), "Duplicate collider ID")
    boxes = sum(s["type"] == "box" for s in colliders)
    counts = {"parts": len(parts), "triangles": triangles, "textures": len(materials),
              "colliders": len(shapes), "boxes": boxes, "cylinders": len(shapes) - boxes}
    check(len({m["png"] for m in materials.values()}) == 163, "Expected 163 unique textures")
    check(tuple(counts.values()) == (45, 357346, 163, 1240, 1075, 165), f"Unexpected V8 counts {counts}")
    routes = {name: corridor(name, asset(f"Checks/{name}_route.csv").read_text(encoding="utf-8-sig"),
                             shapes) for name in ROUTES}
    manifest = json.dumps(hashes, sort_keys=True, separators=(",", ":")).encode()
    return {"scope": "V8 static asset preflight", "counts": counts, "routes": routes,
            "world_sha256": hashlib.sha256(manifest).hexdigest(), "file_sha256": hashes}


def trace(path):
    """Accept one sampled scenario.run response or a tick-indexed numeric CSV."""
    if path.suffix.lower() == ".json":
        document = json.loads(path.read_text(encoding="utf-8-sig"))
        check(isinstance(document, dict) and document.get("ok", True) is True,
              f"{path.name}: expected one successful scenario.run response")
        result = document.get("result", document)
        channels, samples = result["channels"], result["samples"]
        ticks, rows = samples["steps"], samples["rows"]
    else:
        with path.open(encoding="utf-8-sig", newline="") as stream:
            reader = csv.reader(stream)
            header = next(reader, [])
            check(header and header[0] == "tick", f"{path.name}: first column must be tick")
            channels, ticks, rows = header[1:], [], []
            for row in reader:
                check(len(row) == len(header), f"{path.name}: wrong number of columns")
                ticks.append(int(row[0]))
                rows.append([None if value == "" else float(value) for value in row[1:]])
    check(isinstance(channels, list) and channels and all(isinstance(c, str) and c.strip()
          for c in channels) and len(set(channels)) == len(channels), f"{path.name}: invalid channels")
    check(isinstance(ticks, list) and isinstance(rows, list) and ticks and len(ticks) == len(rows),
          f"{path.name}: empty trace or missing rows")
    previous = -1
    for tick, row in zip(ticks, rows):
        check(type(tick) is int and tick > previous, f"{path.name}: invalid or unordered tick {tick}")
        previous = tick
        check(isinstance(row, list) and len(row) == len(channels)
              and any(v is not None for v in row) and all(v is None or finite(v) for v in row),
              f"{path.name}: invalid row at tick {tick}")
    return channels, list(zip(ticks, rows))


def compare(before, after, atol=0.0):
    check(finite(atol) and atol >= 0, "Invalid absolute tolerance")
    check(not before.samefile(after), "Supply two distinct trace files")
    channels, left = trace(before)
    cols, right = trace(after)
    check(channels == cols, "Trace channel names or order differ")
    error = None
    for index in range(max(len(left), len(right))):
        tick_a, a = left[index] if index < len(left) else (None, None)
        tick_b, b = right[index] if index < len(right) else (None, None)
        if tick_a != tick_b:
            error = {"channel": "tick", "before": tick_a, "after": tick_b,
                     "tick": min(t for t in (tick_a, tick_b) if t is not None)}
            break
        for name, x, y in zip(channels, a, b):
            if x != y and (x is None or y is None or abs(x - y) > atol):
                error = {"tick": tick_a, "channel": name, "before": x, "after": y}
                break
        if error is not None:
            break
    return {"before": identity(before), "after": identity(after),
            "samples": [len(left), len(right)], "atol": atol, "first_divergence": error,
            "matching_sample_prefix": len(left) if error is None else index}


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    kit = commands.add_parser("preflight", help="Check an extracted V8 kit and record file identities")
    kit.add_argument("kit", type=Path, help="Folder containing Blaze, Checks and Unreal")
    kit.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[3])
    kit.add_argument("--vehicle", type=Path, help="Hash an explicit vehicle definition")
    kit.add_argument("--evidence", type=Path, action="append", default=[], help="Repeat for each log")
    kit.add_argument("--declare", action="append", default=[], metavar="KEY=VALUE",
                     help="Manual version declarations, e.g. unreal=5.9")
    listing = commands.add_parser("manifest", help="Record tool versions and pins for this checkout")
    listing.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[3])
    diff = commands.add_parser("compare", help="Locate the first divergence in two saved traces")
    diff.add_argument("before", type=Path)
    diff.add_argument("after", type=Path)
    diff.add_argument("--atol", default=0.0, type=float)
    diff.add_argument("--synthetic", action="store_true", help="Label generated test inputs")
    diff.add_argument("--commands", type=Path, help="Hash the command file supplied to both runs")
    args = parser.parse_args()
    result = {"schema": SCHEMA, "operation": args.command, "engine_executed": False}
    try:
        if args.command == "preflight":
            declarations = {}
            for entry in args.declare:
                key, _, value = entry.partition("=")
                check(key and value and key not in declarations, f"Invalid declaration {entry}")
                declarations[key] = value
            result["world"] = preflight(args.kit)
            result["environment"] = environment(args.repo, declarations)
            result["vehicle"] = identity(args.vehicle) if args.vehicle else None
            result["evidence"] = [identity(p) for p in args.evidence]
            result["status"] = "static_assets_passed"
        elif args.command == "manifest":
            result.update(manifest(args.repo, {}))
            result["status"] = "recorded"
        else:
            result["source"] = "synthetic" if args.synthetic else "provided_unverified"
            result["commands"] = identity(args.commands) if args.commands else None
            result.update(compare(args.before, args.after, args.atol))
            result["status"] = "different" if result["first_divergence"] else "equal"
    except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError) as exc:
        result.update(status="invalid", error=str(exc))
    print(json.dumps(result, sort_keys=True, indent=2, allow_nan=False))
    return {"invalid": 2, "different": 1}.get(result["status"], 0)


if __name__ == "__main__":
    sys.exit(run())

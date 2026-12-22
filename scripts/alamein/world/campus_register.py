"""Alamein V8 building register validation and collider coverage audit."""

import argparse
import csv
import io
import json
import math
from pathlib import Path

SCHEMA = "blaze.building-register/1"
WORLD = "alamein"
REVISION = "v8"
BUILDING_IDS = (
    "B1", "LOG", "A1", "A2", "A4", "F", "AI", "M", "G",
    "W1", "W2", "D1", "D2", "D3", "D4", "H", "S1", "S2", "S3",
    "N1", "N2", "S4", "E1", "E2", "E3", "E4", "E5", "Y",
)
ROOT_KEYS = {"schema", "world", "revision", "buildings", "areas"}
BUILDING_KEYS = {
    "id", "use", "zones", "interior", "state",
    "confidence", "sources", "last_reviewed", "note",
}
AREA_KEYS = {"zone", "kind", "note"}
INTERIORS = {"none", "claimed-connected", "route"}
STATES = {"built", "construction", "unconfirmed"}
CONFIDENCES = {"v8-assumption", "user-described"}
AREA_KINDS = {"site", "unconfirmed-structure", "transport"}

WORLD_DIR = Path(__file__).resolve().parent
REPO_ROOT = WORLD_DIR.parents[2]
DEFAULT_REGISTER = WORLD_DIR / "register.json"
DEFAULT_COLLIDERS = REPO_ROOT / "src" / "domain" / "alamein-colliders.json"

TABLE_COLS = (
    ("id", "id", False),
    ("state", "state", False),
    ("interior", "interior", False),
    ("confidence", "confidence", False),
    ("collider_count", "colliders", True),
    ("bottom_m", "bottom_m", True),
    ("top_m", "top_m", True),
    ("min_east_m", "min_e", True),
    ("max_east_m", "max_e", True),
    ("min_north_m", "min_n", True),
    ("max_north_m", "max_n", True),
    ("center_east_m", "ctr_e", True),
    ("center_north_m", "ctr_n", True),
    ("distance_from_b1_m", "dist_b1_m", True),
)
CSV_COLS = (
    "id", "use", "state", "interior", "confidence", "zones",
    "collider_count", "bottom_m", "top_m",
    "min_east_m", "max_east_m", "min_north_m", "max_north_m",
    "center_east_m", "center_north_m", "distance_from_b1_m",
)


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def _finite(value, name):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number")
    return float(value)


def _positive(value, name):
    number = _finite(value, name)
    if number <= 0:
        raise ValueError(f"{name} must be positive")
    return number


def _nonempty_str(value, name):
    if not isinstance(value, str) or not value.strip() or not value.isprintable():
        raise ValueError(f"{name} must be a non-empty printable string")
    return value


def _vector(values, length, name):
    if not isinstance(values, list) or len(values) != length:
        raise ValueError(f"{name} must have {length} numbers")
    return [_finite(v, name) for v in values]


def validate_register(register):
    if not isinstance(register, dict) or register.keys() != ROOT_KEYS:
        raise ValueError("register keys do not match schema")
    if register["schema"] != SCHEMA:
        raise ValueError(f"unsupported register schema {register['schema']!r}")
    if register["world"] != WORLD:
        raise ValueError(f"unsupported world {register['world']!r}")
    if register["revision"] != REVISION:
        raise ValueError(f"unsupported revision {register['revision']!r}")

    buildings = register["buildings"]
    areas = register["areas"]
    if not isinstance(buildings, list) or not isinstance(areas, list):
        raise ValueError("buildings and areas must be lists")

    seen_ids = set()
    ordered_ids = []
    seen_zones = set()

    for entry in buildings:
        if not isinstance(entry, dict) or entry.keys() != BUILDING_KEYS:
            raise ValueError("building keys do not match schema")
        bid = _nonempty_str(entry["id"], "id")
        if bid in seen_ids:
            raise ValueError(f"duplicate building id {bid!r}")
        seen_ids.add(bid)
        ordered_ids.append(bid)

        if entry["use"] is not None:
            _nonempty_str(entry["use"], f"{bid}.use")
        if not isinstance(entry["zones"], list):
            raise ValueError(f"{bid}.zones must be a list")
        for zone in entry["zones"]:
            _nonempty_str(zone, f"{bid}.zones")
            if zone in seen_zones:
                raise ValueError(f"duplicate zone {zone!r}")
            seen_zones.add(zone)
        if entry["interior"] not in INTERIORS:
            raise ValueError(f"{bid}.interior invalid: {entry['interior']!r}")
        if entry["state"] not in STATES:
            raise ValueError(f"{bid}.state invalid: {entry['state']!r}")
        if entry["confidence"] not in CONFIDENCES:
            raise ValueError(f"{bid}.confidence invalid: {entry['confidence']!r}")
        if not isinstance(entry["sources"], list):
            raise ValueError(f"{bid}.sources must be a list")
        for src in entry["sources"]:
            _nonempty_str(src, f"{bid}.sources")
        if entry["last_reviewed"] is not None:
            _nonempty_str(entry["last_reviewed"], f"{bid}.last_reviewed")
        _nonempty_str(entry["note"], f"{bid}.note")

    if tuple(ordered_ids) != BUILDING_IDS:
        raise ValueError(
            f"buildings must match the exact 28 ids in order (got {len(ordered_ids)})"
        )

    for area in areas:
        if not isinstance(area, dict) or area.keys() != AREA_KEYS:
            raise ValueError("area keys do not match schema")
        zone = _nonempty_str(area["zone"], "area.zone")
        if zone in seen_zones:
            raise ValueError(f"duplicate zone {zone!r}")
        seen_zones.add(zone)
        if area["kind"] not in AREA_KINDS:
            raise ValueError(f"area {zone!r} kind invalid: {area['kind']!r}")
        _nonempty_str(area["note"], f"area {zone!r} note")

    return register


def load_register(path):
    path = Path(path)
    if path.stat().st_size > 1024 * 1024:
        raise ValueError(f"{path} exceeds 1 MiB")
    data = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)
    return validate_register(data)


def load_colliders(path):
    path = Path(path)
    if path.stat().st_size > 16 * 1024 * 1024:
        raise ValueError(f"{path} exceeds 16 MiB")
    data = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)
    if not isinstance(data, list):
        raise ValueError("colliders must be a JSON list")
    return data


def _collider_bounds(collider):
    if not isinstance(collider, dict):
        raise ValueError("collider entry must be an object")
    cx, cy, cz = _vector(collider.get("center"), 3, "center")
    ctype = collider.get("type")
    if ctype == "box":
        sx, sy, sz = _vector(collider.get("size"), 3, "size")
        if sx <= 0 or sy <= 0 or sz <= 0:
            raise ValueError("box size components must be positive")
        yaw = _finite(collider.get("yaw"), "yaw")
        hx, hy, hz = sx / 2.0, sy / 2.0, sz / 2.0
        cos_y, sin_y = math.cos(yaw), math.sin(yaw)
        corners = (
            (cx + dx * cos_y - dy * sin_y, cy + dx * sin_y + dy * cos_y)
            for dx in (-hx, hx)
            for dy in (-hy, hy)
        )
        xs, ys = zip(*corners)
        return (min(xs), max(xs), min(ys), max(ys), cz - hz, cz + hz)
    if ctype == "cylinder":
        radius = _positive(collider.get("radius"), "radius")
        hh = _positive(collider.get("height"), "height") / 2.0
        return (cx - radius, cx + radius, cy - radius, cy + radius, cz - hh, cz + hh)
    raise ValueError(f"unsupported collider type {ctype!r}")


def audit(register, colliders):
    validate_register(register)
    if not isinstance(colliders, list):
        raise ValueError("colliders must be a list")

    by_zone = {}
    for collider in colliders:
        if not isinstance(collider, dict):
            raise ValueError("collider entry must be an object")
        zone = _nonempty_str(collider.get("zone"), "collider.zone")
        by_zone.setdefault(zone, []).append(collider)

    registered_zones = {
        zone
        for entry in register["buildings"]
        for zone in entry["zones"]
    } | {area["zone"] for area in register["areas"]}

    missing = sorted(set(by_zone) - registered_zones)
    if missing:
        raise ValueError(f"collider zones missing from register: {missing}")
    unused = sorted(registered_zones - set(by_zone))
    if unused:
        raise ValueError(f"registered zones have no colliders: {unused}")

    rows = []
    for entry in register["buildings"]:
        items = [c for zone in entry["zones"] for c in by_zone[zone]]
        if items:
            bounds = [_collider_bounds(c) for c in items]
            min_e = min(b[0] for b in bounds)
            max_e = max(b[1] for b in bounds)
            min_n = min(b[2] for b in bounds)
            max_n = max(b[3] for b in bounds)
            bottom_m = min(b[4] for b in bounds)
            top_m = max(b[5] for b in bounds)
            ctr_e = (min_e + max_e) / 2.0
            ctr_n = (min_n + max_n) / 2.0
        else:
            min_e = max_e = min_n = max_n = None
            bottom_m = top_m = ctr_e = ctr_n = None
        rows.append({
            "id": entry["id"],
            "use": entry["use"],
            "state": entry["state"],
            "interior": entry["interior"],
            "confidence": entry["confidence"],
            "zones": list(entry["zones"]),
            "collider_count": len(items),
            "bottom_m": bottom_m,
            "top_m": top_m,
            "min_east_m": min_e,
            "max_east_m": max_e,
            "min_north_m": min_n,
            "max_north_m": max_n,
            "center_east_m": ctr_e,
            "center_north_m": ctr_n,
            "distance_from_b1_m": None,
        })

    b1 = next(row for row in rows if row["id"] == "B1")
    b1_e, b1_n = b1["center_east_m"], b1["center_north_m"]
    for row in rows:
        if b1_e is not None and row["center_east_m"] is not None:
            row["distance_from_b1_m"] = math.hypot(
                row["center_east_m"] - b1_e,
                row["center_north_m"] - b1_n,
            )
    return rows


def _fmt_cell(value, csv_mode=False):
    if value is None:
        return "" if csv_mode else "-"
    if type(value) is float:
        return f"{value:.3f}" if csv_mode else f"{value:.2f}"
    if isinstance(value, list):
        return ";".join(value)
    return str(value)


def format_table(rows):
    grid = [[header for _, header, _ in TABLE_COLS]]
    for row in rows:
        grid.append([_fmt_cell(row[key]) for key, _, _ in TABLE_COLS])
    widths = [max(len(line[i]) for line in grid) for i in range(len(TABLE_COLS))]
    lines = []
    for line in grid:
        parts = [
            f"{cell:>{widths[i]}}" if TABLE_COLS[i][2] else f"{cell:<{widths[i]}}"
            for i, cell in enumerate(line)
        ]
        lines.append("  ".join(parts))
    return "\n".join(lines)


def format_csv(rows):
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(CSV_COLS)
    for row in rows:
        writer.writerow([_fmt_cell(row[col], csv_mode=True) for col in CSV_COLS])
    return buf.getvalue().rstrip("\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", action="store_true", help="Output CSV instead of aligned table")
    parser.add_argument("--register", type=Path, default=DEFAULT_REGISTER, help="Path to register JSON")
    parser.add_argument("--colliders", type=Path, default=DEFAULT_COLLIDERS, help="Path to colliders JSON")
    args = parser.parse_args()
    try:
        register = load_register(args.register)
        colliders = load_colliders(args.colliders)
        rows = audit(register, colliders)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print(format_csv(rows) if args.csv else format_table(rows))


if __name__ == "__main__":
    main()

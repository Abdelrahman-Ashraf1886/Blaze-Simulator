"""Create or check an offline P09 manifest for the V8 collision preview.

IDs refer to centred collision proxies. No authored mesh or material is inferred.
The migration table describes this exact export. The world and collider hashes
ignore legacy names and input order. Moving or resizing a proxy changes its ID.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[3] / "src/domain/alamein-colliders.json"
SCHEMA = "blaze.alamein.collision-preview/1"


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(value):
    return hashlib.sha256(canonical(value).encode("ascii")).hexdigest()


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def load(path):
    if path.stat().st_size > 8 * 1024 * 1024:
        raise ValueError(f"{path} exceeds 8 MiB")
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)


# Match the obstacle bounds and 64-character ID limit in electron/ipc/schemas.ts.
def number(value, positive=False, limit=1000):
    if type(value) not in (int, float) or not -limit <= value <= limit or (positive and value <= 0):
        raise ValueError(f"invalid dimension, position or angle {value!r}")
    # Canonicalize equivalent 1, 1.0 and signed zeros before hashing.
    return float(value) if value else 0.0


def xyz(values, positive=False):
    if not isinstance(values, list) or len(values) != 3:
        raise ValueError("expected three coordinates")
    return [number(v, positive) for v in values]


def proxy(row):
    common = {"id", "zone", "kind", "type", "center"}
    if not isinstance(row, dict) or not common <= row.keys():
        raise ValueError("missing V8 collider fields")
    for key in ("id", "zone", "kind"):
        label = row[key]
        if not isinstance(label, str) or not label.isprintable() or not label.strip():
            raise ValueError(f"invalid {key}")
    if len(row["id"]) > 64:
        raise ValueError("legacy ID exceeds 64 characters")
    if row["type"] == "box" and row.keys() == common | {"size", "yaw"}:
        shape = {"type": "box", "size_m": xyz(row["size"], positive=True)}
        yaw = number(row["yaw"], limit=math.tau)
    elif row["type"] == "cylinder" and row.keys() == common | {"height", "radius"}:
        shape = {"type": "cylinder", "height_m": number(row["height"], True),
                 "radius_m": number(row["radius"], True)}
        yaw = 0.0
    else:
        raise ValueError("unsupported V8 collider shape or fields")
    pose = {"pivot_m": xyz(row["center"]), "yaw_rad": yaw}
    return shape, pose


def manifest(rows):
    if not isinstance(rows, list) or not 1 <= len(rows) <= 2048:
        raise ValueError("expected 1 to 2048 Alamein colliders")
    assets, migration, entities = {}, {}, {}
    for index, row in enumerate(rows):
        try:
            shape, pose = proxy(row)
        except ValueError as exc:
            raise ValueError(f"collider {index}: {exc}") from exc
        legacy = row["id"]
        if legacy in migration:
            raise ValueError(f"duplicate legacy ID {legacy}")
        asset_id = digest(shape)
        identity = digest({"asset_id": asset_id, **pose})
        entity_id = digest({"world_id": "alamein", "collider_id": identity})
        if entity_id in entities:
            raise ValueError(f"{legacy}: duplicate placed collider")
        assets[asset_id] = shape
        entities[entity_id] = {
            "entity_id": entity_id, "asset_id": asset_id, "collider_id": identity,
            "class": row["kind"], "zone": row["zone"], **pose,
        }
        migration[legacy] = entity_id

    ordered = [entities[key] for key in sorted(entities)]
    world = {
        "schema": SCHEMA, "world_id": "alamein", "geometry_version": "V8",
        "assets_hash": None, "material_version": None,
        "frame": "map_enu", "units": "m", "axes": ["east", "north", "up"],
        "origin": {"estimated_latitude_deg": 30.828385, "estimated_longitude_deg": 28.880146,
                   "altitude_amsl_m": None},
        "pivot": "primitive_center", "scale": [1, 1, 1],
        "unreal": {"units": "cm", "axis_factors": [100, -100, 100], "yaw_factor": -1},
        "colliders_hash": digest([e["collider_id"] for e in ordered]),
        "collision_assets": assets, "entities": ordered,
    }
    return {**world, "world_hash": digest(world), "legacy_to_entity": migration}


def verify(expected, actual):
    """Check every field against a fresh build, including the untrusted digest fields."""
    if not isinstance(actual, dict) or actual.keys() != expected.keys():
        raise ValueError("manifest fields differ")
    for key, value in expected.items():
        if canonical(value) != canonical(actual[key]):
            raise ValueError(f"{key} mismatch")


def verify_flight(document, model):
    """Compare the geometry actually sent to the physics sidecar, in ENU metres."""
    if not isinstance(model, dict) or model.get("twinWorldId") != document["world_id"]:
        raise ValueError("flight model world mismatch")
    start = model.get("flightStart")
    environment = start.get("environment") if isinstance(start, dict) else None
    if (not isinstance(environment, dict) or environment.get("terrain") is not None
            or not isinstance(environment.get("ground"), dict)):
        raise ValueError("expected an Alamein flight environment with flat ground")
    obstacles = environment.get("obstacles")
    ids = document["legacy_to_entity"]
    if not isinstance(obstacles, list) or len(obstacles) != len(ids):
        raise ValueError("flight obstacle count mismatch")
    lookup = {e["entity_id"]: e for e in document["entities"]}
    legacy_names = {entity_id: legacy for legacy, entity_id in ids.items()}
    seen = set()
    for obstacle in obstacles:
        raw = obstacle.get("id") if isinstance(obstacle, dict) else None
        entity_id = (ids.get(raw) or (raw if raw in lookup else None)) if isinstance(raw, str) else None
        if entity_id is None or entity_id in seen:
            label = legacy_names[entity_id] if entity_id is not None else raw
            raise ValueError(f"unknown or repeated flight obstacle {label!r}")
        seen.add(entity_id)
        name = legacy_names[entity_id]
        entity = lookup[entity_id]
        shape = document["collision_assets"][entity["asset_id"]]
        if obstacle.get("type") != shape["type"]:
            raise ValueError(f"{name} shape mismatch")
        half = entity["yaw_rad"] / 2
        rotation = [0, 0, math.sin(half), math.cos(half)]
        fields = {"center": entity["pivot_m"], "quaternion": rotation}
        if shape["type"] == "box":
            fields["halfExtents"] = [v / 2 for v in shape["size_m"]]
        else:
            fields.update(radius=shape["radius_m"], height=shape["height_m"])
        for field, reference in fields.items():
            actual = obstacle.get(field)
            if not isinstance(reference, list):
                reference, actual = [reference], [actual]
            if not isinstance(actual, list) or len(reference) != len(actual):
                raise ValueError(f"{name} invalid {field}")
            # q and -q represent the same rotation. The tolerance covers roundoff
            # from the desktop's centre -> base -> centre arithmetic, not survey error.
            values = [number(v) for v in actual]
            signs = (1, -1) if field == "quaternion" else (1,)
            if not any(all(abs(a - sign * b) <= 1e-9 for a, b in zip(values, reference)) for sign in signs):
                raise ValueError(f"{name} {field} mismatch")


def registered():
    # V8 stays reproducible, including the old display aircraft. Only the
    # active level takes the registered wing and its new content identity.
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "world"))
    from campus_mesh import load_revision
    rows, ids = load_revision()
    doc = manifest(rows)
    if ids != [doc["legacy_to_entity"][r["id"]] for r in rows]:
        raise ValueError("Registered collider identity mismatch")
    return rows, doc


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("create", "check", "ids"))
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--colliders", type=Path, default=SOURCE)
    parser.add_argument("--registered", action="store_true", help="Use the active campus including the exhibit correction")
    parser.add_argument("--flight-model", type=Path, help="Check the obstacles in a Blaze Alamein flight export")
    args = parser.parse_args()
    if args.flight_model and args.action != "check":
        parser.error("--flight-model requires check")
    try:
        if args.registered:
            if args.colliders != SOURCE:
                parser.error("--registered expects the pinned baseline")
            rows, document = registered()
        else:
            rows = load(args.colliders)
            document = manifest(rows)
        entities = document["entities"]
        boxes = sum(document["collision_assets"][e["asset_id"]]["type"] == "box" for e in entities)
        if (len(entities), boxes) != (1240, 1075):
            raise ValueError("V8 requires 1,075 boxes and 165 cylinders")
        if args.action == "create":
            with args.manifest.open("x", encoding="ascii", newline="\n") as stream:
                stream.write(canonical(document) + "\n")
        elif args.action == "ids":
            entity_ids = [document["legacy_to_entity"][row["id"]] for row in rows]
            with args.manifest.open("x", encoding="ascii", newline="\n") as stream:
                stream.write(json.dumps(entity_ids, indent=0) + "\n")
        else:
            verify(document, load(args.manifest))
            if args.flight_model:
                try:
                    verify_flight(document, load(args.flight_model))
                except (ValueError, OverflowError) as exc:
                    raise ValueError(f"{args.flight_model}: {exc}") from exc
                print(f"Verified {len(entities)} flight obstacles in {args.flight_model}")
    except (OSError, ValueError, OverflowError, RecursionError) as exc:
        parser.error(f"{args.manifest} vs {args.colliders}: {exc}")
    print(f"V8 collision preview only - {len(entities)} entities - {len(document['collision_assets'])} shapes")
    print(f"colliders_hash {document['colliders_hash']}\nworld_hash {document['world_hash']}")


if __name__ == "__main__":
    main()

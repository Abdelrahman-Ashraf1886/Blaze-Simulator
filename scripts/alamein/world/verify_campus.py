"""Validate staging before touching an Unreal level. Uses only Python stdlib."""

from hashlib import sha256
import json
import math
from pathlib import Path

from campus import create
from campus_mesh import RECIPES, ANGLE, IDS, PALETTE, REVISION, ROOT, SOURCE, digest, pose, REGISTRATION

DEFAULT = ROOT / "unreal-renderer/Intermediate/Alamein"


def ue_location(enu):
    x, y, z = enu
    return (100 * x, -100 * y, 100 * z)


def check_bounds(record, low_cm, high_cm):
    # Bounds in imported mesh coordinates, before the actor transform.
    for i, (lo, hi) in enumerate(record["bounds"]):
        expected = (lo * 100, hi * 100) if i != 1 else (-hi * 100, -lo * 100)
        actual = (low_cm[i], high_cm[i])
        if (
            not all(math.isfinite(x) for x in actual)
            or max(abs(a - b) for a, b in zip(actual, expected)) > 0.2
        ):
            raise ValueError(f"{record['name']} axis {i}: {actual} cm instead of {expected}")


def check(out=DEFAULT):
    data = json.loads((out / "scene.json").read_text(encoding="utf-8"))
    scene = create()
    if (
        data["schema"] != "blaze.campus/1"
        or data["digest"] != REVISION
        or data["source"] != digest(SOURCE)
        or data.get("registration") != digest(REGISTRATION)
        or data["ids"] != digest(IDS)
    ):
        raise ValueError("Wrong campus revision")
    if [a["name"] for a in data["assets"]] != sorted(scene.meshes) or set(data["materials"]) != set(PALETTE):
        raise ValueError("Missing or unexpected assets")

    def verify(path, expected):
        if sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError(f"Invalid content in {path}")

    for asset in data["assets"]:
        key = asset["name"]
        mesh = scene.meshes[key]
        pivot = scene.pivot(key)
        bounds = [[min(v) - p, max(v) - p] for v, p in zip(zip(*mesh.points), pivot)]
        if (
            asset["yaw"] != ANGLE
            or math.dist(pose(pivot), asset["enu"]) > 1e-7
            or not all(map(math.isfinite, asset["enu"]))
            or asset["entities"] != [scene.ids[i] for i, k in scene.anchors.items() if k == key]
            or asset["slots"] != list(dict.fromkeys(mesh.finishes))
            or asset["triangles"] != sum(len(f) - 2 for f in mesh.faces)
            or any(
                not math.isclose(a, b, abs_tol=1e-7)
                for h, j in zip(bounds, asset["bounds"])
                for a, b in zip(h, j)
            )
            or len(asset["bounds"]) != 3
            or any(len(pair) != 2 for pair in asset["bounds"])
        ):
            raise ValueError("Inconsistent campus placement or mesh " + key)
        verify(out / (key + ".fbx"), asset["sha256"])
    for name, props in data["materials"].items():
        keys = {"linear", "metal", "roughness", "opacity", "emission"}
        if name in RECIPES:
            keys.update(("Color", "Normal"))
        if (
            set(props) != keys
            or len(props["linear"]) != 3
            or not all(
                math.isfinite(v) and 0 <= v <= 1
                for v in (*props["linear"], props["metal"], props["roughness"], props["opacity"])
            )
            or not 0 <= props["emission"] <= 10
        ):
            raise ValueError("Invalid finish " + name)
        for ch in ("Color", "Normal"):
            if ch in props:
                verify(out / (name + "_" + ch + ".png"), props[ch])
    return data


if __name__ == "__main__":
    import sys

    data = check(Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT)
    print(
        len(data["assets"]),
        "groups,",
        sum(len(a["entities"]) for a in data["assets"]),
        "anchors,",
        sum(a["triangles"] for a in data["assets"]),
        "triangles verified",
    )

"""Metre-scale scene authoring shared by the Unreal exporter and offline checks.

Work in the right-handed Engineering doorway frame. +X points towards the
round tower, +Y enters the lobby, Z=0 is the apron. Never move the V8 data.
"""

import hashlib
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / "src/domain/alamein-colliders.json"
IDS = ROOT / "src/domain/alamein-entity-ids.json"
REGISTRATION = ROOT / "src/domain/alamein-registration.json"
WING = json.loads(REGISTRATION.read_text())
REVISION = WING["revision"]
ANGLE = 1.029744259
ORIGIN = (425.59231, 107.27964, 0.0)

# sRGB, roughness, metallic, opacity and emissive scale. Visual estimates.
PALETTE = {
    "limestone": ("e3dbc9", 0.69),
    "chalk": ("f4f1e9", 0.55),
    "concrete": ("a9a69e", 0.84),
    "slate": ("525766", 0.71),
    "stone": ("b6b4af", 0.46),
    "plinth": ("82888c", 0.54),
    "window": ("445e77", 0.14, 0.58),
    "shade": ("223142", 0.19, 0.55),
    "clear": ("b9dbdf", 0.085, 0.05, 0.21),
    "rail": ("819597", 0.12, 0.13, 0.36),
    "granite": ("656667", 0.16),
    "tile": ("a1a5a7", 0.18),
    "steel": ("bdc2c5", 0.23, 0.81),
    "frame": ("353c45", 0.32, 0.57),
    "keel": ("172342", 0.21, 0.28),
    "blue": ("17416a", 0.31, 0.39),
    "paint": ("fafafa", 0.23, 0.17),
    "rubber": ("181c20", 0.69),
    "bronze": ("ae8860", 0.3, 0.6),
    "oak": ("bd966f", 0.5),
    "oakLight": ("cba889", 0.48),
    "oakDark": ("987155", 0.55),
    "lamp": ("fff4de", 0.3, 0, 1, 5),
    "gold": ("ffc250", 0.34, 0.42),
    "red": ("b83726", 0.34),
    "clay": ("ab5944", 0.72),
    "leaf": ("56753b", 0.8),
    "lawn": ("89964e", 0.94),
    "grass": ("74874c", 0.91),
    "turf": ("377146", 0.92),
    "blacktop": ("515157", 0.91),
    "pavers": ("afaaa1", 0.84),
    "sand": ("caba96", 0.98),
    "brick": ("ae8267", 0.86),
    "teal": ("148781", 0.34),
}


# RMS colour variation and slope. These are art settings, not measured BRDFs.
RECIPES = {
    "granite": (0.19, 0.016),
    "tile": (0.105, 0.012),
    "slate": (0.048, 0.033),
    "limestone": (0.042, 0.041),
    "concrete": (0.11, 0.1),
    "stone": (0.094, 0.073),
    "blacktop": (0.24, 0.23),
    "sand": (0.17, 0.12),
    "pavers": (0.17, 0.13),
    "brick": (0.14, 0.16),
    "grass": (0.32, 0.31),
    "lawn": (0.31, 0.33),
    "turf": (0.23, 0.24),
    "oak": (0.135, 0.033),
    "oakLight": (0.11, 0.036),
    "oakDark": (0.12, 0.028),
}


def digest(path):
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def load_revision():
    # The authoring table addresses features by V8 row. Reject reordering as
    # well as stale geometry or IDs, even if the number of objects agrees.
    if (
        digest(SOURCE) != "f147a6bb318b4cbcbd6fc647f0074e295ff28fb604874abf564713ae7ebc8066"
        or digest(IDS) != "166b30f6ac6f2dac56b3b66f7f6974c68044e76cbd524ba98d2009ee6ffb161b"
    ):
        raise ValueError("Review Alamein geometry and update protocol digest before rebuilding")
    rows, ids = json.loads(SOURCE.read_text()), json.loads(IDS.read_text())
    index = WING["row"]
    if rows[index]["id"] != WING["name"] or ids[index] != WING["baseEntityId"]:
        raise ValueError("Wrong exhibit registration")
    rows[index].update(center=WING["center"], size=WING["size"])
    ids[index] = WING["entityId"]
    return rows, ids


def geometry_hash():
    rows, _ = load_revision()
    return hashlib.sha256(json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def pose(point, origin=ORIGIN, yaw=ANGLE):
    x, y, z = point
    c, s = math.cos(yaw), math.sin(yaw)
    return (origin[0] + x * c - y * s, origin[1] + x * s + y * c, origin[2] + z)


def local(point, origin=ORIGIN, yaw=ANGLE):
    return pose(tuple(a - b for a, b in zip(point, origin)), (0, 0, 0), -yaw)


class Mesh:
    """A single editable static mesh with indexed faces and named slots."""

    def __init__(self):
        self.points, self.faces, self.finishes = [], [], []

    def add(self, material, points, faces):
        if material not in PALETTE:
            raise ValueError(material)
        offset = len(self.points)
        self.points.extend(points)
        for face in faces:
            self.faces.append(tuple(v + offset for v in face))
            self.finishes.append(material)


class Pen:
    def __init__(self, mesh, origin=(0, 0, 0), yaw=0):
        self.mesh, self.origin, self.yaw = mesh, origin, yaw

    def at(self, x, y, z=0, angle=0):
        return Pen(self.mesh, pose((x, y, z), self.origin, self.yaw), self.yaw + angle)

    def solid(self, material, points, faces):
        self.mesh.add(material, (pose(p, self.origin, self.yaw) for p in points), faces)

    def box(self, mat, x, y, z, w, d, h, yaw=0):
        if min(w, d, h) <= 0:
            raise ValueError((mat, w, d, h))
        corners = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
        self.at(x, y, z, yaw).solid(
            mat,
            [(a * w / 2, b * d / 2, c * h / 2) for c in (-1, 1) for a, b in corners],
            [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)],
        )

    def rod(self, mat, a, b, radius, n=12, tip=None):
        """Capped, optionally tapered round section between two 3D endpoints."""
        a, b = tuple(a), tuple(b)
        length = math.dist(a, b)
        x, y, z = [(v - u) / length for u, v in zip(a, b)]
        r = math.hypot(x, y)
        p, q = (-y / r, x / r) if r else (1, 0)
        ring = []
        for i in range(n):
            c, s = math.cos(i * math.tau / n), math.sin(i * math.tau / n)
            ring.append((p * c - z * q * s, q * c + z * p * s, (x * q - y * p) * s))
        points = [
            tuple(t + size * u for t, u in zip(center, v))
            for center, size in ((a, radius), (b, tip if tip is not None else radius))
            for v in ring
        ]
        sides = [(i, (i + 1) % n, (i + 1) % n + n, i + n) for i in range(n)]
        self.solid(mat, points, [tuple(reversed(range(n))), tuple(range(n, n * 2)), *sides])

    def post(self, mat, x, y, z, r, h, n=24, tip=None):
        self.rod(mat, (x, y, z - h / 2), (x, y, z + h / 2), r, n, tip)

    def ring(self, mat, x, y, z, r, width, n=32):
        vertices = [
            (x + r * math.cos(i * math.tau / n), y + r * math.sin(i * math.tau / n), z) for i in range(n)
        ]
        for a, b in zip(vertices, vertices[1:] + vertices[:1]):
            self.rod(mat, a, b, width, 6)


class Scene:
    def __init__(self):
        self.rows, self.ids = load_revision()
        self.meshes, self.anchors = {}, {}

    def part(self, key):
        return Pen(self.meshes.setdefault(key, Mesh()))

    def anchor(self, i, key, finish=None):
        row = self.rows[i]
        if i in self.anchors:
            raise ValueError("Duplicate authoring anchor")
        self.anchors[i] = key
        x, y, z = local(row["center"])
        pen = self.part(key).at(x, y, z, row.get("yaw", ANGLE) - ANGLE)
        if finish:
            if row["type"] == "box":
                pen.box(finish, 0, 0, 0, *row["size"])
            else:
                pen.post(finish, 0, 0, 0, row["radius"], row["height"], 48 if row["radius"] > 0.4 else 12)
        return pen

    def pivot(self, key):
        if key == "Coach1237":
            return local(self.rows[1237]["center"])
        points = self.meshes[key].points
        return tuple((max(axis) + min(axis)) / 2 for axis in zip(*points))

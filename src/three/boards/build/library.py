"""Builds part models straight from their JSON files, several in one Blender run.

blender --background --python src/three/boards/build/library.py -- <folder> <id>... [--no-render]

<folder> is relative to src/three/boards ("." or "library"). The JSON's `drawing` holds the shapes:
  materials  {name: [colour, metallic, roughness]}
  shapes     list of {box|plate|disc|cyl|tube|wire|lathe|spokes|prop|catalog: ..., m: material, node: "components"}
Connectors are drawn from their own `style`, `bounds` and `wireDirection`, so data and picture agree.
"""
import math
import os
import sys
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import common  # noqa: E402
from common import Artwork, Part, circle, contacts_of, finish, import_catalog, load, material, rect, reset, rounded, standard_materials  # noqa: E402

EXTRA = {
    "pcb": ("#1c1e21", 0, 0.5), "pcbGreen": ("#1f5a3a", 0, 0.5), "pcbBlue": ("#1c3f73", 0, 0.5), "copper": ("#b87a4a", 1, 0.35),
    "yellow": ("#e3a92b", 0, 0.45), "red": ("#b3231f", 0, 0.45), "wireBlack": ("#202124", 0, 0.45), "grey": ("#6d7075", 0, 0.5),
    "alu": ("#b9bcc0", 1, 0.35), "darkMetal": ("#2a2c30", 0.6, 0.4), "clear": ("#c9d3d6", 0, 0.25), "carbon": ("#1a1b1d", 0, 0.35),
    "brown": ("#6d5f5a", 0, 0.5), "shrink": ("#131416", 0, 0.6), "wireWhite": ("#d8d8d4", 0, 0.5), "wireBlue": ("#2b55a6", 0, 0.45),
    "wireYellow": ("#d2b02c", 0, 0.45), "glass": ("#0b1220", 0, 0.08), "cell": ("#a9adb3", 0.4, 0.45),
}


class Facing:
    """Places a shape by depth behind a connector's mouth, whichever way it faces."""

    def __init__(self, part, conn):
        d = conn["wireDirection"]
        self.part, self.k = part, max(range(3), key=lambda i: abs(d[i]))
        self.axis, self.sign = "xyz"[self.k], 1 if d[self.k] > 0 else -1
        self.lo, self.hi = conn["bounds"]["min"], conn["bounds"]["max"]
        self.iu, self.iv = {"x": (1, 2), "y": (2, 0), "z": (0, 1)}[self.axis]
        self.depth = self.hi[self.k] - self.lo[self.k]
        self.u0, self.u1, self.v0, self.v1 = self.lo[self.iu], self.hi[self.iu], self.lo[self.iv], self.hi[self.iv]

    def span(self, a, b):
        return (self.hi[self.k] - b, self.hi[self.k] - a) if self.sign > 0 else (self.lo[self.k] + a, self.lo[self.k] + b)

    def prism(self, outline, a, b, mat, holes=()):
        self.part.prism(outline, *self.span(a, b), mat, holes=holes, axis=self.axis)

    def rect(self, inset=0.0):
        return rect(self.u0 + inset, self.u1 - inset, self.v0 + inset, self.v1 - inset)

    def uv(self, contact):
        return contact["position"][self.iu], contact["position"][self.iv]

    def shell(self, wall, cavity, mat, inner=None, outline=None):
        """A housing open at its mouth."""
        out = outline or self.rect()
        self.prism(out, 0, cavity, mat, holes=[self.rect(wall)])
        self.prism(out, cavity, self.depth, mat)
        if inner:
            self.prism(self.rect(wall), cavity - 0.03, cavity + 0.02, inner)

    def post(self, contact, half, a, b, mat):
        u, v = self.uv(contact)
        self.prism(rect(u - half, u + half, v - half, v + half), a, b, mat)

    def round(self, contact, r, a, b, mat, inner=0.0, n=16):
        u, v = self.uv(contact)
        self.prism(circle(u, v, r, n), a, b, mat, holes=[circle(u, v, inner, n)] if inner else ())


def signal_socket(f, conn, pins, mat="ivory"):
    """Small wire-to-board socket: JST GH, SH, ZH, PH, Molex and alike."""
    wall = min(0.75, (min(f.u1 - f.u0, f.v1 - f.v0)) * 0.16)
    f.shell(wall, f.depth * 0.75, conn.get("colour") or mat, "dark")
    size = 0.16 if (conn.get("pitch") or 1.25) < 1.3 else 0.3
    for c in pins:
        f.post(c, size, f.depth * 0.3, f.depth * 0.76, "gold")


def usb(f, conn, pins):
    r = min(f.u1 - f.u0, f.v1 - f.v0) * (0.48 if "USB-C" in conn["type"] else 0.2)
    outer = rounded(f.u0, f.u1, f.v0, f.v1, r)
    inner = rounded(f.u0 + 0.3, f.u1 - 0.3, f.v0 + 0.3, f.v1 - 0.3, max(r - 0.3, 0.1))
    shell = conn.get("colour") or "steel"
    f.prism(outer, 0, f.depth * 0.8, shell, holes=[inner])
    f.prism(outer, f.depth * 0.8, f.depth, shell)
    cu, cv = (f.u0 + f.u1) / 2, (f.v0 + f.v1) / 2
    long_u = f.u1 - f.u0 > f.v1 - f.v0
    a, b = ((f.u1 - f.u0) * 0.33, 0.33) if long_u else (0.33, (f.v1 - f.v0) * 0.33)
    f.prism(rect(cu - a, cu + a, cv - b, cv + b), 0.7, f.depth * 0.8, "black")


def xt(f, conn, pins):
    """Yellow two-contact power plug. `gender` is that of the metal contacts."""
    r = min(f.u1 - f.u0, f.v1 - f.v0) / 2
    pin = 1.75 if "XT60" in conn["type"] else (1.0 if "XT30" in conn["type"] else 2.25)
    colour = conn.get("colour") or "yellow"
    if conn["gender"] == "male":
        f.shell(0.9, f.depth * 0.6, colour, "dark")
        for c in pins:
            f.round(c, pin, 1.2, f.depth * 0.61, "gold")
    else:
        nose = f.depth * 0.45
        lobes = min(r - 0.35, pin + 1.35)
        if len(pins) == 2:
            for c in pins:
                f.round(c, lobes, 0, nose, colour, inner=pin + 0.02, n=20)
            (u0, v0), (u1, v1) = f.uv(pins[0]), f.uv(pins[1])
            w = lobes * 0.5
            f.prism(rect(min(u0, u1) + (lobes * 0.8 if u0 != u1 else -w), max(u0, u1) - (lobes * 0.8 if u0 != u1 else -w),
                         min(v0, v1) + (lobes * 0.8 if v0 != v1 else -w), max(v0, v1) - (lobes * 0.8 if v0 != v1 else -w)), 0.05, nose, colour)
        for c in pins:
            f.round(c, pin + 0.02, 0.4, nose, "gold", inner=pin - 0.45)
            f.round(c, pin - 0.45, nose - 0.4, nose + 0.01, "dark")
        f.prism(f.rect(), nose, f.depth, colour)


def pads(f, conn, pins):
    """Flat solder pads, one per contact, drawn at the pad's stated or measured size."""
    a, b = conn.get("padSize") or (1.5, 1.5)
    hole = conn.get("padHole")
    for c in pins:
        u, v = f.uv(c)
        pa, pb = c.get("padSize") or (a, b)
        f.prism(rect(u - pa / 2, u + pa / 2, v - pb / 2, v + pb / 2), 0, f.depth, conn.get("colour") or "gold", holes=[circle(u, v, hole / 2, 12)] if hole else ())


def header(f, conn, pins):
    """Straight or right-angle 2.54 mm pin header."""
    base = min(2.54, f.depth * 0.4)
    f.prism(f.rect(), f.depth - base, f.depth, conn.get("colour") or "black")
    for c in pins:
        f.post(c, 0.32, 0, f.depth - base, "gold")


def coax(f, conn, pins):
    """Threaded antenna connector (SMA) or a tiny board socket (U.FL)."""
    c = pins[0] if pins else {"position": [(a + b) / 2 for a, b in zip(f.lo, f.hi)]}
    r = min(f.u1 - f.u0, f.v1 - f.v0) / 2
    f.round(c, r, 0, f.depth, conn.get("colour") or "gold", inner=r * 0.72, n=24)
    f.round(c, r * 0.72, f.depth * 0.75, f.depth, "white", n=24)
    f.round(c, r * 0.14, f.depth * 0.15, f.depth * 0.76, "gold", n=8)


def lead_ends(f, conn, pins):
    """Bare or tinned wire ends; the wires themselves are drawn as shapes."""
    for c in pins:
        f.round(c, conn.get("wireDiameter", 2.0) * 0.42, 0, f.depth, conn.get("colour") or "tin", n=12)


def battery_plug(f, conn, pins):
    """Schematic keyed power plug with two recessed terminals."""
    height = f.u1 - f.u0
    width = f.v1 - f.v0
    outer = rounded(f.u0, f.u1, f.v0, f.v1, min(height, width) * 0.16)
    if conn["type"].startswith("XT"):
        outer = [(f.u0, f.v0 + 0.8), (f.u0 + 0.8, f.v0), (f.u1 - 0.8, f.v0),
                 (f.u1, f.v0 + 0.8), (f.u1, f.v1), (f.u0, f.v1)]
    recess = f.depth * 0.52
    radius = min(height * 0.36, width * 0.19)
    centres = [f.uv(pin) for pin in pins]
    f.prism(outer, 0, recess, conn["colour"],
            holes=[circle(u, v, radius, 24) for u, v in centres])
    f.prism(outer, recess, f.depth, conn["colour"])
    for pin in pins:
        f.round(pin, radius * 0.76, 0.7, recess, "gold", inner=radius * 0.48)
        f.round(pin, radius * 0.48, recess - 0.05, recess + 0.02, "dark")


def camera_socket(f, conn, pins):
    """Camera I/O with a recessed mouth. Draw terminals only from supplied contacts."""
    colour = conn.get("colour") or "steel"
    recess = f.depth * 0.8
    if conn["type"] == "RJ45 Ethernet":
        # The wide opening steps in at the latch end of the jack.
        u0, u1 = f.u0 + 1, f.u1 - 1
        v0, v1 = f.v0 + 1, f.v1 - 1
        opening = [(u0, v0 + 3), (u0 + 2, v0 + 3), (u0 + 2, v0), (u1, v0),
                   (u1, v1), (u0 + 2, v1), (u0 + 2, v1 - 3), (u0, v1 - 3)]
        f.prism(f.rect(), 0, 1.75, colour, holes=[opening])
        f.prism(f.rect(), 1.75, f.depth, "dark")
    elif conn["type"].startswith(("FAKRA", "M8 ", "M12 ")):
        if conn["type"] == "FAKRA (GMSL)":
            recess = f.depth * 0.52
        centre = {"position": [(a + b) / 2 for a, b in zip(f.lo, f.hi)]}
        radius = min(f.u1 - f.u0, f.v1 - f.v0) / 2
        f.round(centre, radius, 0, recess, colour, inner=radius * 0.72, n=32)
        f.round(centre, radius, recess, f.depth, "dark", n=32)
        for pin in pins:
            f.round(pin, radius * 0.075, recess * 0.40, recess + 0.01, "gold", n=10)
    else:
        wall = min(0.85, (f.u1 - f.u0) * 0.22, (f.v1 - f.v0) * 0.16)
        f.shell(wall, recess, colour, "dark")
        for pin in pins:
            f.post(pin, 0.18, recess * 0.35, recess + 0.01, "gold")


def bullets(f, conn, pins):
    for c in pins:
        f.round(c, conn.get("bulletDiameter", 3.5) / 2, 0, f.depth, "gold", n=16)


def mezzanine(f, conn, pins):
    """Shrouded board-to-board bus with two rows of unwireable contact detail."""
    f.shell(0.25, f.depth * 0.8, conn.get("colour") or "black", "dark")
    middle = (f.u0 + f.u1) / 2
    f.prism(rect(middle - 0.42, middle + 0.42, f.v0 + 0.5, f.v1 - 0.5), f.depth * 0.24, f.depth, "black")
    per_row = conn["contactCount"] // 2
    span = f.v1 - f.v0 - 1.3
    for u in (middle - 0.48, middle + 0.48):
        for i in range(per_row):
            v = f.v0 + 0.65 + i * span / (per_row - 1)
            f.prism(rect(u - 0.09, u + 0.09, v - 0.07, v + 0.07), f.depth * 0.32, f.depth * 0.81, "gold")


def terminal(f, conn, pins):
    pin = pins[0]
    f.round(pin, 4.6, 0, 2.3, "steel", n=20)
    f.round(pin, 2.5, 2.3, f.depth, "tin", n=20)
    u, v = f.uv(pin)
    f.prism(rect(u - 2.8, u + 2.8, v - 0.3, v + 0.3), 0, 0.02, "dark")


def ethernet(f, conn, pins):
    # The schematic markers remain on the top plane. The jack opens at the side.
    outer = f.rect()
    opening = rect(f.u0 + 6.5, f.u0 + 16, f.v0 + 0.65, f.v1 - 0.65)
    recess = f.depth * 0.78
    colour = conn.get("colour") or "steel"
    f.prism(outer, 0, recess, colour, holes=[opening])
    f.prism(outer, recess, f.depth, colour)
    f.prism(opening, recess - 0.03, recess + 0.02, "dark")
    for i in range(8):
        v = f.v0 + 1.6 + i * (f.v1 - f.v0 - 3.2) / 7
        u = f.u0 + 7.25
        f.prism(rect(u, u + 0.38, v - 0.16, v + 0.16), 1.1, recess + 0.03, "gold")


STYLES = {"signal": signal_socket, "usb": usb, "xt": xt, "pads": pads, "header": header, "coax": coax, "leads": lead_ends, "bullet": bullets, "mezzanine": mezzanine, "terminal": terminal, "ethernet": ethernet}
STYLES["batteryPlug"] = battery_plug
STYLES["cameraSocket"] = camera_socket


def propeller(part, s):
    """Two or more twisted blades. pitch and diameter set the twist; `chord` is [r/R, chord/R] pairs."""
    R, pitch, n, hub, mat = s["diameter"] / 2, s["pitch"], s["blades"], s["hub"], s["m"]
    table, steps, side = s["chord"], 22, s.get("spin", 1)

    def chord(t):
        for (a, ca), (b, cb) in zip(table, table[1:]):
            if t <= b:
                return R * (ca + (cb - ca) * max(0.0, (t - a) / (b - a)))
        return R * table[-1][1]
    section = [(-0.35, 0.0), (-0.2, 0.055), (0.05, 0.075), (0.35, 0.045), (0.65, 0.0), (0.35, -0.012), (0.05, -0.022), (-0.2, -0.025)]
    for b in range(n):
        turn = 2 * math.pi * b / n
        verts, m = [], len(section)
        for i in range(steps + 1):
            t = table[0][0] + (1 - table[0][0]) * i / steps
            rad, c = t * R, chord(t)
            beta = math.atan2(pitch, 2 * math.pi * max(rad, R * 0.18))
            for u, w in section:
                along, up = u * c, w * c * (1.6 - 0.8 * t)
                x = -(along * math.cos(beta) - up * math.sin(beta)) * side
                z = -along * math.sin(beta) + up * math.cos(beta)
                verts.append((rad * math.cos(turn) - x * math.sin(turn), rad * math.sin(turn) + x * math.cos(turn), z + s["z"]))
        faces = [(i * m + k, i * m + (k + 1) % m, (i + 1) * m + (k + 1) % m, (i + 1) * m + k) for i in range(steps) for k in range(m)]
        faces += [tuple(range(m))[::-1], tuple(range(steps * m, (steps + 1) * m))]
        part._add(verts, faces if side < 0 else [f[::-1] for f in faces], mat)
    height, radius = hub["height"], hub["diameter"] / 2
    z0, z1 = s["z"] - height / 2, s["z"] + height / 2
    if hub.get("bore"):
        part.tube(0, 0, z0, z1, radius, hub["bore"] / 2, mat, n=32)
    else:
        part.cyl(0, 0, z0, z1, radius, mat, n=32)


def lathe(part, s):
    """A solid of rotation about Z through (x, y): `lathe` is [[radius, z], ...] from bottom to top."""
    pts, n, (cx, cy) = s["lathe"], s.get("n", 40), s.get("at", (0, 0))
    verts = [(cx + r * math.cos(2 * math.pi * k / n), cy + r * math.sin(2 * math.pi * k / n), z) for r, z in pts for k in range(n)]
    faces = [(i * n + k, i * n + (k + 1) % n, (i + 1) * n + (k + 1) % n, (i + 1) * n + k) for i in range(len(pts) - 1) for k in range(n)]
    part._add(verts, faces, s["m"])
    if pts[0][0] > 0.01 and not s.get("open"):
        part._add([verts[k] for k in range(n)], [tuple(range(n))[::-1]], s["m"])
    if pts[-1][0] > 0.01 and not s.get("open"):
        part._add(verts[-n:], [tuple(range(n))], s["m"])


def spokes(part, s):
    """Sloped arms of a motor bell: `spokes` is count, hub radius, rim radius, z at hub, z at rim, thickness, widths [hub, waist, rim]."""
    n, r0, r1, z0, z1, thick, widths = s["spokes"]
    stations = [(r0, widths[0]), (r0 + (r1 - r0) * 0.45, widths[1]), (r1, widths[2])]
    for k in range(n):
        a = 2 * math.pi * (k + s.get("phase", 0)) / n
        ca, sa, verts = math.cos(a), math.sin(a), []
        for r, w in stations:
            z = z0 + (z1 - z0) * (r - r0) / (r1 - r0)
            for side, h in ((-1, 0), (1, 0), (1, -thick), (-1, -thick)):
                y = side * w / 2
                verts.append((r * ca - y * sa, r * sa + y * ca, z + h))
        faces = [(0, 3, 2, 1), (8, 9, 10, 11)]
        for i in (0, 4):
            faces += [(i + j, i + (j + 1) % 4, i + 4 + (j + 1) % 4, i + 4 + j) for j in range(4)]
        part._add(verts, faces, s["m"])


def draw(part, s, mats, name):
    if "box" in s:
        part.box(*s["box"], s["m"], inset=s.get("chamfer", 0.0))
    elif "plate" in s:
        x0, x1, y0, y1, z0, z1 = s["plate"]
        outline = rounded(x0, x1, y0, y1, s["r"]) if s.get("r") else rect(x0, x1, y0, y1)
        top = uv = None
        if s.get("labels"):
            art = Artwork(f"{name}Print", x0, x1, y0, y1, s.get("ink", "#1c1e21"), px_per_mm=min(18, max(3, 900 / max(x1 - x0, y1 - y0))))
            for t in s["labels"]:
                art.text(t[0], t[1], t[2], t[3], t[5] if len(t) > 5 else "#eceeed", rot=t[4] if len(t) > 4 else 0, bold=0.01)
            mats["print"] = material("print", "#ffffff", 0, 0.5, art.image())
            top, uv = "print", art.uv
        holes = [circle(x, y, d / 2, 16) for x, y, d in s.get("holes", [])]
        holes.extend(rounded(x - d / 2, x + d / 2, y - (span + d) / 2,
                             y + (span + d) / 2, d / 2 - 0.001) for x, y, d, span in s.get("slots", []))
        part.prism(outline, z0, z1, s["m"], holes=holes, top_mat=top, uv=uv,
                   inset=s.get("edgeBevel", 0.0) if holes else s.get("chamfer", 0.0))
    elif "cyl" in s:
        axis, u, v, w0, w1, r = s["cyl"]
        part.cyl(u, v, w0, w1, r, s["m"], axis=axis, n=s.get("n", 24), inset=s.get("chamfer", 0.0))
    elif "tube" in s:
        axis, u, v, w0, w1, r, inner = s["tube"]
        part.tube(u, v, w0, w1, r, inner, s["m"], axis=axis, n=s.get("n", 24))
    elif "wire" in s:
        part.wire(s["wire"], s["d"] / 2, s["m"], n=s.get("n", 8), smooth=s.get("smooth", 5))
    elif "smd" in s:
        part.smd(*s["smd"], s["m"], along=s.get("along", "x"))
    elif "lathe" in s:
        lathe(part, s)
    elif "spokes" in s:
        spokes(part, s)
    elif "disc" in s:
        x, y, z0, z1, r = s["disc"]
        part.prism(circle(x, y, r, s.get("n", 40)), z0, z1, s["m"], holes=[circle(hx, hy, d / 2, 12) for hx, hy, d in s.get("holes", [])])
    elif "prop" in s:
        propeller(part, {**s["prop"], "m": s["m"]})
    else:
        raise ValueError(f"unknown shape {s}")


def cut_recesses(obj, recesses, mats):
    for recess in recesses:
        xmin, xmax, ymin, ymax, zmin, zmax = recess
        corners = [(x / common.MM, y / common.MM, z / common.MM) for x, y, z in obj.bound_box]
        if any(max(a for a in axis) <= lo or min(a for a in axis) >= hi
               for axis, (lo, hi) in zip(zip(*corners), ((xmin, xmax), (ymin, ymax), (zmin, zmax)))):
            continue
        cutter = Part("recess", mats)
        cutter.box(*recess, "dark")
        tool = cutter.build()
        modifier = obj.modifiers.new("Socket recess", "BOOLEAN")
        modifier.object = tool
        modifier.operation = "DIFFERENCE"
        modifier.solver = "FLOAT"
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=modifier.name)
        bpy.data.objects.remove(tool, do_unlink=True)
    obj.data.set_sharp_from_angle(angle=math.radians(32))


def build(folder, name, *, fit_bounds=False):
    reset()
    part_id = name
    path = name if folder == "." else f"{folder}/{name}"
    doc = load(path)
    mats = standard_materials()
    for k, v in {**EXTRA, **doc["drawing"].get("materials", {})}.items():
        mats[k] = material(k, v[0], v[1], v[2])
    root = bpy.data.objects.new(part_id, None)
    bpy.context.scene.collection.objects.link(root)
    nodes = {}
    for s in doc["drawing"]["shapes"]:
        if "catalog" in s:
            import_catalog(s["catalog"], root)
            continue
        node = s.get("node", "board")
        nodes.setdefault(node, Part(node, mats))
        draw(nodes[node], s, mats, name)
    for conn in [*doc["connectors"], *doc["drawing"].get("cableHardware", [])]:
        part = Part(f"connector:{conn['id']}" if conn in doc["connectors"] else conn["id"], mats)
        housing = {**conn, "bounds": conn.get("housingBounds", conn["bounds"]),
                   "wireDirection": conn.get("drawingDirection", conn["wireDirection"])}
        pins = conn.get("drawingContacts", contacts_of(doc, conn["id"]))
        STYLES[conn["style"]](Facing(part, housing), conn, pins)
        for s in conn.get("shapes", []):
            draw(part, s, mats, name)
        part.build(root)
    for part in nodes.values():
        obj = part.build(root)
        recesses = doc["drawing"].get("recesses", [])
        if recesses and part.name.startswith("enclosure"):
            cut_recesses(obj, recesses, mats)
    if fit_bounds:
        points = [tuple(value / common.MM for value in corner)
                  for obj in root.children if obj.type == "MESH" for corner in obj.bound_box]
        points.extend(c["position"] for c in doc["contacts"])
        doc["bounds"] = {"min": [round(min(axis), 5) for axis in zip(*points)],
                         "max": [round(max(axis), 5) for axis in zip(*points)]}
    views = {k: (tuple(d), o) for k, (d, o) in doc["drawing"].get("views", {"angle": ((-0.75, -1.0, 0.95), False)}).items()}
    finish(doc, path, root, views=views, render_options=doc["drawing"].get("render"))
    return doc


if __name__ == "__main__":
    args = [a for a in sys.argv[sys.argv.index("--") + 1:] if not a.startswith("--")]
    flags = [a for a in sys.argv[sys.argv.index("--") + 1:] if a.startswith("--")]
    folder, names = args[0], args[1:]
    os.makedirs(os.path.join(common.BOARDS, "pictures", folder), exist_ok=True)
    failed = []
    for name in names:
        sys.argv = ["blender", "--", *flags]
        try:
            build(folder, name)
        except Exception:
            traceback.print_exc()
            failed.append(name)
    print("FAILED", failed) if failed else print("ALL BUILT")

"""Shared helpers for the board builders. Runs inside Blender's own Python.

Everything is written in the board JSON's frame: millimetres, Z up, right-handed.
Vertices are stored in metres, and the glTF exporter turns Z up into +Y up.
"""
import json
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

HERE = os.path.dirname(os.path.abspath(__file__))
BOARDS = os.path.dirname(HERE)
DATA = os.path.join(os.path.dirname(os.path.dirname(BOARDS)), "domain", "boards")
MM = 0.001


def load(name):
    # The three measured boards live in src/domain/boards; the other parts sit beside their models.
    master = os.path.join(DATA, f"{name}.json")
    with open(master if os.path.exists(master) else os.path.join(BOARDS, f"{name}.json"), encoding="utf8") as f:
        return json.load(f)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


# ---- Materials ------------------------------------------------------------------------------

def rgb(hex_colour):
    """sRGB hex to linear RGB."""
    v = [int(hex_colour[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in v]


def material(name, colour="#ffffff", metallic=0.0, roughness=0.5, image=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*rgb(colour), 1)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if image:
        tex = m.node_tree.nodes.new("ShaderNodeTexImage")
        tex.image = image
        m.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    return m


def standard_materials():
    return {
        "black": material("plasticBlack", "#17181a", 0, 0.55),
        "chip": material("chip", "#1d1f22", 0, 0.45),
        "steel": material("steel", "#c3c6c9", 1, 0.3),
        "tin": material("tin", "#d6d8da", 1, 0.35),
        "gold": material("gold", "#d9b25c", 1, 0.3),
        "ivory": material("plasticIvory", "#e9d5a8", 0, 0.5),
        "white": material("plasticWhite", "#e8e6df", 0, 0.5),
        "ceramic": material("ceramic", "#b59a78", 0, 0.6),
        "dark": material("cavity", "#060607", 0, 0.9),
        "ledYellow": material("ledYellow", "#f0d779", 0, 0.35),
        "ledGreen": material("ledGreen", "#a7d98a", 0, 0.35),
        "ledRed": material("ledRed", "#e08a7c", 0, 0.35),
    }


# ---- Geometry -------------------------------------------------------------------------------

def rect(x0, x1, y0, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def rounded(x0, x1, y0, y1, r, n=5):
    pts = []
    for cx, cy, a0 in ((x1 - r, y0 + r, -90), (x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180)):
        for i in range(n + 1):
            a = math.radians(a0 + 90 * i / n)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def circle(cx, cy, r, n=24):
    return [(cx + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n)) for i in range(n)]


# Local (u, v, w) of a prism to world: the prism is extruded along the named axis.
AXES = {
    "z": lambda u, v, w: (u, v, w),
    "x": lambda u, v, w: (w, u, v),
    "y": lambda u, v, w: (v, w, u),
}


def area(poly):
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, poly[1:] + poly[:1])) / 2


class Part:
    """One mesh object: coloured prisms, boxes and cylinders, joined."""

    def __init__(self, name, mats):
        self.name, self.mats = name, mats
        self.verts, self.faces, self.face_mats, self.uvs = [], [], [], []
        self.slots = []

    def _slot(self, mat):
        if mat not in self.slots:
            self.slots.append(mat)
        return self.slots.index(mat)

    def _add(self, verts, faces, mat, uvs=None):
        base, slot = len(self.verts), self._slot(mat)
        self.verts += verts
        for i, f in enumerate(faces):
            self.faces.append([base + k for k in f])
            self.face_mats.append(slot)
            self.uvs.append(uvs[i] if uvs else None)

    def prism(self, outline, w0, w1, mat, holes=(), axis="z", top_mat=None, uv=None, inset=0.0):
        """Extrude an outline, with optional through holes, from w0 to w1.

        `inset` chamfers the outer w1 edge; `uv(u, v)` maps the w1 face.
        """
        loops = [list(outline) if area(outline) > 0 else list(outline)[::-1]]
        loops += [list(h) if area(h) < 0 else list(h)[::-1] for h in holes]
        to = AXES[axis]
        tris = tessellate_polygon([[Vector((x, y, 0)) for x, y in loop] for loop in loops])
        flat = [p for loop in loops for p in loop]
        n = len(flat)
        fixed = []
        for t in tris:
            a, b, c = (flat[i] for i in t)
            cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if abs(cross) > 1e-9:
                fixed.append(tuple(t) if cross > 0 else tuple(t)[::-1])
        top = flat
        rings = [(flat, w0), (flat, w1)]
        if inset:
            top = offset(loops[0], inset) + flat[len(loops[0]):]
            rings = [(flat, w0), (flat, w1 - inset), (top, w1)]
        verts = [to(x, y, w) for ring, w in rings for x, y in ring]
        faces = [t[::-1] for t in fixed]
        for k in range(len(rings) - 1):
            start = 0
            for loop in loops:
                m = len(loop)
                for i in range(m):
                    a, b = start + i + k * n, start + (i + 1) % m + k * n
                    faces.append((a, b, b + n, a + n))
                start += m
        self._add(verts, faces, mat)
        cap = [to(x, y, w1) for x, y in top]
        self._add(cap, fixed, top_mat or mat, [[uv(*top[i]) for i in t] for t in fixed] if uv else None)

    def quad(self, points, mat, uvs):
        """One flat printed face, counter-clockwise seen from its front."""
        self._add(points, [(0, 1, 2, 3)], mat, [uvs])

    def box(self, x0, x1, y0, y1, z0, z1, mat, inset=0.0):
        self.prism(rect(x0, x1, y0, y1), z0, z1, mat, inset=inset)

    def cbox(self, x, y, z0, sx, sy, sz, mat, inset=0.0):
        self.box(x - sx / 2, x + sx / 2, y - sy / 2, y + sy / 2, z0, z0 + sz, mat, inset)

    def cyl(self, u, v, w0, w1, r, mat, axis="z", n=24, inset=0.0, top_mat=None):
        self.prism(circle(u, v, r, n), w0, w1, mat, axis=axis, inset=inset, top_mat=top_mat)

    def tube(self, u, v, w0, w1, r, inner, mat, axis="z", n=24):
        self.prism(circle(u, v, r, n), w0, w1, mat, holes=[circle(u, v, inner, n)], axis=axis)

    def wire(self, points, r, mat, n=12, smooth=6):
        """Round wire through the given points, as a smooth curve, with flat ends."""
        pts = [Vector(p) for p in points]
        path = []
        ext = [2 * pts[0] - pts[1], *pts, 2 * pts[-1] - pts[-2]]
        for i in range(1, len(ext) - 2):
            a, b, c, d = ext[i - 1:i + 3]
            for k in range(smooth):
                t = k / smooth
                path.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
        path.append(pts[-1])
        verts, side = [], None
        for i, p in enumerate(path):
            along = (path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]).normalized()
            side = side or (Vector((0, 0, 1)) if abs(along.z) < 0.9 else Vector((1, 0, 0)))
            side = (side - along * side.dot(along)).normalized()
            up = along.cross(side)
            verts += [tuple(p + r * (math.cos(2 * math.pi * k / n) * side + math.sin(2 * math.pi * k / n) * up)) for k in range(n)]
        faces = [(i * n + k, i * n + (k + 1) % n, (i + 1) * n + (k + 1) % n, (i + 1) * n + k) for i in range(len(path) - 1) for k in range(n)]
        faces += [tuple(range(n))[::-1], tuple(range((len(path) - 1) * n, len(path) * n))]
        self._add(verts, faces, mat)

    def pin(self, x, y, z0, z1, size, mat, tip=0.35):
        """Square post with a pointed top."""
        h = size / 2
        self.prism(rect(x - h, x + h, y - h, y + h), z0, z1, mat, inset=min(tip, h * 0.6))

    def pin_down(self, x, y, z0, z1, size, mat):
        """Square post with a pointed bottom end."""
        h, t = size / 2, size * 0.3
        v = []
        for s, z in ((h - t, z0), (h, z0 + t), (h, z1)):
            v += [(x - s, y - s, z), (x + s, y - s, z), (x + s, y + s, z), (x - s, y + s, z)]
        f = [(3, 2, 1, 0), (8, 9, 10, 11)]
        for k in (0, 4):
            f += [(k + i, k + (i + 1) % 4, k + 4 + (i + 1) % 4, k + 4 + i) for i in range(4)]
        self._add(v, f, mat)

    def smd(self, x, y, z, length, width, height, mat, along="x", ends="tin"):
        """Two-terminal chip part."""
        e = length * 0.22
        sx, sy = (length, width) if along == "x" else (width, length)
        ex, ey = (length - 2 * e, width * 0.98) if along == "x" else (width * 0.98, length - 2 * e)
        self.cbox(x, y, z, sx, sy, height * 0.94, ends)
        self.cbox(x, y, z, ex, ey, height, mat)

    def build(self, parent=None):
        mesh = bpy.data.meshes.new(self.name)
        mesh.from_pydata([[c * MM for c in v] for v in self.verts], [], self.faces)
        for s in self.slots:
            mesh.materials.append(self.mats[s])
        layer = mesh.uv_layers.new(name="UVMap") if any(self.uvs) else None
        for poly, slot, uv in zip(mesh.polygons, self.face_mats, self.uvs):
            poly.material_index = slot
            poly.use_smooth = True
            if uv:
                for loop, value in zip(poly.loop_indices, uv):
                    layer.data[loop].uv = value
        mesh.set_sharp_from_angle(angle=math.radians(32))
        assert not mesh.validate(), f"{self.name}: invalid faces"
        obj = bpy.data.objects.new(self.name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        obj.parent = parent
        return obj


def offset(poly, d):
    """Move every edge of a counter-clockwise outline inwards by d."""
    out, n = [], len(poly)
    for i in range(n):
        p, q, r = poly[i - 1], poly[i], poly[(i + 1) % n]
        a, b = (q[0] - p[0], q[1] - p[1]), (r[0] - q[0], r[1] - q[1])
        la, lb = math.hypot(*a), math.hypot(*b)
        na, nb = (-a[1] / la, a[0] / la), (-b[1] / lb, b[0] / lb)
        k = 1 + na[0] * nb[0] + na[1] * nb[1]
        out.append((q[0] + d * (na[0] + nb[0]) / k, q[1] + d * (na[1] + nb[1]) / k))
    return out


# ---- Printed artwork ------------------------------------------------------------------------

def label_font():
    """DejaVu Sans Mono from Blender's own files: its 1, I and l are easy to tell apart."""
    path = os.path.join(bpy.utils.resource_path("LOCAL"), "datafiles", "fonts", "DejaVuSansMono.woff2")
    return bpy.data.fonts.load(path, check_existing=True)


class Artwork:
    """A texture for one flat face, drawn from filled shapes and text."""

    def __init__(self, name, x0, x1, y0, y1, colour, px_per_mm=22, oversample=3):
        self.name, self.x0, self.y0 = name, x0, y0
        self.scale, self.over = px_per_mm, oversample
        self.w, self.h = round((x1 - x0) * px_per_mm), round((y1 - y0) * px_per_mm)
        self.sx, self.sy = self.w / (x1 - x0), self.h / (y1 - y0)
        self.px = np.empty((self.h, self.w, 3), np.float32)
        self.px[:] = self._srgb(colour)

    @staticmethod
    def _srgb(c):
        return [int(c[i:i + 2], 16) / 255 for i in (1, 3, 5)]

    def uv(self, x, y):
        return ((x - self.x0) * self.sx / self.w, (y - self.y0) * self.sy / self.h)

    def tris(self, tris, colour):
        """Fill triangles (board mm). One coverage mask is used, so edges stay smooth."""
        t = np.array(tris, np.float64)
        if not len(t):
            return
        t[..., 0] = (t[..., 0] - self.x0) * self.sx
        t[..., 1] = (t[..., 1] - self.y0) * self.sy
        lo = np.maximum(np.floor(t.min((0, 1))).astype(int), 0)
        hi = np.minimum(np.ceil(t.max((0, 1))).astype(int) + 1, [self.w, self.h])
        if (hi <= lo).any():
            return
        k = self.over
        mask = np.zeros(((hi[1] - lo[1]) * k, (hi[0] - lo[0]) * k), bool)
        t = (t - lo) * k
        for a, b, c in t:
            if (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0:
                b, c = c, b
            p0 = np.maximum(np.floor(np.min([a, b, c], 0)).astype(int), 0)
            p1 = np.minimum(np.ceil(np.max([a, b, c], 0)).astype(int) + 1, mask.shape[::-1])
            if (p1 <= p0).any():
                continue
            ys, xs = np.mgrid[p0[1]:p1[1], p0[0]:p1[0]] + 0.5
            inside = np.ones(xs.shape, bool)
            for p, q in ((a, b), (b, c), (c, a)):
                inside &= (q[0] - p[0]) * (ys - p[1]) - (q[1] - p[1]) * (xs - p[0]) >= -1e-9
            mask[p0[1]:p1[1], p0[0]:p1[0]] |= inside
        cover = mask.reshape(hi[1] - lo[1], k, hi[0] - lo[0], k).mean((1, 3))[..., None]
        area_ = self.px[lo[1]:hi[1], lo[0]:hi[0]]
        area_ += (np.array(self._srgb(colour), np.float32) - area_) * cover

    def poly(self, outline, colour):
        t = tessellate_polygon([[Vector((x, y, 0)) for x, y in outline]])
        self.tris([[outline[i] for i in f] for f in t], colour)

    def box(self, x0, x1, y0, y1, colour):
        self.poly(rect(x0, x1, y0, y1), colour)

    def frame(self, x0, x1, y0, y1, width, colour):
        for b in ((x0, x1, y0, y0 + width), (x0, x1, y1 - width, y1), (x0, x0 + width, y0, y1), (x1 - width, x1, y0, y1)):
            self.box(*b, colour)

    def disc(self, x, y, r, colour, n=32):
        self.poly(circle(x, y, r, n), colour)

    def text(self, s, x, y, size, colour="#f4f6f5", rot=0, align="CENTER", bold=0.0, squeeze=1.0):
        """Text whose capitals are about 0.7 x `size` tall, centred vertically on y."""
        curve = bpy.data.curves.new("t", "FONT")
        curve.body, curve.size, curve.align_x = s, size, align
        curve.align_y = "CENTER"
        curve.offset, curve.resolution_u = bold, 4
        curve.font = label_font()
        obj = bpy.data.objects.new("t", curve)
        bpy.context.scene.collection.objects.link(obj)
        mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        mesh.calc_loop_triangles()
        ca, sa = math.cos(math.radians(rot)), math.sin(math.radians(rot))
        v = [(x + p.co.x * squeeze * ca - p.co.y * sa, y + p.co.x * squeeze * sa + p.co.y * ca) for p in mesh.vertices]
        self.tris([[v[i] for i in t.vertices] for t in mesh.loop_triangles], colour)
        bpy.data.objects.remove(obj)
        bpy.data.curves.remove(curve)
        bpy.data.meshes.remove(mesh)

    def image(self):
        img = bpy.data.images.new(self.name, self.w, self.h, alpha=False)
        rgba = np.ones((self.h, self.w, 4), np.float32)
        rgba[..., :3] = self.px
        img.pixels.foreach_set(rgba.ravel())
        img.update()
        img.pack()
        return img


# ---- Shared connector shapes ----------------------------------------------------------------

def female_header(part, conn, contacts):
    """Black pin socket with one square opening per contact."""
    (x0, y0, z0), (x1, y1, z1) = conn["bounds"]["min"], conn["bounds"]["max"]
    holes = [rect(c["position"][0] - 0.5, c["position"][0] + 0.5, c["position"][1] - 0.5, c["position"][1] + 0.5) for c in contacts]
    depth = 3.0
    part.box(x0, x1, y0, y1, z0, z1 - depth, "black")
    part.prism(rect(x0, x1, y0, y1), z1 - depth, z1, "black", holes=holes)
    for c in contacts:
        x, y, _ = c["position"]
        for s in (-1, 1):
            part.cbox(x, y + s * 0.36, z1 - depth, 0.6, 0.18, depth - 0.7, "gold")


def male_header(part, conn, contacts, insulator=2.54, size=0.64, mat="gold"):
    (x0, y0, z0), (_, _, z1) = conn["bounds"]["min"], conn["bounds"]["max"]
    for c in contacts:
        x, y, _ = c["position"]
        o = 1.27
        k = 0.45
        part.prism([(x - o + k, y - o), (x + o - k, y - o), (x + o, y - o + k), (x + o, y + o - k),
                    (x + o - k, y + o), (x - o + k, y + o), (x - o, y + o - k), (x - o, y - o + k)], z0, z0 + insulator, "black")
        part.pin(x, y, z0 + insulator, z1, size, mat)


def contacts_of(board, connector):
    return [c for c in board["contacts"] if c["connector"] == connector]


# ---- Reused bodies --------------------------------------------------------------------------

def import_catalog(name, parent):
    """Bring in a model from ../catalog unchanged, joined into one node called `board`."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(os.path.dirname(BOARDS), "catalog", f"{name}.glb"))
    new = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in new if o.type == "MESH"]
    empties = [o for o in new if o.type != "MESH"]
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        world = o.matrix_world.copy()
        o.parent = None
        o.matrix_world = world
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.join()
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    body = bpy.context.view_layer.objects.active
    for o in empties:
        bpy.data.objects.remove(o)
    body.name = body.data.name = "board"
    body.parent = parent
    return body


# ---- Output ---------------------------------------------------------------------------------

def add_markers(board, parent):
    """One empty per contact, at the point where a wire attaches."""
    for c in board["contacts"]:
        e = bpy.data.objects.new(c["id"], None)
        assert e.name == c["id"], f"duplicate marker name {c['id']}"
        e.empty_display_size = 0.0005
        e.location = [v * MM for v in c["position"]]
        e["connector"] = c["connector"]
        bpy.context.scene.collection.objects.link(e)
        e.parent = parent


def export(board, name):
    path = os.path.join(BOARDS, f"{name}.glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_yup=True, export_apply=False,
                              export_extras=True, export_animations=False, export_cameras=False, export_lights=False,
                              export_image_format="AUTO")
    tris = sum(len(p.vertices) - 2 for o in bpy.data.objects if o.type == "MESH" for p in o.data.polygons)
    print(f"RESULT {name}: {tris} triangles, {os.path.getsize(path) / 1024:.0f} KB, {len(board['contacts'])} markers")


def look(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def render(board, name, views, only=None, folder=None, width=1200, samples=16, padding=1.0):
    """Modest Cycles renders on a plain backdrop. `views` maps a name to (direction, up-roll)."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 90
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.device = "CPU"
    scene.render.threads_mode = "FIXED"
    scene.render.threads = max(2, (os.cpu_count() or 4) // 2)
    scene.view_settings.view_transform = "Standard"
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.93, 0.95, 1, 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.5
    scene.world = world
    lo, hi = (np.array(board["bounds"][k]) * MM for k in ("min", "max"))
    centre, reach = (lo + hi) / 2, float(np.linalg.norm(hi - lo))
    for at, power, size in (((-0.5, 0.7, 1.2), 0.9, 0.7), ((0.9, -0.6, 0.8), 0.35, 1.0)):
        light = bpy.data.lights.new("l", "AREA")
        light.energy, light.size = power * reach * reach * 48, reach * size
        o = bpy.data.objects.new("l", light)
        o.location = centre + np.array(at) * reach * 1.6
        look(o, centre)
        scene.collection.objects.link(o)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.clip_start = 0.001
    scene.collection.objects.link(cam)
    scene.camera = cam
    for view, (direction, ortho) in views.items():
        if only and view not in only:
            continue
        d = np.array(direction, float)
        d /= np.linalg.norm(d)
        if ortho:
            cam.data.type = "ORTHO"
            size = (hi - lo) * 1.06
            up_x = abs(d[2]) > 0.9
            span = (size[0], size[1]) if up_x else ((size[0], size[2]) if abs(d[1]) > 0.9 else (size[1], size[2]))
            cam.data.ortho_scale = max(span)
            aspect = span[1] / span[0]
        else:
            cam.data.type = "PERSP"
            cam.data.lens = 70
            aspect = 0.75
        cam.location = centre + d * reach * (2.05 * padding if not ortho else 2)
        look(cam, centre)
        if ortho and abs(d[2]) > 0.9:
            cam.rotation_euler = (0, 0, 0) if d[2] > 0 else (math.pi, 0, 0)
        scene.render.resolution_x, scene.render.resolution_y = width, max(200, round(width * aspect))
        scene.render.filepath = os.path.join(folder or os.path.join(BOARDS, "pictures"), f"{name}-{view}.jpg")
        bpy.ops.render.render(write_still=True)
        print("RENDERED", scene.render.filepath)


VIEWS = {"top": ((0, 0, 1), True), "angle": ((-0.75, -1.0, 0.95), False)}


def finish(board, name, root, views=VIEWS, render_options=None):
    """Exports, then renders. Arguments after `--`: --no-render, --no-export, or view names."""
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if "--no-export" not in args:
        add_markers(board, root)
        export(board, name)
    if "--no-render" not in args:
        render(board, name, views, only=[a for a in args if not a.startswith("--")], **(render_options or {}))

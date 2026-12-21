"""Label a centred KiCad 10 GLB with editable references, without inventing parts.

Run in a fresh Blender process with --background --factory-startup --disable-autoexec
--python-exit-code 1 --python blender_board.py -- WORKDIR.
"""
import hashlib
import json
import math
from pathlib import Path
import struct
import sys
import tempfile

import bpy
from mathutils import Matrix, Vector

MM = .001
LABEL_CLEARANCE = .015 * MM  # Added to the viewer envelope on each annotated face.
MAX_GLB = 50 * 1024 * 1024  # Electron MAX_ASSET_BYTES


def check_glb(path):
    """Check the embedded KiCad profile before the importer can resolve any URI."""
    if path.is_symlink() or not path.is_file() or not 28 <= path.stat().st_size <= MAX_GLB:
        raise ValueError("Expected a local GLB up to 50 MiB")
    with path.open("rb") as stream:
        magic, version, size, count, chunk = struct.unpack("<4sIII4s", stream.read(20))
        if (magic, version, size, chunk) != (b"glTF", 2, path.stat().st_size, b"JSON") or count > size - 28:
            raise ValueError("Invalid GLB header")
        doc = json.loads(stream.read(count))
        binary, kind = struct.unpack("<I4s", stream.read(8))
    buffers = doc["buffers"]
    if (kind != b"BIN\0" or binary != size - 28 - count or len(buffers) != 1
            or not 0 < buffers[0]["byteLength"] <= binary
            or any("uri" in item for item in buffers + doc.get("images", []))
            or doc.get("cameras") or "KHR_lights_punctual" in doc.get("extensionsUsed", [])):
        raise ValueError("Expected one embedded GLB with no external resources, cameras or lights")


def board_bounds(scene, board):
    meshes = [o for o in scene.objects if o.type == "MESH"]
    # KiCad puts the board layers directly under the assembly root. Daughter
    # boards can overhang the parent and their STEP meshes also end in _PCB.
    layers = [o for o in meshes if o.parent is None or o.parent.parent is None]
    pcb = [o for o in layers if o.data.name.split(".")[0].endswith("_PCB")]
    if not pcb:
        raise ValueError("Missing KiCad PCB substrate mesh")

    def bounds(objects, axis):
        coords = [(o.matrix_world @ Vector(v))[axis] for o in objects for v in o.bound_box]
        if not all(map(math.isfinite, coords)):
            raise ValueError("Non-finite CAD bounds")
        return min(coords), max(coords)

    for axis, name in enumerate(("widthMm", "heightMm")):
        half = float(board[name]) * MM / 2
        lo, hi = bounds(pcb, axis)
        if not 0 < half < math.inf or max(abs(lo + half), abs(hi - half)) > .05 * MM:
            raise ValueError(f"KiCad {name} or centre differs from the GLB by more than 0.05 mm")
    # The substrate alone omits the outer copper and mask. Check nominal
    # thickness only when KiCad exported both outer soldermask surfaces.
    masks = [o for o in layers if o.data.name.split(".")[0].endswith("_soldermask")]
    thickness = float(board["thicknessMm"]) * MM
    if not 0 < thickness < math.inf:
        raise ValueError("Invalid KiCad thicknessMm")
    if masks:
        bottom, top = bounds(masks, 2)
        lo, hi = bounds(pcb, 2)
        if bottom < lo and top > hi and abs(top - bottom - thickness) > .05 * MM:
            raise ValueError("KiCad thicknessMm differs from the mask span by more than 0.05 mm")
    return [bounds(meshes, axis) for axis in range(3)]


def label_board(scene, board, z):
    group = bpy.data.collections.new("Reference labels · annotations")
    scene.collection.children.link(group)
    inks = {}
    for present, name, rgb in ((True, "Model present", (.1, 1., .88)),
                               (False, "Model missing", (1., .36, .025))):
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = (*rgb, 1)
        inks[present] = mat

    for c in board["components"]:
        ref = c["ref"]
        if not ref.strip() or not ref.isprintable() or len(ref) > 64 or c["side"] not in ("top", "bottom"):
            raise ValueError("Invalid component reference or side")
        x, y = c["x"] * MM, c["y"] * MM
        if not all(map(math.isfinite, (x, y))):
            raise ValueError("Non-finite component location")
        top = c["side"] == "top"
        font = bpy.data.curves.new(ref, "FONT")
        font.body = ref
        font.align_x = font.align_y = "CENTER"
        font.resolution_u = 4
        font.materials.append(inks[c["hasModel"]])
        obj = bpy.data.objects.new("Ref " + ref, font)
        group.objects.link(obj)
        # KiCad +X right/+Y up in mm. Blender's importer already mapped glTF Y to Z.
        obj.location = (x, y, z[1] + LABEL_CLEARANCE if top else z[0] - LABEL_CLEARANCE)
        obj.rotation_euler.x = 0 if top else math.pi
        obj.scale = (MM * min(1.2, 5 / len(ref)),) * 3
        obj["reference"] = ref
        obj["hasModel"] = c["hasModel"]
    return group


def fit_callout(obj, envelope):
    """Keep viewer glyphs inside the physical XY extents, preserving the CAD anchor."""
    basis = obj.matrix_world.to_3x3()
    corners = [basis @ Vector(v) for v in obj.bound_box]
    factor, delta = 1., Vector((0, 0, 0))
    for axis, (lo, hi) in enumerate(envelope[:2]):
        span = max(v[axis] for v in corners) - min(v[axis] for v in corners)
        if span > 0:
            factor = min(factor, .99 * (hi - lo) / span)
    for axis, (lo, hi) in enumerate(envelope[:2]):
        start = obj.location[axis] + factor * min(v[axis] for v in corners)
        end = obj.location[axis] + factor * max(v[axis] for v in corners)
        margin = min(.001 * MM, (hi - lo) * .004)
        delta[axis] = max(lo + margin - start, min(0, hi - margin - end))
    if delta.length or factor < 1:
        obj.data.transform(Matrix.Translation(basis.inverted() @ delta) @ Matrix.Scale(factor, 4))
        obj["edgeCallout"] = True


def build(work):
    source = work / "board.json"
    if source.is_symlink() or not source.is_file() or source.stat().st_size > 10_000_000:
        raise ValueError("Expected a local board.json up to 10 MB")
    raw = source.read_bytes()
    board = json.loads(raw)
    cad = work / "cad.glb"
    check_glb(cad)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(cad), import_pack_images=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.length_unit = "MILLIMETERS"
    bpy.context.view_layer.update()
    envelope = board_bounds(scene, board)
    # Include electrical changes in the content-addressed GLB even for equal geometry.
    root = next(obj for obj in scene.objects if obj.parent is None)
    root["blazeBoardSha256"] = hashlib.sha256(raw).hexdigest()
    labels = label_board(scene, board, envelope[2])
    bpy.ops.object.select_all(action="DESELECT")
    for area in bpy.context.screen.areas:
        if area.type == "VIEW_3D":
            space = area.spaces.active
            space.clip_start = .01 * MM
            space.region_3d.view_distance = max(abs(v) for pair in envelope for v in pair) * 4
            space.region_3d.view_rotation = (1, 0, 0, 0)
            space.region_3d.view_perspective = "ORTHO"
            space.shading.color_type = "MATERIAL"
            space.overlay.show_overlays = False

    with tempfile.TemporaryDirectory(dir=work) as tmp:
        blend, glb = Path(tmp) / "board.blend", Path(tmp) / "board.glb"
        bpy.ops.wm.save_as_mainfile(filepath=str(blend), compress=True)
        # Keep editable font objects in the saved project. Only bake for the viewer.
        if labels.objects:
            for label in labels.objects:
                label.select_set(True)
            bpy.context.view_layer.objects.active = labels.objects[0]
            bpy.ops.object.convert(target="MESH")
            for label in labels.objects:
                fit_callout(label, envelope)
        bpy.ops.export_scene.gltf(filepath=str(glb), export_format="GLB", export_yup=True,
                                  export_animations=False, export_extras=True,
                                  export_lights=False, export_cameras=False)
        check_glb(glb)
        glb.replace(work / glb.name)
        blend.replace(work / blend.name)


if __name__ == "__main__":
    build(Path(sys.argv[sys.argv.index("--") + 1]).resolve(strict=True))

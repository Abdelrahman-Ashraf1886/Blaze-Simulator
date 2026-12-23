"""Build the UE import set, optional review .blend, GLB and Cycles views.

blender -b --factory-startup --python-exit-code 1 -P scripts/alamein/world/blender_campus.py
Append -- --review --render ENG1 ENG7 to produce offline review files.
"""

import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from campus import create
from campus_surface import textures
from campus_mesh import ANGLE, IDS, PALETTE, REVISION, ROOT, SOURCE, digest, pose, REGISTRATION

DEFAULT = ROOT / "unreal-renderer/Intermediate/Alamein"
# Positions in the local Engineering frame. ENG7 instead uses the stored V8 camera.
VIEWS = {
    "ENG1": ((-1.72, 34.21, 2.14), (-8.22, 24.7, 6.83), 16.8),
    "ENG2": ((-1.68, 21.89, 2.03), (-7.5, 29.55, 9.5), 13.7),
    "ENG3": ((0.55, 1.03, 2.36), (3, 14.11, 3.03), 17.8),
    "ENG4": ((-4.95, 13.19, 2.27), (-8.75, 23.44, 2), 16.3),
    "ENG5": ((2.22, 7, 2.07), (-4.3, 11.43, 10.8), 13.7),
    "ENG6": ((10.43, -24.82, 1.56), (2.9, -2, 11.72), 22),
    "ENG7": None,
    "Campus": ((257, -283, 252), (-136, 132, 1), 40),
    "Medical": ((-29, 303, 19), (-52, 217, 8), 31),
    "Gate": ((-324, 365, 4), (-315, 310, 5), 29),
}


def material(name):
    data = list(PALETTE[name])
    rgb = [((int(data[0][i : i + 2], 16) / 255 + 0.055) / 1.055) ** 2.4 for i in (0, 2, 4)]
    metal = data[2] if len(data) > 2 else 0
    alpha = data[3] if len(data) > 3 else 1
    glow = data[4] if len(data) > 4 else 0
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.diffuse_color = (*rgb, alpha)
    surface = mat.node_tree.nodes.get("Principled BSDF")
    surface.inputs["Base Color"].default_value = (*rgb, 1)
    surface.inputs["Metallic"].default_value = metal
    surface.inputs["Roughness"].default_value = data[1]
    surface.inputs["Alpha"].default_value = alpha
    surface.inputs["Emission Color"].default_value = (*rgb, 1)
    surface.inputs["Emission Strength"].default_value = glow
    if alpha < 1:
        mat.surface_render_method = "DITHERED"
    return mat, dict(linear=rgb, roughness=data[1], metal=metal, opacity=alpha, emission=glow)


def generate(s, out):
    materials, values = {}, {}
    for name in PALETTE:
        materials[name], values[name] = material(name)
        textures(name, materials[name], values[name], out)
    objects = {}
    records = []
    for key, mesh in sorted(s.meshes.items()):
        pivot = s.pivot(key)
        points = [tuple((a - b) for a, b in zip(point, pivot)) for point in mesh.points]
        data = bpy.data.meshes.new(key)
        data.from_pydata(points, [], mesh.faces)
        if data.validate(verbose=True):
            raise ValueError("Invalid source geometry " + key)
        slots = list(dict.fromkeys(mesh.finishes))
        for mat in slots:
            data.materials.append(materials[mat])
        data.polygons.foreach_set("material_index", [slots.index(mat) for mat in mesh.finishes])
        # 1 UV unit per metre. Planar projection per dominant surface normal.
        uv = data.uv_layers.new(name="Metres")
        coords = []
        for f in data.polygons:
            x, y, z = map(abs, f.normal)
            i, j = (0, 1) if z >= max(x, y) else (1, 2) if x > y else (0, 2)
            for v in f.vertices:
                coords.extend((points[v][i], points[v][j]))
        uv.data.foreach_set("uv", coords)
        data.update()
        obj = bpy.data.objects.new(key, data)
        bpy.context.collection.objects.link(obj)
        obj.location = pivot
        objects[key] = obj
        anchors = [s.ids[i] for i, k in s.anchors.items() if k == key]
        bounds = [[min(v), max(v)] for v in zip(*points)]
        placement = pose(pivot)
        record = dict(
            name=key,
            enu=placement,
            yaw=ANGLE,
            bounds=bounds,
            slots=slots,
            entities=anchors,
            triangles=sum(len(f) - 2 for f in mesh.faces),
        )
        records.append(record)
    print(
        "Generated",
        len(records),
        "campus groups,",
        sum(g["triangles"] for g in records),
        "triangles",
        flush=True,
    )
    return objects, dict(
        schema="blaze.campus/1",
        digest=REVISION,
        source=digest(SOURCE),
        registration=digest(REGISTRATION),
        ids=digest(IDS),
        assets=records,
        materials=values,
    )


def export(out, objects, manifest):
    units = bpy.context.scene.unit_settings
    units.system = "METRIC"
    units.scale_length = 0.01
    bpy.ops.object.select_all(action="DESELECT")
    for record in manifest["assets"]:
        name = record["name"]
        obj = objects[name]
        filename = out / (name + ".fbx")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        # Bake centimetres into the vertices. No scene axes/unit conversion
        # at either end. Fbx importer negates Y, placement yaw follows suit.
        original = obj.data
        pivot = obj.location.copy()
        obj.location = (0, 0, 0)
        obj.data = original.copy()
        obj.data.transform(Matrix.Scale(100, 4))
        try:
            status = bpy.ops.export_scene.fbx(
                filepath=str(filename),
                use_selection=True,
                object_types={"MESH"},
                axis_up="Z",
                axis_forward="Y",
                use_space_transform=False,
                apply_unit_scale=True,
                apply_scale_options="FBX_SCALE_NONE",
                global_scale=1,
                bake_anim=False,
                add_leaf_bones=False,
                mesh_smooth_type="FACE",
                use_triangles=True,
            )
            if status != {"FINISHED"}:
                raise RuntimeError(name)
            record["sha256"] = sha256(filename.read_bytes()).hexdigest()
        finally:
            copy = obj.data
            obj.data = original
            bpy.data.meshes.remove(copy)
            obj.location = pivot
            obj.select_set(False)
    units.scale_length = 1.0
    (out / "scene.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


def light(scene):
    scene.world = bpy.data.worlds.new("North coast")
    scene.world.use_nodes = True
    nodes = scene.world.node_tree.nodes
    sky = nodes.new("ShaderNodeTexSky")
    sky.sky_type = "NISHITA"
    sky.sun_disc = False
    sky.sun_elevation = math.radians(44)
    sky.sun_rotation = math.radians(148)
    sky.dust_density = 0.65
    scene.world.node_tree.links.new(sky.outputs[0], nodes.get("Background").inputs[0])
    nodes.get("Background").inputs[1].default_value = 0.20
    bpy.ops.object.light_add(type="SUN", location=(0, 0, 80))
    sun = bpy.context.object
    sun.data.energy = 4.2
    sun.data.angle = 0.035
    sun.rotation_euler = Vector((0.55, 0.62, -0.93)).to_track_quat("-Z", "Y").to_euler()
    for x, y, z, w, power in (
        (0, 3, 4.45, 6, 410),
        (2, 12, 4.49, 9, 850),
        (-6, 18, 4.49, 9, 520),
        (-7, 29, 23.8, 12, 2200),
        (0, 10, 23.7, 8, 1450),
    ):
        bpy.ops.object.light_add(type="AREA", location=(x, y, z))
        bpy.context.object.data.energy = power
        bpy.context.object.data.shape = "DISK"
        bpy.context.object.data.size = w


def review(out, objects, args):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = args.samples
    scene.cycles.max_bounces = 5
    scene.cycles.transparent_max_bounces = 14
    scene.cycles.use_denoising = args.denoise
    scene.cycles.seed = 31
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    if args.review:
        bpy.ops.object.select_all(action="SELECT")
        bpy.ops.export_scene.gltf(
            filepath=str(out / "Alamein.glb"),
            export_format="GLB",
            use_selection=True,
            export_cameras=False,
            export_lights=False,
        )
    light(scene)
    for name, settings in VIEWS.items():
        bpy.ops.object.camera_add()
        cam = bpy.context.object
        cam.name = name
        if name == "ENG7":
            path = ROOT / "documentation/alamein/evidence/ENG7-settings.json"
            ref = json.loads(path.read_text())["paired_settings"]
            world = Matrix.Translation((425.59231, 107.27964, 0)) @ Matrix.Rotation(ANGLE, 4, "Z")
            cam.matrix_world = world.inverted() @ Matrix(ref["matrix_world"])
            cam.data.lens = ref["lens_mm"]
        else:
            eye, target, cam.data.lens = settings
            cam.location = eye
            cam.rotation_euler = (Vector(target) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()
        cam.data.clip_end = 3000
        cam.data.sensor_width = 36
    for name in args.render:
        scene.camera = bpy.data.objects[name]
        scene.render.resolution_x, scene.render.resolution_y = (
            (args.size * 3 // 4, args.size) if name.startswith("ENG") else (args.size, args.size * 9 // 16)
        )
        scene.view_settings.exposure = 0.57 if name in ("ENG1", "ENG2", "ENG3", "ENG4", "ENG5") else -0.14
        scene.render.filepath = str(out / (name + ".png"))
        bpy.ops.render.render(write_still=True)
    if args.review:
        scene.camera = bpy.data.objects["ENG7"]
        scene.render.resolution_x, scene.render.resolution_y = 768, 1024
        scene.view_settings.exposure = -0.14
        bpy.context.preferences.filepaths.save_version = 0
        bpy.ops.wm.save_as_mainfile(filepath=str(out / "Alamein.blend"), compress=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=DEFAULT)
    parser.add_argument("--review", action="store_true")
    parser.add_argument("--render", choices=list(VIEWS), nargs="+", default=[])
    parser.add_argument("--samples", type=int, default=12)
    parser.add_argument("--size", type=int, default=960)
    parser.add_argument("--skip-fbx", action="store_true")
    parser.add_argument("--denoise", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else [])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    out = args.out.resolve()
    out.mkdir(exist_ok=True, parents=True)
    objects, manifest = generate(create(), out)
    if not args.skip_fbx:
        export(out, objects, manifest)
    if args.review or args.render:
        review(out, objects, args)


if __name__ == "__main__":
    main()

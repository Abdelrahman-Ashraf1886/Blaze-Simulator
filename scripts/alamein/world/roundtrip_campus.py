"""Reopen each staged binary FBX in a clean Blender scene, including its transform."""

import math
from pathlib import Path
import sys
import bpy
import csv
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from verify_campus import DEFAULT, check, check_bounds, ue_location
from campus import create
from campus_mesh import ROOT, local


def run(folder):
    manifest = check(folder)
    source = create()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    maximum = 0
    with (ROOT / "scripts/alamein/viewer/Engineering_route.csv").open() as stream:
        points = [
            Vector(local((float(r["east_m"]), float(r["north_m"]), float(r["floor_nominal_m"]) + 1.4)))
            for r in csv.DictReader(stream)
        ]
    if len(points) != 7:
        raise ValueError("Expected seven Engineering stations")
    nearest = math.inf
    for entry in manifest["assets"]:
        name = entry["name"]
        status = bpy.ops.import_scene.fbx(filepath=str(folder / (name + ".fbx")), use_image_search=False)
        if status != {"FINISHED"}:
            raise ValueError("Cannot load " + name)
        (obj,) = bpy.context.selected_objects
        mesh = obj.data
        if (
            len(mesh.polygons) != entry["triangles"]
            or not mesh.uv_layers
            or len(mesh.vertices) != len(source.meshes[name].points)
        ):
            raise ValueError("Incomplete FBX geometry " + name)
        if {m.name for m in mesh.materials} != set(entry["slots"]):
            raise ValueError("Lost finish on " + name)
        pivot = source.pivot(name)
        actual = [tuple(obj.matrix_world @ v.co) for v in mesh.vertices]
        # These are raw export vertices without weld or reordering.
        for v, p in zip(actual, source.meshes[name].points):
            error = math.dist(tuple(a + b for a, b in zip(v, pivot)), p)
            if not math.isfinite(error) or error > 0.0005:
                raise ValueError(f"{name} vertex differs by {error} m")
            maximum = max(maximum, error)
        if name.startswith("B1_"):
            # This is a visual-route smoke check, not a flight clearance claim.
            world = [tuple(a + b for a, b in zip(v, pivot)) for v in actual]
            tree = BVHTree.FromPolygons(world, [f.vertices[:] for f in mesh.polygons], all_triangles=True)
            for a, b in zip(points, points[1:]):
                if tree.ray_cast(a, (b - a).normalized(), (b - a).length)[0] is not None:
                    raise ValueError(f"Visual obstruction along reference route: {name}")
                steps = math.ceil((b - a).length / 0.05)
                for j in range(steps + 1):
                    nearest = min(nearest, tree.find_nearest(a.lerp(b, j / steps))[3])
        box = list(zip(*(ue_location(v) for v in actual)))
        check_bounds(entry, list(map(min, box)), list(map(max, box)))
        bpy.data.objects.remove(obj, do_unlink=True)
        bpy.data.meshes.remove(mesh)
        for mat in list(bpy.data.materials):
            if not mat.users:
                bpy.data.materials.remove(mat)
    print(f"At 1.40 m above floor, nearest sampled B1 visual surface: {nearest:.4f} m.")
    print(f"Reopened {len(manifest['assets'])} FBXs. Largest vertex error {maximum*1000:.6f} mm.")


if __name__ == "__main__":
    run(Path(sys.argv[sys.argv.index("--") + 1]).resolve() if "--" in sys.argv else DEFAULT)

"""Convert the Poly Haven scene into reusable meshes and matching flight terrain."""
import json
import math
import os
from pathlib import Path
import random

import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = Path(os.environ["BLAZE_FOREST_EXPORT"])
OUTPUT.mkdir(parents=True, exist_ok=True)
SOURCE = Path(bpy.data.filepath).parent
RNG = random.Random(1024)
IDENTITY = Matrix.Identity(4)
FOLIAGE = {
    "pine_proxy_large": ("Pine", 400), "fir_proxy_large": ("Fir", 400),
    "pine_proxy_medium": ("PineMedium", 420), "fir_proxy_medium": ("FirMedium", 420),
    "pine_proxy_small": ("PineSmall", 180), "fir_proxy_small": ("FirSmall", 180),
    "grass_proxy_lod1": ("Grass", 900), "fern_proxy_lod1": ("Fern", 2200),
    "rock_proxy_lod1": ("Rock", 1200), "moss_proxy_lod1": ("Moss", 900),
}
TREES = {
    "Pine": ("pine_trunk_01", "pine_twig_02", 20, 3.6),
    "Fir": ("fir_trunk_03", "fir_twig_main_a", 19, 3.1),
    "PineMedium": ("pine_trunk_02", "pine_twig_03", 9, 2.0),
    "FirMedium": ("fir_trunk_03", "fir_twig_main_b", 8, 1.9),
}
MODELS = {
    "PineSmall": bpy.data.collections["pine_sapling_small"].objects[0].name,
    "FirSmall": bpy.data.collections["fir_sapling_small"].objects[0].name,
    "Grass": "grass_medium_01_mid_a_lod1", "Fern": "fern_02_b_lod1",
    "Rock": "rock_moss_set_01_a_lod1", "Moss": "moss_patch_01_lod1",
}


def write_mesh(name, mesh, transform, surface=None):
    path = OUTPUT / f"{name}.obj"
    mesh.calc_loop_triangles()
    uv = mesh.uv_layers.active
    material_names = [surface or (mat.name if mat else "forest_ground") for mat in mesh.materials] or ["forest_ground"]
    slots = [f"{name}_{idx}" for idx in range(len(material_names))]
    path.with_suffix(".mtl").write_text("".join(f"newmtl {slot}\nKd 1 1 1\n" for slot in slots), encoding="utf-8")
    with path.open("w", encoding="utf-8") as stream:
        stream.write(f"mtllib {name}.mtl\no {name}\ns 1\n")
        for vertex in mesh.vertices:
            p = transform @ vertex.co
            stream.write(f"v {p.x * 100:.4f} {p.y * 100:.4f} {p.z * 100:.4f}\n")
        for loop in mesh.loops:
            p = transform @ mesh.vertices[loop.vertex_index].co
            x, y = uv.data[loop.index].uv if uv and not surface else (p.x / 3, p.y / 3)
            stream.write(f"vt {x:.6f} {y:.6f}\n")
        last = -1
        for triangle in mesh.loop_triangles:
            slot = min(triangle.material_index, len(slots) - 1)
            if slot != last:
                stream.write(f"usemtl {slots[slot]}\n")
                last = slot
            stream.write("f " + " ".join(
                f"{mesh.loops[loop].vertex_index + 1}/{loop + 1}" for loop in triangle.loops) + "\n")
    print(f"{name}: {len(mesh.loop_triangles)} triangles, {material_names}", flush=True)
    return dict(name=name, materials=dict(zip(slots, material_names)))


def forest_ground():
    depsgraph = bpy.context.evaluated_depsgraph_get()
    ground = bpy.data.objects["terrain_main"].evaluated_get(depsgraph)
    tree = BVHTree.FromPolygons(
        [vertex.co for vertex in ground.data.vertices],
        [polygon.vertices[:] for polygon in ground.data.polygons],
    )
    positions = {name: [] for name, _ in FOLIAGE.values()}
    for instance in depsgraph.object_instances:
        if not instance.is_instance or not instance.parent or instance.parent.name != "terrain_main":
            continue
        spec = FOLIAGE.get(instance.object.name)
        if not spec:
            continue
        position, rotation, scale = instance.matrix_world.decompose()
        positions[spec[0]].append((tuple(position), rotation.to_euler().z, tuple(scale)))
    for name, limit in FOLIAGE.values():
        records = positions[name]
        if len(records) > limit:
            positions[name] = RNG.sample(records, limit)

    def height(x, y):
        point, _, _, _ = tree.ray_cast(Vector((x, y, 40)), Vector((0, 0, -1)))
        if point is None:
            raise RuntimeError(f"Missing ground height at {x}, {y}")
        return point.z

    edge = 80
    coordinates = range(-edge, edge + 1, 2)
    samples = [[height(x, y) for x in coordinates] for y in reversed(coordinates)]
    tree_positions = [record[0] for name in TREES for record in positions[name]]
    candidates = []
    for row in range(10, len(samples) - 10):
        y = edge - row * 2
        for col in range(10, len(samples) - 10):
            x = -edge + col * 2
            z = samples[row][col]
            patch = [h for line in samples[row - 1:row + 2] for h in line[col - 1:col + 2]]
            if max(patch) - min(patch) > .35:
                continue
            if any(math.hypot(tx - x, ty - y) < 5 for tx, ty, _ in tree_positions):
                continue
            candidates.append(((x - 23) ** 2 + (y + 48) ** 2, x, y, z))
    if not candidates:
        raise RuntimeError("No clear forest launch point")
    _, x, y, z = min(candidates)
    origin = Vector((x, y, z))
    grid = dict(rows=len(samples), columns=len(samples), cellSizeM=2, cornerM=[-edge - 1 - x, -edge - 1 - y],
                heightsM=[round(h - z, 3) for line in samples for h in line])
    manifest = [write_mesh("Ground", ground.data, Matrix.Translation(-origin), "forest_ground")]
    colliders = []
    for name, records in positions.items():
        world = []
        for position, heading, scale in records:
            p = Vector(position) - origin
            # Keep the original scatter positions and remove small foliage from the launch pad.
            if p.xy.length < 2.2:
                continue
            world.append([list(p), heading, list(scale)])
            if name in TREES:
                tall = {"Pine": 20, "Fir": 19, "PineMedium": 9, "FirMedium": 8}[name] * abs(scale[2])
                radius = (0.24 if name in ("Pine", "Fir") else 0.13) * max(abs(scale[0]), abs(scale[1]))
                colliders.append((p.xy.length, list(p), radius, tall))
        positions[name] = world
    grid["trunks"] = [
        dict(base=[round(v, 3) for v in p], radius=round(r, 3), height=round(h, 3))
        for _, p, r, h in sorted(colliders)[:48]
    ]
    (ROOT / "src/domain/pine-forest-terrain.json").write_text(
        json.dumps(grid, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"Forest launch {tuple(origin)}, instances {sum(map(len, positions.values()))}", flush=True)
    return manifest, positions


def reduced_mesh(source, target_faces):
    mesh = bpy.data.objects[source].data
    clone = bpy.data.objects.new("Blaze reduction", mesh)
    bpy.context.scene.collection.objects.link(clone)
    decimate = clone.modifiers.new("Real-time level of detail", "DECIMATE")
    decimate.ratio = min(1, target_faces / len(mesh.polygons))
    graph = bpy.context.evaluated_depsgraph_get()
    bpy.context.view_layer.update()
    result = clone.evaluated_get(graph).data.copy()
    bpy.data.objects.remove(clone, do_unlink=True)
    return result


def assemble_tree(name, trunk_source, twig_source, height, spread):
    trunk = reduced_mesh(trunk_source, 2800)
    twig = reduced_mesh(twig_source, 160)
    vertices, faces, uvs, indices = [], [], [], []
    materials = []

    def add(mesh, transform):
        offset = len(vertices)
        vertices.extend(transform(vertex.co) for vertex in mesh.vertices)
        uv = mesh.uv_layers.active
        for polygon in mesh.polygons:
            mat = mesh.materials[polygon.material_index]
            if mat not in materials:
                materials.append(mat)
            indices.append(materials.index(mat))
            faces.append([offset + index for index in polygon.vertices])
            uvs.extend(tuple(uv.data[index].uv) if uv else (0, 0) for index in polygon.loop_indices)

    bottom = min(v.co.z for v in trunk.vertices)
    tallest = max(v.co.z for v in trunk.vertices)
    add(trunk, lambda p: (p.x, p.y, (p.z - bottom) * height / (tallest - bottom)))
    center = sum((v.co for v in twig.vertices), Vector()) / len(twig.vertices)
    fir = "Fir" in name
    for layer in range(12):
        fraction = layer / 12
        z = height * ((.21 if fir else .37) + fraction * (.76 if fir else .61))
        radius = spread * ((1 - fraction) ** (.76 if fir else .48))
        for branch in range(6 if layer < 8 else 4):
            angle = branch * 2.4 + layer * .8 + RNG.uniform(-.18, .18)
            direction = Vector((math.cos(angle), math.sin(angle), 0))
            for distance in (.38, .76):
                position = direction * (radius * distance) + Vector((0, 0, z + RNG.uniform(-.23, .23)))
                rotation = Matrix.Rotation(angle - math.pi / 2, 3, "Z") @ Matrix.Rotation(RNG.uniform(-.28, .28), 3, "X")
                scale = (.56 + radius * .27) * RNG.uniform(.82, 1.15)
                add(twig, lambda p: position + rotation @ ((p - center) * scale))

    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    uv = mesh.uv_layers.new()
    for loop, value in zip(mesh.loops, uvs):
        uv.data[loop.index].uv = value
    for mat in materials:
        mesh.materials.append(mat)
    for polygon, index in zip(mesh.polygons, indices):
        polygon.material_index = index
    result = write_mesh(name, mesh, IDENTITY)
    for temporary in (trunk, twig, mesh):
        bpy.data.meshes.remove(temporary)
    return result


manifest, placement = forest_ground()
for name, source in MODELS.items():
    mesh = reduced_mesh(source, 2500)
    manifest.append(write_mesh(name, mesh, IDENTITY))
    bpy.data.meshes.remove(mesh)
for name, prototype in TREES.items():
    manifest.append(assemble_tree(name, *prototype))
(OUTPUT / "forest.json").write_text(json.dumps(dict(meshes=manifest, placement=placement, textures=str(SOURCE / "textures"))), encoding="utf-8")

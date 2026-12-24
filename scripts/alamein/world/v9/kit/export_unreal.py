"""Write what Unreal needs to rebuild the V9 campus: one GLB for each mesh and a layout file.

blender -b --factory-startup --python-exit-code 1 -P export_unreal.py -- ../../../../../unreal-renderer/campus_v9
"""
import json, math, pathlib, runpy, sys
HERE = pathlib.Path(__file__).parent; OUT = pathlib.Path(sys.argv[sys.argv.index('--') + 1]).resolve(); (OUT / 'meshes').mkdir(parents=True, exist_ok=True); sys.argv = sys.argv[:sys.argv.index('--') + 1] + [str(OUT)]
g = runpy.run_path(str(HERE / 'campus_kit.py')); import bpy
from mathutils import Matrix
K, L = g['K'], g['L']; bpy.context.view_layer.update(); movers = {m['id'] for m in g['MOVERS']}
r = lambda v, n=4: [round(x, n) for x in v]; meshes, places, used = {}, {}, set()


def write(name, pieces, label):
    """Join pieces (mesh, matrix) into one mesh and save it. Unreal then needs one asset and one draw for each part."""
    obs = []
    for me, mx in pieces: ob = bpy.data.objects.new(name, me.copy()); ob.matrix_world = mx; bpy.context.scene.collection.objects.link(ob); obs.append(ob)
    bpy.ops.object.select_all(action='DESELECT'); [o.select_set(True) for o in obs]; bpy.context.view_layer.objects.active = obs[0]
    if len(obs) > 1: bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active; ob.name = ob.data.name = name; ob.data.transform(ob.matrix_world); ob.matrix_world = Matrix(); v = [tuple(p.co) for p in ob.data.vertices]
    bpy.ops.export_scene.gltf(filepath=str(OUT / 'meshes' / f'{name}.glb'), use_selection=True, export_image_format='NONE', export_yup=True)
    used.update(m.name for m in ob.data.materials); meshes[name] = dict(label=label, triangles=sum(len(p.vertices) - 2 for p in ob.data.polygons), min=r([min(p[i] for p in v) for i in range(3)]), max=r([max(p[i] for p in v) for i in range(3)])); bpy.data.objects.remove(ob)


for ob in [o for o in bpy.context.scene.objects if o.type == 'MESH' and o.parent is None and o.name.split('.')[0] not in movers]:
    part = ob.data.name if ob.data.name in L.parts else None; name = part or ob.name.replace('.', '_')
    places.setdefault(name, []).append([*r(ob.location, 3), round(math.degrees(ob.rotation_euler.z), 3), *r(ob.scale)])
    if not part and name not in meshes: write(name, [(ob.data, Matrix())], ob['label'])
for name, p in L.parts.items():          # every part, also those that only move
    made = L.place(name); bpy.context.view_layer.update(); write(name, [(o.data, o.matrix_world.copy()) for o in made.values()], p.label); [bpy.data.objects.remove(o) for o in made.values()]
doc = dict(schema='blaze.campus-v9-unreal/1', units='metres, east, north, up; yaw counterclockwise in degrees. Unreal: (x, -y, z) * 100 and -yaw', columns='x y z yaw sx sy sz'.split(),
           unique=sorted(k for k in places if k not in L.parts), materials={k: dict(color=K.MATERIALS[k][0], roughness=K.MATERIALS[k][1], metallic=K.MATERIALS[k][2]) for k in sorted(used)}, meshes=dict(sorted(meshes.items())), placements=dict(sorted(places.items())))
(OUT / 'layout.json').write_text(json.dumps(doc, separators=(',', ':')).replace('],"', '],\n"').replace('},"', '},\n"') + '\n')
print('MESHES', len(meshes), 'PLACED', sum(map(len, places.values())), 'MATERIALS', len(used), 'TRIS', sum(meshes[k]['triangles'] * len(v) for k, v in places.items()))

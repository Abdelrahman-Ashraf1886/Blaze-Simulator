"""Grey model from campus_v9.json. blender -b --factory-startup --python-exit-code 1 -P massing.py -- OUT_DIR"""
import bpy, json, math, pathlib, sys
from mathutils import Vector
from mathutils.geometry import tessellate_polygon
HERE = pathlib.Path(__file__).parent; OUT = pathlib.Path(sys.argv[sys.argv.index('--') + 1]); OUT.mkdir(parents=True, exist_ok=True)
D = json.loads((HERE / 'campus_v9.json').read_text())
bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene
COL = dict(built=(.78, .76, .72), unfinished=(.52, .50, .47), construction=(.62, .53, .42), temporary=(.35, .45, .6), asphalt=(.075, .075, .08), grass=(.07, .16, .045), paving=(.45, .36, .3), water=(.03, .08, .1), sport=(.05, .2, .06), sand=(.55, .43, .28), wall=(.7, .66, .58))
def mat(n):
    m = bpy.data.materials.get(n)
    if not m:
        m = bpy.data.materials.new(n); m.use_nodes = True; p = m.node_tree.nodes['Principled BSDF']; p.inputs['Base Color'].default_value = (*COL[n], 1); p.inputs['Roughness'].default_value = .85
    return m
def prism(name, outline, holes, z0, z1, m, coll):
    loops = [outline, *holes]; V, F = [], []
    tris = tessellate_polygon([[Vector((*p, 0)) for p in l] for l in loops]); n = sum(map(len, loops))
    for z in ((z0, z1) if z1 > z0 else (z1,)): V += [(*p, z) for l in loops for p in l]
    top = n if z1 > z0 else 0
    F += [tuple(i + top for i in t) for t in tris]
    if z1 > z0:
        F += [tuple(reversed(t)) for t in tris]; o = 0
        for l in loops:
            F += [(o + i, o + (i + 1) % len(l), n + o + (i + 1) % len(l), n + o + i) for i in range(len(l))]; o += len(l)
    me = bpy.data.meshes.new(name); me.from_pydata(V, [], F); me.validate(); me.materials.append(mat(m)); ob = bpy.data.objects.new(name, me); coll.objects.link(ob)
    bpy.context.view_layer.objects.active = ob; ob.select_set(True); bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.mesh.normals_make_consistent(inside=False); bpy.ops.object.mode_set(mode='OBJECT'); ob.select_set(False)
    if z1 <= z0 and me.polygons[0].normal.z < 0: me.flip_normals()
    return ob
def coll(n): c = bpy.data.collections.new(n); sc.collection.children.link(c); return c
cb, cg = coll('Buildings'), coll('Ground')
S = 1200; prism('sand', [[-S, -S - 100], [S + 300, -S - 100], [S + 300, S], [-S, S]], [], 0, 0, 'sand', cg)
# Overlapping areas get slightly different heights, so they do not flicker.
for i, g in enumerate(D['ground']): prism(g['id'], g['outline'], g['holes'], g['z_m'] + i * .004, g['z_m'] + i * .004, g['kind'], cg)
for b in D['buildings']:
    ob = prism(b['id'], b['outline'], b['holes'], b['base_m'], b['top_m'], b['state'], cb)
    for k in ('use', 'state', 'use_confidence', 'height_basis'): ob[k] = b[k]
W = D['wall']['outline']
for i, a in enumerate(W):
    c = W[(i + 1) % len(W)]; dx, dy = c[0] - a[0], c[1] - a[1]; L = math.hypot(dx, dy); nx, ny = -dy / L * .15, dx / L * .15
    # Openings at the two gates.
    def solid(t0, t1): prism(f'wall-{i}-{t0:.2f}', [[a[0] + dx * t0 + nx, a[1] + dy * t0 + ny], [a[0] + dx * t1 + nx, a[1] + dy * t1 + ny], [a[0] + dx * t1 - nx, a[1] + dy * t1 - ny], [a[0] + dx * t0 - nx, a[1] + dy * t0 - ny]], [], 0, D['wall']['height_m'], 'wall', cb)
    gate = None
    for b in D['buildings']:
        if b['id'] in ('G', 'GN'):
            x = sum(p[0] for p in b['outline']) / len(b['outline']); y = sum(p[1] for p in b['outline']) / len(b['outline']); t = ((x - a[0]) * dx + (y - a[1]) * dy) / L / L
            if 0 < t < 1 and abs((x - a[0]) * -dy + (y - a[1]) * dx) / L < 25: gate = (max(0, t - 26 / L), min(1, t + 26 / L))
    if gate: solid(0, gate[0]); solid(gate[1], 1)
    else: solid(0, 1)
w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True; w.node_tree.nodes['Background'].inputs[0].default_value = (.55, .7, .9, 1); w.node_tree.nodes['Background'].inputs[1].default_value = .45
su = bpy.data.objects.new('Sun', bpy.data.lights.new('Sun', 'SUN')); su.data.energy = 3.2; su.data.angle = .01; su.rotation_euler = (math.radians(42), 0, math.radians(35)); sc.collection.objects.link(su)
def cam(n, eye, at, lens=None, ortho=None):
    c = bpy.data.objects.new(n, bpy.data.cameras.new(n)); c.location = eye; c.data.clip_end = 6000
    c.rotation_euler = (Vector(at) - Vector(eye)).to_track_quat('-Z', 'Y').to_euler()
    if ortho: c.data.type = 'ORTHO'; c.data.ortho_scale = ortho; c.rotation_euler = (0, 0, 0)
    else: c.data.lens = lens
    sc.collection.objects.link(c); return c
cams = [cam('Plan', (135, -55, 900), (135, -55, 0), ortho=860), cam('South', (-190, -560, 300), (130, -40, 0), 34), cam('Garden', (330, -60, 75), (265, 130, 8), 26), cam('Hospital', (-120, -420, 70), (20, -240, 8), 28)]
sc.render.engine = 'CYCLES'; sc.cycles.samples = 24; sc.cycles.use_denoising = False; sc.view_settings.view_transform = 'Filmic'; sc.view_settings.exposure = .3; sc.render.image_settings.file_format = 'JPEG'; sc.render.image_settings.quality = 90
for c in cams:
    sc.render.resolution_x, sc.render.resolution_y = (1240, 1000) if c.name == 'Plan' else (1500, 900); sc.camera = c; sc.render.filepath = str(OUT / f'{c.name}.jpg'); bpy.ops.render.render(write_still=True)
bpy.ops.wm.save_as_mainfile(filepath=str(OUT / 'campus_v9_grey.blend'))
bpy.ops.export_scene.gltf(filepath=str(OUT / 'campus_v9_grey.glb'), export_apply=True)
print('TRIS', sum(len(p.vertices) - 2 for o in bpy.data.objects if o.type == 'MESH' for p in o.data.polygons), 'OBJECTS', len([o for o in bpy.data.objects if o.type == 'MESH']))

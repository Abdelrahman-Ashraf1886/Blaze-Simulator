"""Make the eight animated students of step 05 with MPFB (MakeHuman) in Blender. The add-on is GPL, what it makes is CC0; every asset used is CC0.

    set BLENDER_USER_RESOURCES to the folder that holds the MPFB add-on and the "makehuman_system_assets" pack, then
    blender -b --factory-startup --python-exit-code 1 -P make_people.py            all eight
    blender -b --factory-startup --python-exit-code 1 -P make_people.py -- 5 8     only these

Writes people/student_N.fbx (mesh and bones), student_N_walk.fbx, student_N_idle.fbx, textures and people.json. Outfits follow STUDENTS in the kit. The
clips come from people_walk.py; people.json holds the length of two steps. For a new walk only, use make_walk.py: it needs no MPFB.
"""
import importlib, json, math, pathlib, sys
import bpy
from mathutils import Vector
HERE = pathlib.Path(__file__).resolve().parent; sys.path.insert(0, str(HERE)); import people_walk as W; FPS, WALK, IDLE = W.FPS, W.WALK, W.IDLE; OUT = HERE / 'people'; (OUT / 'textures').mkdir(parents=True, exist_ok=True)
bpy.ops.preferences.addon_enable(module='bl_ext.user_default.mpfb'); service = lambda file, name: getattr(importlib.import_module(f'bl_ext.user_default.mpfb.services.{file}'), name)
Human, Target, Data = service('humanservice', 'HumanService'), service('targetservice', 'TargetService'), pathlib.Path(service('locationservice', 'LocationService').get_user_data())
MAN, WOMAN = 1.0, 0.0
PEOPLE = {   # gender, race (african, asian, caucasian), weight, skin, hair, clothes, shoes, cloth colour of dress and scarf
    1: (MAN, (.25, .1, .65), .5, 'young_caucasian_male2', 'short02', 'male_casualsuit06', 'shoes05', None, None),
    2: (MAN, (.3, .1, .6), .55, 'young_caucasian_male', 'short04', 'male_casualsuit05', 'shoes03', None, None),
    3: (MAN, (.75, 0, .25), .5, 'young_african_male', 'short01', 'male_casualsuit01', 'shoes02', None, None),
    4: (MAN, (.2, .2, .6), .6, 'young_caucasian_male2', 'short04', 'male_casualsuit03', 'shoes04', None, None),
    5: (WOMAN, (.25, .1, .65), .5, 'young_caucasian_female', None, None, 'shoes05', 'b58088', 'e9e6df'),
    6: (WOMAN, (.3, .1, .6), .5, 'young_caucasian_female2', None, 'male_casualsuit02', 'shoes06', None, '8b8f94'),
    7: (MAN, (.6, .1, .3), .5, 'young_african_male', 'short01', 'male_casualsuit04', 'shoes05', None, None),
    8: (WOMAN, (.4, .1, .5), .52, 'young_caucasian_female', None, None, 'shoes03', '6b5340', '2c2c30'),
}


# The maker's logo on three shirts: middle x, y from the top and radius, in 512ths of the picture.
LOGOS = dict(male_casualsuit02=[(286, 90, 42)], male_casualsuit04=[(285, 85, 34)], male_casualsuit06=[(126, 71, 28), (273, 83, 47), (380, 85, 8)])


def plain(i, spots):
    """Paint out a logo with the colour and grain of the cloth around it."""
    import numpy as np
    w, h = i.size; a = np.empty(w * h * 4, np.float32); i.pixels.foreach_get(a); a = a.reshape(h, w, 4); yy, xx = np.mgrid[0:h, 0:w]
    for x, y, r in spots:
        d = np.hypot(xx / w * 512 - x, (1 - yy / h) * 512 - y); ring = (d > r) & (d < r * 1.12); cloth = np.median(a[ring][:, :3], 0); inside = d < r * 1.05; m = np.clip((1.05 - d[inside] / r) * 12, 0, 1)[:, None]; grain = (np.random.default_rng(1).random((int(inside.sum()), 1)) - .5) * .03; a[inside, :3] = a[inside, :3] * (1 - m) + (cloth + grain) * m
    i.pixels.foreach_set(np.clip(a, 0, 1).astype(np.float32).ravel()); i.update()


def picture(image, name, size):
    path = OUT / 'textures' / f'{name}.jpg'
    if not path.exists():
        i = bpy.data.images.load(image, check_existing=False); plain(i, LOGOS[name]) if name in LOGOS else None; i.scale(min(size, i.size[0]), min(size, i.size[1])); s = bpy.context.scene.render.image_settings; s.file_format, s.quality, s.color_mode = 'JPEG', 90, 'RGB'; bpy.context.scene.view_settings.view_transform = 'Standard'; i.save_render(str(path)); bpy.data.images.remove(i)
    return name


def cut(image, name, size):          # hair, brows and lashes need their see-through part
    path = OUT / 'textures' / f'{name}.png'
    if not path.exists(): i = bpy.data.images.load(image, check_existing=False); i.scale(min(size, i.size[0]), min(size, i.size[1])); i.filepath_raw = str(path); i.file_format = 'PNG'; i.save(); bpy.data.images.remove(i)
    return name


def texture_of(folder, key='diffuseTexture'):
    for m in sorted((Data / folder).glob('*.mhmat')):
        for line in m.read_text(encoding='utf8', errors='replace').splitlines():
            if line.split()[:1] == [key]: return str(m.parent / line.split(maxsplit=1)[1].strip())


def shell(body, name, groups, material, puff, keep=lambda v: True):
    """A garment from the helper shapes of the base body, with its bone weights."""
    ids = {body.vertex_groups[g].index for g in groups}; inside = {v.index for v in body.data.vertices if any(g.group in ids and g.weight > .5 for g in v.groups) and keep(v.co)}
    o = body.copy(); o.data = body.data.copy(); o.name = name; bpy.context.scene.collection.objects.link(o); import bmesh; b = bmesh.new(); b.from_mesh(o.data); b.verts.ensure_lookup_table(); bmesh.ops.delete(b, geom=[v for v in b.verts if v.index not in inside], context='VERTS'); b.normal_update()
    for v in b.verts: v.co += v.normal * puff
    b.to_mesh(o.data); b.free(); o.data.materials.clear(); o.data.materials.append(material); o.data.polygons.foreach_set('material_index', [0] * len(o.data.polygons)); return o


def make(number):
    gender, race, weight, skin, hair, clothes, shoes, dress, scarf = PEOPLE[number]; bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.preferences.addon_enable(module='bl_ext.user_default.mpfb'); scene = bpy.context.scene; scene.render.fps = FPS; name = f'student_{number}'; slots = {}
    macro = Target.get_default_macro_info_dict(); macro.update(gender=gender, age=.42, muscle=.5, weight=weight, height=.5, proportions=.6, race=dict(african=race[0], asian=race[1], caucasian=race[2]))
    body = Human.create_human(macro_detail_dict=macro, scale=.1, feet_on_ground=True); body.name = name; Target.bake_targets(body); rig = Human.add_builtin_rig(body, 'game_engine'); parts = [body]
    def material(key, **info): m = bpy.data.materials.get(f'{key}') or bpy.data.materials.new(f'{key}'); slots[key] = info; return m
    def only(o, m): o.data.materials.clear(); o.data.materials.append(m); o.data.polygons.foreach_set('material_index', [0] * len(o.data.polygons))
    def wear(folder, key, kind, info):
        path = next(iter(sorted((Data / folder).glob('*.mhclo')))); o = Human.add_mhclo_asset(str(path), body, asset_type=kind, subdiv_levels=0, material_type='NONE'); only(o, material(key, **info)); parts.append(o); return o
    names = [g.name for g in body.vertex_groups]
    if number == min(CHOSEN): print('GROUPS', [n for n in names if 'helper' in n.lower() or n in ('body', 'HelperGeometry', 'JointCubes')])
    s = f'skins/{skin}'; only(body, material(f'skin_{skin}', texture=picture(texture_of(s), skin, 1024), roughness=.55, kind='skin'))
    eye = wear('eyes/low-poly', 'eyes', 'Eyes', dict(texture=picture(str(Data / 'eyes/materials/brown_eye.png'), 'eye_brown', 256), roughness=.15, kind='cloth'))
    wear('eyebrows/eyebrow001', 'eyebrows', 'Eyebrows', dict(texture=cut(texture_of('eyebrows/eyebrow001'), 'eyebrow001', 256), roughness=.9, kind='hair'))
    if hair: wear(f'hair/{hair}', f'hair_{hair}', 'Hair', dict(texture=cut(texture_of(f'hair/{hair}'), f'hair_{hair}', 1024), roughness=.6, kind='hair'))
    if clothes: f = f'clothes/{clothes}'; n = texture_of(f, 'normalmapTexture'); wear(f, clothes, 'Clothes', dict(texture=picture(texture_of(f), clothes, 1024), normal=picture(n, clothes + '_normal', 1024) if n else None, roughness=.85, kind='cloth'))
    f = f'clothes/{shoes}'; wear(f, shoes, 'Clothes', dict(texture=picture(texture_of(f), shoes, 512), roughness=.6, kind='cloth')); H = max(v.co.z for v in body.data.vertices if v.index < 13380)
    if dress: m = material(f'dress_{number}', color=dress, roughness=.85, kind='cloth'); parts += [shell(body, 'tights', ['helper-tights'], m, .012, lambda c: c.z > .56 * H), shell(body, 'skirt', ['helper-skirt'], m, .016)]; parts.append(shell(body, 'trousers', ['helper-tights'], material('trousers_dark', color='24252a', roughness=.85, kind='cloth'), .008, lambda c: .035 * H < c.z < .2 * H))
    if scarf: parts.append(headscarf(body, material(f'scarf_{number}', color=scarf, roughness=.9, kind='cloth'), H))
    hidden = {g.index for g in body.vertex_groups if g.name.startswith('Delete.')}; keep_body = body.vertex_groups['body'].index
    for m in list(body.modifiers):
        if m.type == 'MASK': body.modifiers.remove(m)
    import bmesh; b = bmesh.new(); b.from_mesh(body.data); d = b.verts.layers.deform.verify(); under = lambda c: dress and .03 * H < c.z < .8 * H and not is_hand(c, rig)
    bmesh.ops.delete(b, geom=[v for v in b.verts if d and (keep_body not in v[d] or any(g in hidden and w > .5 for g, w in v[d].items()) or under(v.co))], context='VERTS'); b.to_mesh(body.data); b.free()
    bpy.ops.object.select_all(action='DESELECT')
    for o in parts:
        for m in list(o.modifiers):
            if m.type != 'ARMATURE': o.modifiers.remove(m)
        if not any(m.type == 'ARMATURE' for m in o.modifiers): o.modifiers.new('Armature', 'ARMATURE').object = rig
        w = o.matrix_world.copy(); o.parent = None; o.matrix_world = w
        if o.data.shape_keys: o.shape_key_clear()
        o.select_set(True)
        for layer in o.data.uv_layers[1:]: o.data.uv_layers.remove(layer)
        if o.data.uv_layers: o.data.uv_layers[0].name = 'UVMap'
    bpy.context.view_layer.objects.active = body; bpy.ops.object.join(); me = body.data
    for g in [g for g in body.vertex_groups if g.name not in rig.data.bones]: body.vertex_groups.remove(g)
    bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4); bpy.ops.object.vertex_group_normalize_all(lock_active=False); me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    # Exactly 1.75 m tall, soles on the ground, centimetres for Unreal.
    z = [v.co.z for v in me.vertices]; lo, hi = min(z), max(z); k = 175 / (hi - lo); scene.unit_settings.scale_length = .01
    for o in (rig, body): o.parent = None; o.scale = (k,) * 3; o.location = (0, 0, -lo * k)
    bpy.ops.object.select_all(action='DESELECT'); rig.select_set(True); body.select_set(True); bpy.context.view_layer.objects.active = rig; bpy.ops.object.transform_apply(location=True, rotation=True, scale=True); body.parent = rig
    loose = sum(1 for v in me.vertices if not v.groups); assert not loose, f'{name}: {loose} vertices without a bone'
    SLOTS_NOW.clear(); SLOTS_NOW.update(slots); r = W.Rig(rig, .01); W.fit_shoes(body, r); rig.name = 'Armature'; row = dict(triangles=sum(len(p.vertices) - 2 for p in me.polygons), materials=slots, order=[m.name for m in me.materials])
    bones = lambda clip: bpy.ops.export_scene.fbx(filepath=str(OUT / f'{name}_{clip}.fbx'), object_types={'ARMATURE'}, **W.EXPORT); bpy.ops.export_scene.fbx(filepath=str(OUT / f'{name}.fbx'), object_types={'ARMATURE', 'MESH'}, **{**W.EXPORT, 'bake_anim': False})
    scene.frame_start, scene.frame_end = 0, IDLE; W.animate(r, 'idle', IDLE, 'idle')
    if PREVIEW: preview(name + '_idle', 0)
    bones('idle'); scene.frame_end = WALK; W.animate(r, 'walk', WALK, 'walk', W.soles(body, r)); row['stride_m'] = W.STRIDE
    if PREVIEW: preview(name + '_walk', 1); preview(name + '_walk2', 10)
    bones('walk'); row['bones'] = len(rig.data.bones); print('PERSON', name, row['triangles'], 'triangles', row['stride_m'], 'm in two steps', row['order']); return name, row


def is_hand(c, rig): return any((c - (rig.matrix_world @ rig.data.bones[f'hand_{s}'].head_local)).length < .03 or (c - (rig.matrix_world @ rig.data.bones[f'middle_01_{s}'].head_local)).length < .13 for s in 'lr')


def headscarf(body, material, H):
    """The skin of head and neck, moved out, with an opening for the face and soft folds down to the shoulders."""
    head = [v for v in body.data.vertices if v.index < 13380 and v.co.z > .875 * H]; top = max(v.co.z for v in head); mid = (min(v.co.y for v in head) + max(v.co.y for v in head)) / 2; face_z = top - .122
    face = lambda c: ((c.x / .062) ** 2 + ((c.z - face_z) / .082) ** 2) ** .5
    def keep(c): return c.z > .815 * H and abs(c.x) < .15 and not (c.y < mid - .01 and face(c) < 1)
    o = shell(body, 'scarf', ['body'], material, 0, keep); import bmesh; b = bmesh.new(); b.from_mesh(o.data)
    parts = []; left = set(b.verts)             # only the outer skin: no ears, mouth or other loose pieces
    while left:
        todo, one = [left.pop()], set()
        while todo:
            v = todo.pop(); one.add(v)
            for e in v.link_edges:
                w = e.other_vert(v)
                if w in left: left.remove(w); todo.append(w)
        parts.append(one)
    big = max(parts, key=len); bmesh.ops.delete(b, geom=[v for v in b.verts if v not in big], context='VERTS')
    for v in b.verts:                            # even edges: on the oval of the face, and level on the shoulders
        if not v.is_boundary: continue
        if v.co.z > .85 * H and v.co.y < mid + .02: f = face(v.co) or 1; v.co.x /= f; v.co.z = face_z + (v.co.z - face_z) / f
    outer = {v: v.co.copy() for v in b.verts}
    for _ in range(8): bmesh.ops.smooth_vert(b, verts=[v for v in b.verts if not v.is_boundary], factor=.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    for _ in range(4):
        step = {v: sum((e.other_vert(v).co for e in v.link_edges if e.is_boundary), Vector()) / max(1, sum(e.is_boundary for e in v.link_edges)) for v in b.verts if v.is_boundary}
        for v, q in step.items(): v.co = v.co.lerp(q, .5)
    b.normal_update()
    for v in b.verts: shrunk = max(0, min(.02, (outer[v] - v.co).dot(v.normal))); low = max(0, min(1, (.91 * H - v.co.z) / (.08 * H))); v.co += v.normal * (shrunk + .013 + .012 * low + .004 * math.sin(v.co.z * 150 + v.co.x * 60) * low)
    b.to_mesh(o.data); b.free(); return o


def preview(label, frame):
    s = bpy.context.scene; s.frame_set(frame); s.render.engine = 'BLENDER_EEVEE_NEXT'; s.render.resolution_x, s.render.resolution_y = 300, 560; s.render.image_settings.file_format = 'PNG'; s.view_settings.view_transform = 'Standard'
    if 'cam' not in bpy.data.objects:
        c = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); s.collection.objects.link(c); c.location = (190, -420, 120); c.rotation_euler = (Vector((0, 0, 88)) - c.location).to_track_quat('-Z', 'Y').to_euler(); c.data.clip_end = 5000; c.data.lens = 70; s.camera = c
        l = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); l.data.energy = 3; l.rotation_euler = (.9, .2, .5); s.collection.objects.link(l); s.world = bpy.data.worlds.new('w'); s.world.use_nodes = True; s.world.node_tree.nodes['Background'].inputs[0].default_value = (.5, .55, .6, 1)
        for m in bpy.data.materials:
            i = SLOTS_NOW.get(m.name)
            if not i: continue
            m.use_nodes = True; t = m.node_tree; p = t.nodes['Principled BSDF']; p.inputs['Roughness'].default_value = i['roughness']
            if i.get('texture'):
                q = t.nodes.new('ShaderNodeTexImage'); f = next(iter((OUT / 'textures').glob(i['texture'] + '.*'))); q.image = bpy.data.images.load(str(f)); t.links.new(q.outputs[0], p.inputs['Base Color'])
                if i['kind'] == 'hair': t.links.new(q.outputs[1], p.inputs['Alpha'])
            else: p.inputs['Base Color'].default_value = (*[(int(i['color'][k:k + 2], 16) / 255) ** 2.2 for k in (0, 2, 4)], 1)
    s.render.filepath = str(PREVIEW / f'{label}.png'); bpy.ops.render.render(write_still=True)


args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []; PREVIEW = pathlib.Path(args.pop(args.index('--preview') + 1)) if '--preview' in args else None; CHOSEN = [int(a) for a in args if a.isdigit()] or list(PEOPLE)
class Now(dict): pass
SLOTS_NOW = Now(); store = OUT / 'people.json'; doc = json.loads(store.read_text(encoding='utf8')) if store.exists() else {}
if __name__ == '__main__':
    for n in CHOSEN: key, row = make(n); doc[key] = row
    store.write_text(json.dumps(dict(sorted(doc.items())), indent=1) + '\n', encoding='utf8')

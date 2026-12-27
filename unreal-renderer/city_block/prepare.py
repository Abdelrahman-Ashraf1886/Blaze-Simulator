"""Make the city's parts. Run once for each group, they are independent:

    blender -b --factory-startup --python-exit-code 1 -P prepare.py -- kit        (or props, tree, animals)

kit: house and shop sections 3 m wide from Poly Haven's scanned facade. props: street furniture, and the campus cars with their wheels apart. tree: a street tree.
animals: a dog, a cat and a pigeon, modelled and animated here. Writes meshes/, textures/, animals/ and meshes/<group>.json. Blaze metres.
"""
import json, math, shutil, struct, sys
from pathlib import Path
import bpy, numpy as np
from mathutils import Matrix, Quaternion, Vector
HERE = Path(__file__).resolve().parent; PINE, CAMPUS = HERE.parent / 'pine_valley', HERE.parent / 'campus_v9'; sys.dont_write_bytecode = True; sys.path[:0] = [str(PINE), str(CAMPUS)]; import gltf, scan
GROUP = sys.argv[sys.argv.index('--') + 1]; MESHES, PICTURES, ANIMALS = (HERE / k for k in ('meshes', 'textures', 'animals')); [p.mkdir(exist_ok=True) for p in (MESHES, PICTURES, ANIMALS)]; doc = {}
SRC = (PINE / 'prepare.py').read_text(encoding='utf8'); exec(SRC[SRC.index('unit = lambda'):SRC.index('def kinds_of')])          # blend, thin, longest, join
KIT = 'modular_urban_apartments_facade'


def pictures(name):
    for p in (scan.SCANS / name / 'textures').iterdir():
        if '_diff_' in p.name or '_nor_gl_' in p.name: shutil.copyfile(p, PICTURES / p.name.replace('_2k', '').replace('_1k', '').replace(KIT, 'kit'))


def box(lo, hi, size=1.0):
    """A box with flat sides, picture laid on at `size` metres."""
    lo, hi = np.minimum(lo, hi).astype(float), np.maximum(lo, hi).astype(float); V, F, N, U = [], [], [], []
    for ax in range(3):
        a, b = [(1, 2), (0, 2), (0, 1)][ax]
        for side in (0, 1):
            q = np.zeros((4, 3)); q[:, a] = [lo[a], hi[a], hi[a], lo[a]]; q[:, b] = [lo[b], lo[b], hi[b], hi[b]]; q[:, ax] = (lo, hi)[side][ax]; n = np.zeros(3); n[ax] = 2 * side - 1; f = [(0, 1, 2), (0, 2, 3)]
            if np.cross(q[1] - q[0], q[2] - q[0]) @ n < 0: f = [t[::-1] for t in f]
            F += [tuple(i + len(V) * 4 for i in t) for t in f]; V.append(q); N.append(np.tile(n, (4, 1))); U.append(np.c_[q[:, a], -q[:, b]] / size)
    return np.concatenate(V), np.array(F), np.concatenate(N), np.concatenate(U)
def sheet(corners, uv=((0, 1), (1, 1), (1, 0), (0, 0))): q = np.array(corners, float); n = np.cross(q[1] - q[0], q[2] - q[0]); n /= np.linalg.norm(n); return q, np.array([(0, 1, 2), (0, 2, 3)]), np.tile(n, (4, 1)), np.array(uv, float)
def put(out, mat, part, move=(0, 0, 0), size=(1, 1, 1)): v, f, n, uv = part; part = (np.asarray(v, float) * size + move, f, unit(np.asarray(n, float) / size), uv); out[mat] = join([out[mat], part]) if mat in out else part
def levels(name, make, label, steps=(1, .35, .1)): row = {}; [row.update({name if i == 0 else f'{name}_lod{i}': gltf.write(MESHES, name if i == 0 else f'{name}_lod{i}', make(k), label)}) for i, k in enumerate(steps)]; doc[name] = dict(lods=row)


def flat(v, f, n, uv):
    """A plane wall with holes needs few triangles: melt everything that lies in one plane."""
    ob = blend('flat', v, f, uv); [setattr(ob.modifiers.new('w', 'WELD'), 'merge_threshold', 1e-4)]; q = ob.modifiers.new('d', 'DECIMATE'); q.decimate_type = 'DISSOLVE'; q.angle_limit = .02; me = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh(); me.calc_loop_triangles(); P = np.array([q.co[:] for q in me.vertices]); F = np.array([t.vertices[:] for t in me.loop_triangles]); bpy.data.objects.remove(ob); N = np.tile(unit(np.asarray(n).mean(0)), (len(P), 1))
    # The wall's picture lies straight on it, 3 m to a side.
    return P, F, N, np.c_[1 + P[:, 0] / 3, 1 - P[:, 2] / 3]


def kit():
    K = scan.read(KIT); pictures(KIT); short = lambda m: m.replace(KIT + '_', 'kit_')
    def add(out, name, part, z=0.0, tall=1.0, x=0.0, y=0.0):
        for mat, v, n, uv, f in K[name]:
            row = (np.asarray(v, float), f, np.asarray(n, float), uv); row = flat(*row) if mat.endswith('plaster') and np.ptp(v[:, 1]) < .01 else thin(v, f, uv, max(10, int(len(f) * part))) if part < 1 else row; put(out, short(mat), row, (x, y, z), (1, 1, tall))
    # An upper floor: 3 m of wall, then the ledge. The wall is stretched to close the 3.2 m.
    def floor(wall, window):
        def make(k):
            out = {}; add(out, wall, k, 0, 3.2 / 3); window and add(out, window, k * .8, 0, 3.2 / 3); add(out, 'cornice_standard_standard_01', max(k, .5), 3.0); return out
        return make
    for name, wall, window in (('bay_small', 'wall_window_centered_small_02', 'window_centered_small_02'), ('bay_double', 'wall_window_centered_double_02', 'window_centered_double_02'), ('bay_large', 'wall_window_centered_large_02', 'window_centered_large_02'), ('bay_blank', 'wall_standard_standard_01', None)): levels(name, floor(wall, window), 'bay')
    def balcony(k):
        out = {}; add(out, 'wall_window_centered_double_02', k, 0, 3.2 / 3); add(out, 'window_centered_double_02', k * .8, 0, 3.2 / 3); put(out, 'kit_trim_01', box((-2.9, -.95, -.02), (-.1, .02, .1), 3)); iron = lambda a, b: put(out, 'iron', box(a, b))
        iron((-2.88, -.93, 1.0), (-.12, -.89, 1.05)); iron((-2.88, -.93, .16), (-.12, -.90, .19)); [iron((x, -.93, 1.0), (x + .04, 0, 1.05)) for x in (-2.88, -.16)]
        if k > .2: [iron((x, -.92, .1), (x + .016, -.904, 1.0)) for x in np.arange(-2.86, -.12, .11 if k == 1 else .33)]; [iron((x, y, .1), (x + .016, y + .016, 1.0)) for x in (-2.87, -.14) for y in np.arange(-.85, -.05, .12 if k == 1 else .3)]
        add(out, 'cornice_standard_standard_01', max(k, .5), 3.0); return out
    levels('bay_balcony', balcony, 'bay')
    # Ground floor, 4 m. One door for the people upstairs, one closed wall.
    def entry(wall, door):
        def make(k):
            out = {}; add(out, wall, k, 0); door and add(out, door, k * .8, 0); put(out, 'kit_plaster', sheet([(-3, 0, 3), (0, 0, 3), (0, 0, 4), (-3, 0, 4)], ((0, .33), (1, .33), (1, 0), (0, 0)))); add(out, 'cornice_standard_standard_01', max(k, .5), 3.8); door or add(out, 'base_standard_01', 1, 0); return out
        return make
    levels('ground_door', entry('wall_door_centered_large_01', 'door_centered_large_01'), 'bay'); levels('ground_blank', entry('wall_standard_standard_01', None), 'bay')
    levels('crown', lambda k: (lambda o: (add(o, 'crown_standard_standard_01', k), o)[1])({}), 'bay'); levels('crown_corner', lambda k: (lambda o: (add(o, 'crown_pier_corner_01', k), o)[1])({}), 'bay')
    levels('pier', lambda k: (lambda o: (add(o, 'wall_pier_corner_01', k), o)[1])({}), 'bay')
    # Shops: stone frame, a window or a door, and a lit room 1.6 m deep with shelves behind the glass.
    rng = np.random.default_rng(3); GOODS = {'grocer': 'goods_food', 'books': 'goods_books', 'cafe': 'goods_cafe', 'clothes': 'goods_clothes'}
    def shop(kind, door):
        r = np.random.default_rng(len(kind) * 7 + door); jars = [(x, z, r.uniform(.1, .26), r.uniform(.16, .34)) for z in (.35, .95, 1.55, 2.1) for x in np.arange(-2.75, -.3, .27)]
        def make(k):
            out = {}; B = lambda mat, a, b, s=1.0: put(out, mat, box(a, b, s)); B('shop_frame', (-3, -.12, 0), (-2.86, .1, 3.2)); B('shop_frame', (-.14, -.12, 0), (0, .1, 3.2)); B('shop_frame', (-3, -.16, 3.1), (0, .1, 3.9)); B('shop_frame', (-3, -.24, 3.86), (0, .1, 4.0)); B('shop_frame', (-2.9, -.03, 2.55), (-.1, .06, 2.62))
            if door: B('shop_frame', (-2.9, -.08, 0), (-1.55, .1, .5)); B('shop_frame', (-1.6, -.05, 0), (-1.52, .08, 3.1)); B('shop_frame', (-1.52, -.03, 0), (-1.44, .04, 2.55)); B('shop_frame', (-.24, -.03, 0), (-.16, .04, 2.55)); B('shop_frame', (-1.52, -.03, 0), (-.16, .04, .22)); B('brass', (-1.36, -.09, .9), (-1.33, -.05, 1.35))
            else: B('shop_frame', (-2.9, -.08, 0), (-.1, .1, .5)); B('shop_frame', (-1.52, -.03, .5), (-1.47, .04, 3.1))
            put(out, 'shop_glass', sheet([(-2.88, .02, .2), (-.12, .02, .2), (-.12, .02, 3.1), (-2.88, .02, 3.1)]))
            room = [((-3, 1.6, 0), (0, 1.6, 0), (0, 1.6, 3.2), (-3, 1.6, 3.2)), ((-3, 0, 0), (-3, 1.6, 0), (-3, 1.6, 3.2), (-3, 0, 3.2)), ((0, 1.6, 0), (0, 0, 0), (0, 0, 3.2), (0, 1.6, 3.2)), ((-3, 0, .02), (0, 0, .02), (0, 1.6, .02), (-3, 1.6, .02))]; [put(out, 'shop_wall', sheet(q)) for q in room]; put(out, 'shop_light', sheet([(-3, 1.6, 3.15), (0, 1.6, 3.15), (0, 0, 3.15), (-3, 0, 3.15)]))
            if k > .2:
                [B('shop_wood', (-2.9, 1.2, z), (-.1, 1.58, z + .03)) for z in (.32, .92, 1.52, 2.07)]
                for i, (x, z, w, h) in enumerate(jars if k == 1 else jars[::2]): v, f, n, uv = box((x, 1.24, z), (x + w, 1.5, z + h)); u = ((i * 7) % 16 + .5) / 16; put(out, GOODS[kind], (v, f, n, np.full((len(v), 2), (u, .5))))
                if not door: B('shop_wood', (-2.7, .18, .5), (-.3, .6, .56)); [put(out, GOODS[kind], (lambda q, u: (q[0], q[1], q[2], np.full((len(q[0]), 2), (u, .5))))(box((x, .22, .56), (x + .22, .5, .56 + h)), ((i * 5) % 16 + .5) / 16)) for i, (x, h) in enumerate(zip(np.arange(-2.6, -.5, .34), r.uniform(.12, .4, 9)))]
            return out
        return make
    for kind in GOODS: [levels(f'shop_{kind}_{"door" if d else "window"}', shop(kind, d), 'bay') for d in (0, 1)]
    def awning(k):
        out = {}; n = 12 if k == 1 else 6; x = np.linspace(-3, 0, n + 1)
        for i in range(n): m = 'awning' if i % 2 else 'awning_white'; a, b = x[i], x[i + 1]; put(out, m, sheet([(a, -1.35, 2.62), (b, -1.35, 2.62), (b, -.14, 3.12), (a, -.14, 3.12)])); put(out, m, sheet([(a, -1.35, 2.40), (b, -1.35, 2.40), (b, -1.35, 2.62), (a, -1.35, 2.62)]))
        return out
    levels('awning', awning, 'bay', (1, .3))
    levels('sign', lambda k: dict(sign=sheet([(-5.8, -.18, 3.2), (-.2, -.18, 3.2), (-.2, -.18, 3.82), (-5.8, -.18, 3.82)])), 'bay', (1,))


def glb(path):
    b = path.read_bytes(); n = struct.unpack('<I', b[12:16])[0]; d = json.loads(b[20:20 + n]); data = b[28 + n:]; out = {}
    def values(i): a = d['accessors'][i]; k = dict(SCALAR=1, VEC2=2, VEC3=3)[a['type']]; return np.frombuffer(data, '<f4' if a['componentType'] == 5126 else '<u4', a['count'] * k, d['bufferViews'][a['bufferView']]['byteOffset']).reshape(-1, k)
    up = lambda v: np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1).astype(float)
    for p in d['meshes'][0]['primitives']: A = p['attributes']; out[d['materials'][p['material']]['name']] = (up(values(A['POSITION'])), values(p['indices']).reshape(-1, 3), up(values(A['NORMAL'])), values(A['TEXCOORD_0']))
    return out


def props():
    for name, tris, label, keep in (('street_lamp_01', 5000, 'prop', None), ('fire_hydrant', 3500, 'prop', 'plain'), ('utility_box_02', 1800, 'prop', None), ('exterior_aircon_unit', 1800, 'prop', 'plain'), ('covered_car', 6000, 'prop', 'body'), ('planter_box_02', 2600, 'prop', None), ('painted_wooden_bench', 630, 'prop', None), ('standing_chalkboard_01', 1400, 'prop', None), ('CoffeeCart_01', 9000, 'prop', None), ('trashbag', 1500, 'prop', None), ('plastic_crate_01', 1600, 'prop', 'first'), ('wooden_crate_01', 1600, 'prop', 'first'), ('cardboard_box_01', 900, 'prop', 'first'), ('water_manhole_cover', 700, 'prop', 'first')):
        try: found = scan.read(name)
        except AssertionError: print('SKIPPED, turned parts:', name); continue
        items = list(found.items()); items = [i for i in items if 'aged' not in i[0] and 'rusted' not in i[0]] if keep == 'plain' else [i for i in items if 'wheel' not in i[0]] if keep == 'body' else items[:1] if keep == 'first' else items; whole = sum(len(p[4]) for _, ps in items for p in ps)
        def make(k):
            out = {}
            for _, ps in items:
                for mat, v, n, uv, f in ps: part = thin(v, f, uv, max(12, int(min(tris, whole) * k * len(f) / whole))); put(out, mat, part)
            return out
        levels(name, make, label, (1, .3, .08)); pictures(name)
    for name in ('car_sedan', 'car_hatch', 'car_suv'):
        M = glb(CAMPUS / f'life/{name}.glb'); rv, rf = M['rubber'][:2]; c = rv[rf].mean(1); wheel, body = {}, {}; left = c[:, 1] > 0; ends = {}
        for front in (True, False): q = rv[rf[(c[:, 0] > 0) == front].ravel()]; ends[front] = ((q[:, 0].min() + q[:, 0].max()) / 2, (q[:, 2].max() - q[:, 2].min()) / 2, (q[:, 2].min() + q[:, 2].max()) / 2)
        side = np.abs(rv[:, 1]); mid = (side.min() + side.max()) / 2
        for mat, (v, f, n, uv) in M.items():
            c = v[f].mean(1); isw = np.zeros(len(f), bool)
            if mat in ('rubber', 'silver', 'dark', 'chrome', 'metal'): isw = np.any([np.hypot(v[f][:, :, 0] - x, v[f][:, :, 2] - z).max(1) < r + .005 for x, r, z in ends.values()], 0) & (np.abs(c[:, 1]) > side.min() - .02)
            for out, pick in ((wheel, isw & (c[:, 0] > 0) & (c[:, 1] > 0)), (body, ~isw)):
                if pick.any(): used, g = np.unique(f[pick], return_inverse=True); put(out, mat, (v[used], g.reshape(-1, 3), n[used], uv[used]), (-ends[True][0], -mid, -ends[True][2]) if out is wheel else (0, 0, 0))
        doc[f'{name}_body'] = dict(lods={f'{name}_body': gltf.write(MESHES, f'{name}_body', body, 'car')}, wheel=dict(radius=round(ends[True][1], 3), front=round(ends[True][0], 3), rear=round(ends[False][0], 3), side=round(mid, 3), up=round(ends[True][2], 3))); doc[f'{name}_wheel'] = dict(lods={f'{name}_wheel': gltf.write(MESHES, f'{name}_wheel', wheel, 'car')})
        def thinner(k): return M if k == 1 else {m: thin(v, f, uv, max(12, int(len(f) * k))) for m, (v, f, n, uv) in M.items()}
        levels(name, thinner, 'prop', (1, .3))


def merged(v, f, uv, target):
    """Scanned bark in too many loose pieces to simplify as it is: put near points together on a grid first."""
    cell = .004
    while True:
        _, first, back = np.unique(np.floor(v / cell).astype(int), axis=0, return_index=True, return_inverse=True); g = back.ravel()[f]; g = g[(g[:, 0] != g[:, 1]) & (g[:, 1] != g[:, 2]) & (g[:, 0] != g[:, 2])]
        if len(g) <= target * 2.5: return thin(v[first], g, uv[first], target)
        cell *= 1.25


def clump(row, rng):
    """One picture of some sixty scanned leaves around a point."""
    mat, corner, U, mid, _ = row; s = bpy.context.scene; [bpy.data.objects.remove(o) for o in list(bpy.data.objects)]; q, f, u = [], [], []
    for i in rng.permutation(len(mid))[:64]:
        c = corner[i] - mid[i]; long = np.linalg.norm(c, axis=1).max(); d = unit(rng.normal(0, 1, 3)); place = d * rng.uniform(0, 1) ** .5 * .72; Q = np.array(Quaternion(Vector(unit(rng.normal(0, 1, 3))), rng.uniform(0, 6.28)).to_matrix()); f += [[len(q) + a for a in t] for t in ((0, 1, 2), (0, 2, 3))]; q += list(place * (1, .6, 1) + (c / long * .40) @ Q.T); u += list(U[i])
    m = bpy.data.materials.new('leaf'); m.use_nodes = True; t = m.node_tree; t.nodes.clear(); out = t.nodes.new('ShaderNodeOutputMaterial'); mix = t.nodes.new('ShaderNodeMixShader'); clear = t.nodes.new('ShaderNodeBsdfTransparent'); glow = t.nodes.new('ShaderNodeEmission'); P = [t.nodes.new('ShaderNodeTexImage') for _ in range(2)]
    for p, k in zip(P, ('diff_1k.jpg', 'alpha_1k.png')): p.image = bpy.data.images.load(str(scan.SCANS / f'jacaranda_tree/textures/jacaranda_tree_leaves_{k}'))
    P[1].image.colorspace_settings.name = 'Non-Color'; geo = t.nodes.new('ShaderNodeNewGeometry'); shade = t.nodes.new('ShaderNodeMath'); shade.operation = 'MULTIPLY_ADD'; shade.inputs[1].default_value = -.55; shade.inputs[2].default_value = .85; split = t.nodes.new('ShaderNodeSeparateXYZ'); L = t.links.new; L(geo.outputs['Position'], split.inputs[0]); L(split.outputs[1], shade.inputs[0]); L(shade.outputs[0], glow.inputs[1]); L(P[0].outputs[0], glow.inputs[0]); L(P[1].outputs[0], mix.inputs[0]); L(clear.outputs[0], mix.inputs[1]); L(glow.outputs[0], mix.inputs[2]); L(mix.outputs[0], out.inputs[0])
    blend('clump', np.array(q), np.array(f), np.array([(a, 1 - b) for a, b in u]), m); c = bpy.data.objects.new('c', bpy.data.cameras.new('c')); s.collection.objects.link(c); s.camera = c; c.data.type = 'ORTHO'; c.data.ortho_scale = 2; c.location = (0, -5, 0); c.rotation_euler = (math.pi / 2, 0, 0); s.render.engine = 'CYCLES'; s.cycles.samples = 24; s.cycles.use_denoising = False; s.cycles.transparent_max_bounces = 64; s.render.film_transparent = True; s.render.resolution_x = s.render.resolution_y = 1024; s.view_settings.view_transform = 'Standard'; s.render.image_settings.file_format = 'PNG'; s.render.image_settings.color_mode = 'RGBA'; raw = PICTURES / 'raw.png'; s.render.filepath = str(raw); bpy.ops.render.render(write_still=True)
    im = bpy.data.images.load(str(raw)); im.colorspace_settings.name = 'Non-Color'; a = np.empty(1024 * 1024 * 4, 'f'); im.pixels.foreach_get(a); a = a.reshape(1024, 1024, 4); full = a[..., 3] > .5; print('clump covers %.2f' % full.mean()); mean = a[full][:, :3].mean(0); a[~full, :3] = mean; new = bpy.data.images.new('leaves', 1024, 1024, alpha=True); new.colorspace_settings.name = 'Non-Color'; new.alpha_mode = 'CHANNEL_PACKED'; new.pixels.foreach_set(a.ravel()); new.filepath_raw = str(PICTURES / 'street_tree_leaves_color.png'); new.file_format = 'PNG'; new.save(); raw.unlink()


def tree():
    parts = [p for ps in scan.read('jacaranda_tree').values() for p in ps]; pictures('jacaranda_tree'); s = 8.6 / max(float(np.asarray(p[1])[:, 2].max()) for p in parts); wood = [p for p in parts if 'leaves' not in p[0]]; leaf = [p for p in parts if 'leaves' in p[0]]; print([(p[0], len(p[4])) for p in parts])
    v = np.concatenate([np.asarray(p[1]) for p in wood if 'trunk' in p[0]]) * s; ring = v[(v[:, 2] > .8) & (v[:, 2] < 1.6)]; axis = np.median(ring[:, :2], 0); ring = np.linalg.norm(ring[:, :2] - axis, axis=1); rng = np.random.default_rng(1); rows = []
    for mat, v, n, uv, f in leaf:          # each leaf becomes one flat picture of itself, where it hangs
        v, uv, cut = np.asarray(v, float) * s, np.asarray(uv, float), scan.pieces(len(v), f); L = len(cut) - 1; corner, U, mid = np.empty((L, 4, 3)), np.empty((L, 4, 2)), np.empty((L, 3))
        for i in range(L):
            p, u = v[cut[i]:cut[i + 1]], uv[cut[i]:cut[i + 1]]; fit = np.linalg.lstsq(np.c_[u, np.ones(len(u))], p, rcond=None)[0]; lo, hi = u.min(0), u.max(0); c = np.array([(lo[0], lo[1]), (hi[0], lo[1]), (hi[0], hi[1]), (lo[0], hi[1])]); U[i], corner[i], mid[i] = c, np.c_[c, np.ones(4)] @ fit, p.mean(0)
        rows.append((mat, corner, U, mid, rng.random(L)))
    heart = np.array([*axis, 5.0]); clump(rows[0], rng); mid = rows[0][3]; mid = mid[rng.permutation(len(mid))]; high = mid[mid[:, 2] > 2.9]
    def make(k):
        out = {}
        for mat, v, n, uv, f in wood:
            if 'trunk' not in mat and k < .3: continue
            v = np.asarray(v, float) * s; trunk = 'trunk' in mat; used, g = (np.arange(len(v)), f) if trunk else longest(v, f, 3e-5); put(out, mat, merged(v[used], g, uv[used], int((4500 if trunk else 5500) * k)))
        r = np.random.default_rng(8); n = int(1900 * k ** .72); at = high[:n] + r.normal(0, .20, (n, 3)); half = .47 * k ** -.34 * r.uniform(.8, 1.2, n); q, face = [], []; u = []
        for p, h in zip(at, half):
            away = unit(p - heart) + r.normal(0, .45, 3) + (0, 0, .35)
            for d in ((away, np.cross(away, r.normal(0, 1, 3))) if k > .3 else (away,)):
                d = unit(d); a = unit(np.cross(d, r.normal(0, 1, 3))); b = np.cross(d, a); face.append([len(q) * 4 + np.array(t) for t in ((0, 1, 2), (0, 2, 3))]); q.append([p + h * (x * a + y * b) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]); u.append(((0, 1), (1, 1), (1, 0), (0, 0)))
        q = np.concatenate(q); put(out, 'street_tree_leaves', (q, np.concatenate(face), unit(unit(q - heart) + (0, 0, .45)), np.concatenate(u).astype(float)))
        return out
    levels('street_tree', make, 'tree', (1, .4, .14, .05)); doc['street_tree'].update(radius=round(float(np.quantile(ring, .8)), 3), axis=[round(float(a), 3) for a in axis])


# joint: (forward, side, up) in metres, for an animal that looks along -y. The legs' second half is mirrored.
def animal(name, body, bones, legs, fur, cycle, swing):
    """Soft balls melted into one skin, bones inside it, a four-beat walk and a quiet stand. Centimetres, as the campus people."""
    bpy.ops.wm.read_factory_settings(use_empty=True); s = bpy.context.scene; s.render.fps = 30; mb = bpy.data.metaballs.new(name); mb.resolution = .012 if name == 'cat' else .016; ob = bpy.data.objects.new(name, mb); s.collection.objects.link(ob); P = lambda p: Vector((p[1], -p[0], p[2]))
    mirrored = [(p, q, a, b) for p, q, a, b in body if not (p[1] or q[1])] + [((p[0], k * p[1], p[2]), (q[0], k * q[1], q[2]), a, b) for p, q, a, b in body if p[1] or q[1] for k in (1, -1)]
    for p, q, a, b in mirrored:
        n = max(2, int((Vector(q) - Vector(p)).length / (min(a, b) * .35)) + 1)
        for i in range(n): t = i / (n - 1); e = mb.elements.new(); e.co = P(Vector(p).lerp(Vector(q), t)); e.radius = (a + (b - a) * t) * 1.55; e.stiffness = 4
    mb.threshold = .55; bpy.context.view_layer.update(); me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get())); bpy.data.objects.remove(ob); o = bpy.data.objects.new(name, me); s.collection.objects.link(o); me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    uv = me.uv_layers.new(name='UVMap'); [setattr(uv.data[l], 'uv', (-me.vertices[me.loops[l].vertex_index].co.y * 2.2 + .5, me.vertices[me.loops[l].vertex_index].co.z * 2.2 + abs(me.vertices[me.loops[l].vertex_index].co.x))) for l in range(len(me.loops))]
    m = bpy.data.materials.new(f'{name}_fur'); me.materials.append(m); black = bpy.data.materials.new('animal_black'); H = fur['head']
    eyes = []
    for (f, w, u), r in [*(((H[0] + fur['eye'][0], k * fur['eye'][1], H[1] + fur['eye'][2]), fur['eye'][3]) for k in (1, -1)), ((H[0] + fur['nose'][0], 0, H[1] + fur['nose'][1]), fur['nose'][2])]: bpy.ops.mesh.primitive_uv_sphere_add(segments=10, ring_count=6, radius=r, location=P((f, w, u))); q = bpy.context.object; q.data.materials.append(black); q.data.polygons.foreach_set('use_smooth', [True] * len(q.data.polygons)); eyes.append(q); q.data.uv_layers[0].name = 'UVMap'
    arm = bpy.data.armatures.new('Armature'); rig = bpy.data.objects.new('Armature', arm); s.collection.objects.link(rig); bpy.context.view_layer.objects.active = rig; bpy.ops.object.mode_set(mode='EDIT'); segments = {}
    def bone(k, a, b, up): e = arm.edit_bones.new(k); e.head, e.tail = P(a), P(b); e.parent = arm.edit_bones[up] if up else None; segments[k] = (P(a), P(b))
    for k, a, b, up in bones: bone(k, a, b, up)
    for k, (up, pts) in legs.items():
        for sgn, side in ((1, 'l'), (-1, 'r')):
            last = up
            for i, (a, b) in enumerate(zip(pts, pts[1:])): bone(f'{k}{i}_{side}', (a[0], sgn * a[1], a[2]), (b[0], sgn * b[1], b[2]), last); last = f'{k}{i}_{side}'
    bpy.ops.object.mode_set(mode='OBJECT'); names = [k for k in segments if k != 'root']; A = np.array([segments[k][0][:] for k in names]); B = np.array([segments[k][1][:] for k in names])
    def weigh(q, only=None):
        V = np.array([v.co[:] for v in q.data.vertices]) + np.array(q.location); d = B - A; t = np.clip(((V[:, None] - A) * d).sum(2) / (d * d).sum(1), 0, 1); D = np.linalg.norm(V[:, None] - A - t[..., None] * d, axis=2) + .004
        for i, k in enumerate(names):          # a left leg never moves the right side
            if k.endswith('_l'): D[V[:, 0] < -.002, i] = 9
            if k.endswith('_r'): D[V[:, 0] > .002, i] = 9
        W = D ** -5.0
        if only: W[:] = 0; W[:, names.index(only)] = 1
        order = np.argsort(-W, 1)[:, :4]; top = np.take_along_axis(W, order, 1); top /= top.sum(1, keepdims=True); groups = [q.vertex_groups.new(name=k) for k in names]
        for v in range(len(V)): [groups[order[v, j]].add([v], float(top[v, j]), 'REPLACE') for j in range(4) if top[v, j] > .01]
    weigh(o); [weigh(q, 'head') for q in eyes]; bpy.ops.object.select_all(action='DESELECT'); [q.select_set(True) for q in (*eyes, o)]; bpy.context.view_layer.objects.active = o; bpy.ops.object.transform_apply(location=True, rotation=True, scale=True); bpy.ops.object.join(); low = min(v.co.z for v in me.vertices); high = max(v.co.z for v in me.vertices)
    s.unit_settings.scale_length = .01; [setattr(q, 'scale', (100,) * 3) for q in (o, rig)]; [setattr(q, 'location', (0, 0, -100 * low)) for q in (o, rig)]; bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); rig.select_set(True); bpy.context.view_layer.objects.active = rig; bpy.ops.object.transform_apply(location=True, rotation=True, scale=True); o.modifiers.new('Armature', 'ARMATURE').object = rig; o.parent = rig
    leg = {k: pts[0][2] - pts[-1][2] for k, (_, pts) in legs.items()}
    def pose(frame, turns, lift=0):
        for pb in rig.pose.bones: pb.rotation_mode = 'QUATERNION'; pb.rotation_quaternion = (1, 0, 0, 0)
        for k, (axis, angle) in turns.items(): pb = rig.pose.bones[k]; r = pb.bone.matrix_local.to_3x3(); pb.rotation_quaternion = Quaternion(r.inverted() @ Vector(axis), angle)
        rig.pose.bones['root'].location = rig.pose.bones['root'].bone.matrix_local.to_3x3().inverted() @ Vector((0, 0, lift))
        for pb in rig.pose.bones: pb.keyframe_insert('rotation_quaternion', frame=frame)
        rig.pose.bones['root'].keyframe_insert('location', frame=frame)
    X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1); order = {'back_l': 0, 'fore_l': .25, 'back_r': .5, 'fore_r': .75}
    def walk(t):
        out = {}
        for key, off in order.items():
            leg_, side = key.split('_'); p = (t + off) % 1; stance = p < .62; a = swing * (1 - 2 * p / .62) if stance else swing * (-1 + 2 * (p - .62) / .38) if True else 0; bend = 0 if stance else math.sin((p - .62) / .38 * math.pi); sign = 1 if leg_ == 'fore' else -1
            out[f'{leg_}0_{side}'] = (X, -a - (.18 * bend if leg_ == 'fore' else .10 * bend)); out[f'{leg_}1_{side}'] = (X, (.85 if leg_ == 'fore' else -.6) * bend * .8); out[f'{leg_}2_{side}'] = (X, (.5 if leg_ == 'fore' else .75) * bend * .8)
        w = 2 * math.pi * t; out.update(spine=(Z, .05 * math.sin(w)), chest=(Z, -.06 * math.sin(w)), neck=(X, .03 * math.sin(2 * w)), head=(X, -.03 * math.sin(2 * w)), tail0=(Z, .22 * math.sin(w)), tail1=(Z, .3 * math.sin(w - .7))); return out
    options = dict(use_selection=True, add_leaf_bones=False, bake_anim=True, bake_anim_use_all_actions=False, bake_anim_use_nla_strips=False, bake_anim_simplify_factor=0, mesh_smooth_type='FACE', use_armature_deform_only=False, path_mode='STRIP', embed_textures=False)
    s.frame_start, s.frame_end = 0, 120
    for f in range(0, 121, 5): t = f / 120 * 2 * math.pi; look = math.sin(t) + .4 * math.sin(3 * t); pose(f, dict(head=(Z, .35 * look), neck=(Z, .18 * look), tail0=(Z, .35 * math.sin(6 * t)), tail1=(Z, .4 * math.sin(6 * t - .7)), chest=(X, .012 * math.sin(4 * t))))
    bpy.ops.export_scene.fbx(filepath=str(ANIMALS / f'{name}_idle.fbx'), **options, object_types={'ARMATURE'}); shots(o, name, 'idle', (30,), fur)
    rig.animation_data_clear(); s.frame_end = cycle
    for f in range(cycle + 1): pose(f, walk(f / cycle), 100 * .006 * math.sin(4 * math.pi * f / cycle))
    bpy.ops.export_scene.fbx(filepath=str(ANIMALS / f'{name}.fbx'), **options, object_types={'ARMATURE', 'MESH'}); shots(o, name, 'walk', (3, 9), fur)
    pace = 2 * math.sin(swing) * leg['fore'] / (.62 * cycle / 30); doc[name] = dict(triangles=sum(len(p.vertices) - 2 for p in me.polygons), walk_speed=round(pace, 3), height=round(high - low, 3)); print(name, doc[name])


def shots(o, name, clip, frames, fur):
    s = bpy.context.scene; o.data.materials[0].use_nodes = True; o.data.materials[0].node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*fur['color'], 1); bpy.data.materials['animal_black'].diffuse_color = (0, 0, 0, 1)
    if 'cam' not in bpy.data.objects: c = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); s.collection.objects.link(c); s.camera = c; k = o.dimensions.y; c.location = (k * 2.0, -k * 1.3, k * .9); c.rotation_euler = (Vector((0, 0, o.dimensions.z / 2)) - c.location).to_track_quat('-Z', 'Y').to_euler(); c.data.clip_end = 5000; c.data.lens = 60; l = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); l.data.energy = 4; l.rotation_euler = (.7, .5, .3); s.collection.objects.link(l); s.world = bpy.data.worlds.new('w'); s.world.use_nodes = True; s.world.node_tree.nodes['Background'].inputs[0].default_value = (.6, .65, .7, 1)
    s.render.engine = 'BLENDER_EEVEE_NEXT'; s.eevee.taa_render_samples = 8; s.render.resolution_x, s.render.resolution_y = 560, 420; s.view_settings.view_transform = 'Standard'; out = HERE.parents[1] / 'release/city'; out.mkdir(parents=True, exist_ok=True)
    for f in frames: s.frame_set(f); s.render.filepath = str(out / f'{name}_{clip}_{f}.png'); bpy.ops.render.render(write_still=True)


def animals():
    # (forward, side, up) to (forward, side, up), thickness at both ends
    D = [((-.27, 0, .50), (.05, 0, .50), .085, .105), ((.05, 0, .50), (.24, 0, .52), .115, .12), ((.26, 0, .56), (.40, 0, .70), .075, .062), ((.42, 0, .735), (.47, 0, .73), .068, .06), ((.50, 0, .705), (.60, 0, .69), .038, .028), ((.40, .045, .80), (.37, .07, .72), .018, .022), ((-.30, 0, .54), (-.50, 0, .62), .026, .016), ((-.50, 0, .62), (-.58, 0, .74), .016, .010),
         ((.22, .075, .48), (.20, .085, .27), .055, .032), ((.20, .085, .27), (.215, .085, .07), .027, .021), ((.215, .085, .045), (.25, .085, .03), .026, .026), ((-.24, .07, .47), (-.20, .09, .30), .075, .042), ((-.20, .09, .30), (-.30, .09, .17), .034, .023), ((-.30, .09, .17), (-.275, .09, .05), .021, .021), ((-.27, .09, .04), (-.235, .09, .03), .026, .026)]
    B = [('root', (0, 0, .50), (0, 0, .60), None), ('spine', (-.27, 0, .50), (.02, 0, .50), 'root'), ('chest', (.02, 0, .50), (.25, 0, .54), 'spine'), ('neck', (.25, 0, .55), (.40, 0, .70), 'chest'), ('head', (.40, 0, .72), (.60, 0, .69), 'neck'), ('tail0', (-.30, 0, .54), (-.46, 0, .61), 'spine'), ('tail1', (-.46, 0, .61), (-.58, 0, .74), 'tail0')]
    L = dict(fore=('chest', ((.22, .08, .48), (.20, .085, .27), (.215, .085, .07), (.26, .085, .03))), back=('spine', ((-.24, .08, .47), (-.20, .09, .30), (-.30, .09, .17), (-.235, .09, .03))))
    animal('dog', D, B, L, dict(color=(.33, .17, .07), head=(.45, .735), eye=(.055, .036, .025, .010), nose=(.18, -.035, .016)), 24, .40)
    k = .52; S = lambda p: (p[0] * k * 1.02, p[1] * k * .85, p[2] * k * .86); C = [(S(p), S(q), a * k * .92, b * k * .92) for p, q, a, b in D[:4]] + [((.255, 0, .312), (.275, 0, .308), .018, .014), ((.212, .024, .352), (.208, .030, .378), .013, .004), ((-.155, 0, .245), (-.29, 0, .30), .015, .012), ((-.29, 0, .30), (-.33, 0, .42), .012, .010)] + [(S(p), S(q), a * k * .85, b * k * .85) for p, q, a, b in D[8:]]
    B = [(n, S(a), S(b), up) for n, a, b, up in B[:5]] + [('tail0', (-.155, 0, .245), (-.29, 0, .30), 'spine'), ('tail1', (-.29, 0, .30), (-.33, 0, .42), 'tail0')]; L = {n: (up, tuple(S(p) for p in q)) for n, (up, q) in L.items()}
    animal('cat', C, B, L, dict(color=(.42, .22, .09), head=(.24, .325), eye=(.028, .017, .008, .006), nose=(.052, -.012, .005)), 24, .36)
    # A pigeon that stands and pecks: one still mesh, many copies.
    bpy.ops.wm.read_factory_settings(use_empty=True); s = bpy.context.scene; mb = bpy.data.metaballs.new('p'); mb.resolution = .007; ob = bpy.data.objects.new('p', mb); s.collection.objects.link(ob); mb.threshold = .55
    for a, b, r, q in (((-.06, 0, .115), (.05, 0, .145), .038, .048), ((.06, 0, .16), (.075, 0, .215), .030, .021), ((.08, 0, .228), (.088, 0, .228), .020, .018), ((-.06, 0, .115), (-.17, 0, .085), .024, .012)):
        for i in range(9): t = i / 8; e = mb.elements.new(); e.co = Vector(a).lerp(Vector(b), t); e.radius = (r + (q - r) * t) * 1.55; e.stiffness = 4
    bpy.context.view_layer.update(); me = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh(); me.calc_loop_triangles(); v = np.array([q.co[:] for q in me.vertices]); f = np.array([t.vertices[:] for t in me.loop_triangles]); uv = np.c_[(v[:, 0] + .18) / .29, 1 - v[:, 2] / .26]
    def pigeon(k):
        out = {}; put(out, 'pigeon', thin(v, f, uv, int(1400 * k))); put(out, 'pigeon_leg', box((.104, -.004, .218), (.122, .004, .226)))
        for y in (-.022, .022): put(out, 'pigeon_leg', box((-.003, y - .003, 0), (.003, y + .003, .10))); put(out, 'pigeon_leg', box((-.015, y - .012, 0), (.03, y + .012, .005)))
        return out
    levels('pigeon', pigeon, 'prop', (1, .25))


dict(kit=kit, props=props, tree=tree, animals=animals)[GROUP](); (MESHES / f'{GROUP}.json').write_text(json.dumps(doc, indent=1) + '\n', encoding='utf8'); print('DONE', GROUP)

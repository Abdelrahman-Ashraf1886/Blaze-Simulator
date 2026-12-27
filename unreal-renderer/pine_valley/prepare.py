"""Turn Poly Haven's scans into parts a game can draw a thousand times. Run once for each group, they are independent:

    blender -b --factory-startup --python-exit-code 1 -P prepare.py -- pine_tree_01      (or fir_tree_01, or props)

Trees: each kind of twig is photographed once from the full scan, needles and all, from its flat side and its narrow side. The pictures go back to every place
and angle the twig has in the scanned tree, on the scanned trunk and branches. Four levels of detail. Other models only lose triangles.
Writes meshes/*.glb, textures/*, and meshes/<group>.json. See README.md for the sources.
"""
import json, math, shutil, sys
from pathlib import Path
import bpy, numpy as np
HERE = Path(__file__).resolve().parent; sys.dont_write_bytecode = True; sys.path[:0] = [str(HERE), str(HERE.parent / 'campus_v9')]; import gltf, scan
GROUP = sys.argv[sys.argv.index('--') + 1]; MESHES, PICTURES = HERE / 'meshes', HERE / 'textures'; MESHES.mkdir(exist_ok=True); PICTURES.mkdir(exist_ok=True); doc = {}; GRID, SIZE = 4, 2048
unit = lambda v: v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def blend(name, v, f, uv, material=None):
    me = bpy.data.meshes.new(name); f = np.asarray(f, np.int32); me.vertices.add(len(v)); me.vertices.foreach_set('co', np.asarray(v, 'f').ravel()); me.loops.add(f.size); me.loops.foreach_set('vertex_index', f.ravel()); me.polygons.add(len(f)); me.polygons.foreach_set('loop_start', np.arange(0, f.size, 3, dtype=np.int32)); me.polygons.foreach_set('use_smooth', np.ones(len(f), bool))
    me.uv_layers.new(name='UVMap').data.foreach_set('uv', np.asarray(uv, 'f')[f.ravel()].ravel()); me.update(calc_edges=True); me.validate(); ob = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(ob); material and me.materials.append(material); return ob


def thin(v, f, uv, target):
    """Fewer triangles, same picture coordinates. Seams are welded first, or they would tear open."""
    ob = blend('thin', v, f, uv)
    for kind, values in (('WELD', dict(merge_threshold=1e-5)), ('DECIMATE', dict(ratio=min(1, target / len(f))))): q = ob.modifiers.new(kind, kind); [setattr(q, k, x) for k, x in values.items()]
    me = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh(); me.calc_loop_triangles(); T = len(me.loop_triangles); L = np.empty(T * 3, np.int32); me.loop_triangles.foreach_get('loops', L); V = np.empty(len(me.loops), np.int32); me.loops.foreach_get('vertex_index', V); P = np.empty(len(me.vertices) * 3, 'f'); me.vertices.foreach_get('co', P); U = np.empty(len(me.loops) * 2, 'f'); me.uv_layers[0].data.foreach_get('uv', U); N = np.empty(len(me.loops) * 3, 'f'); me.corner_normals.foreach_get('vector', N)
    row = np.c_[P.reshape(-1, 3)[V[L]], N.reshape(-1, 3)[L], U.reshape(-1, 2)[L]]; _, at, back = np.unique(np.round(row, 4), axis=0, return_index=True, return_inverse=True); row = row[at]; bpy.data.objects.remove(ob); return row[:, :3], back.reshape(-1, 3), unit(row[:, 3:6]), row[:, 6:]


def longest(v, f, share):
    """Only the largest loose parts: of thousands of branches, those that show from afar."""
    cut = scan.pieces(len(v), f); size = np.linalg.norm(np.maximum.reduceat(v, cut[:-1]) - np.minimum.reduceat(v, cut[:-1]), axis=1); keep = size >= np.quantile(size, 1 - share); f = f[keep[np.searchsorted(cut, f[:, 0], 'right') - 1]]; used, f = np.unique(f, return_inverse=True); return used, f.reshape(-1, 3)


def join(rows): start = np.cumsum([0] + [len(r[0]) for r in rows]); return tuple(np.concatenate(x) for x in ([r[0] for r in rows], [np.asarray(r[1]) + s for r, s in zip(rows, start)], [r[2] for r in rows], [r[3] for r in rows]))


def kinds_of(tree, parts):
    """The tree's twigs, with kinds of the same shape put together: they share one picture."""
    mat, v, n, uv, f = next(p for p in parts if p[0].endswith('_twig')); found, _, _ = scan.twigs(v, uv, f); out = []
    for q in found:
        own = np.asarray(v, float)[q['stem']]; mark = uv[q['stem']].tobytes()
        for o in out:
            if o['mark'] == mark:
                R, s, t, miss = scan.rigid(o['own'], own)
                if miss < .012 * max(1, s): o['fits'] += [(A @ R, a * s, a * A @ t + b) for A, a, b in q['fits']]; break
        else: used, faces = np.unique(f[q['faces']], return_inverse=True); out.append(dict(mark=mark, own=own, fits=list(q['fits']), v=np.asarray(v, float)[used], f=faces.reshape(-1, 3), uv=uv[used], needles=q['needles']))
    return out


def tree_group(name, scale_px=.94):
    trees = scan.read(name); kinds, shared = {}, []
    for tree, parts in trees.items():
        kinds[tree] = []
        for q in kinds_of(tree, parts):
            for i, o in enumerate(shared):
                if o['mark'] == q['mark']:
                    R, s, t, miss = scan.rigid(o['own'], q['own'])
                    if miss < .012 * max(1, s): kinds[tree].append((i, [(A @ R, a * s, a * A @ t + b) for A, a, b in q['fits']])); break
            else: shared.append(q); kinds[tree].append((len(shared) - 1, q['fits']))
    print(name, 'kinds of twig', len(shared), [len(q['v']) for q in shared], flush=True)
    if len(shared) * 2 > GRID * GRID: raise RuntimeError(f'{name}: {len(shared)} kinds do not fit in the picture')
    # Photograph: colour with soft shade between the needles, and the direction the surface faces.
    scene = bpy.context.scene; [bpy.data.objects.remove(o) for o in list(bpy.data.objects)]; scene.render.engine = 'CYCLES'; scene.cycles.samples = 24; scene.cycles.use_denoising = False; scene.render.film_transparent = True; scene.render.resolution_x = scene.render.resolution_y = SIZE; scene.view_settings.view_transform = 'Standard'; scene.render.image_settings.file_format = 'PNG'; scene.render.image_settings.color_mode = 'RGBA'
    m = bpy.data.materials.new('photo'); m.use_nodes = True; t = m.node_tree; t.nodes.clear(); new = t.nodes.new; pic = new('ShaderNodeTexImage'); pic.image = bpy.data.images.load(str(next((scan.SCANS / name / 'textures').glob('*_twig_diff_*')))); ao = new('ShaderNodeAmbientOcclusion'); ao.inputs['Distance'].default_value = .12; ao.samples = 8; ramp = new('ShaderNodeMapRange'); ramp.inputs['To Min'].default_value = .38; mul = new('ShaderNodeVectorMath'); mul.operation = 'SCALE'; glow = new('ShaderNodeEmission'); out = new('ShaderNodeOutputMaterial'); link = t.links.new
    link(ao.outputs['AO'], ramp.inputs['Value']); link(pic.outputs['Color'], mul.inputs[0]); link(ramp.outputs['Result'], mul.inputs['Scale']); link(mul.outputs[0], glow.inputs['Color']); hole = new('ShaderNodeTexImage'); hole.image = bpy.data.images.load(str(next((scan.SCANS / name / 'textures').glob('*_twig_alpha_*')))); hole.image.colorspace_settings.name = 'Non-Color'; mix = new('ShaderNodeMixShader'); link(hole.outputs['Color'], mix.inputs[0]); link(new('ShaderNodeBsdfTransparent').outputs[0], mix.inputs[1]); link(glow.outputs[0], mix.inputs[2]); link(mix.outputs[0], out.inputs['Surface'])
    geo, xf = new('ShaderNodeNewGeometry'), new('ShaderNodeVectorMath'); xf.operation = 'MULTIPLY_ADD'; xf.inputs[1].default_value = xf.inputs[2].default_value = (.5, .5, .5); link(geo.outputs['Normal'], xf.inputs[0])
    for i, q in enumerate(shared):
        root = q['own'][0]; c = q['v'].mean(0); w, e = np.linalg.eigh(np.cov((q['v'] - c).T)); x, z = e[:, 2], e[:, 0]; x = x if (c - q['own']).mean(0) @ x < 0 or True else -x
        # The stem's thick end is where the scan's stem starts to branch: take the end with fewer needles as the root.
        s = (q['v'] - c) @ x; x = -x if np.quantile(s, .98) + np.quantile(s, .02) < 0 else x; y = np.cross(z, x); q['frame'] = np.stack([x, y, z], 1); q['at'] = c; q['views'] = []
        for k, (a, b, d) in enumerate(((x, y, z), (x, z, -y))):
            p = (q['v'] - c) @ np.stack([a, b, d], 1); lo, hi = p.min(0), p.max(0); fit = scale_px / max(hi[0] - lo[0], hi[1] - lo[1]); cell = 2 * i + k; mid = (lo + hi) / 2; place = np.array([cell % GRID + .5, cell // GRID + .5, 0]); blend(f'k{i}{k}', (p - mid) * fit + place, q['f'], q['uv'] * (1, -1) + (0, 1), m); half = (hi - lo)[:2] / 2; q['views'].append((a, b, mid, half, place[:2], fit))
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); scene.collection.objects.link(cam); cam.data.type = 'ORTHO'; cam.data.ortho_scale = GRID; cam.location = (GRID / 2, GRID / 2, 10); scene.camera = cam; scene.world = scene.world or bpy.data.worlds.new('w'); raw = {}
    for key in ('color', 'normal'):
        if key == 'normal': link(xf.outputs[0], glow.inputs['Color']); scene.view_settings.view_transform = 'Raw'
        scene.render.filepath = str(PICTURES / f'{name}_{key}_raw.png'); bpy.ops.render.render(write_still=True); im = bpy.data.images.load(scene.render.filepath); im.colorspace_settings.name = 'Non-Color'; a = np.empty(SIZE * SIZE * 4, 'f'); im.pixels.foreach_get(a); raw[key] = a.reshape(SIZE, SIZE, 4)
        Path(scene.render.filepath).unlink()
    alpha = raw['color'][..., 3]
    for key, a in raw.items():       # spread colours into the empty part, or dark rims show around the needles
        c, w = a[..., :3] * (alpha > .3)[..., None], (alpha > .3).astype('f')
        for _ in range(24):
            near = [np.roll(np.roll(c, i, 0), j, 1) for i in (-1, 0, 1) for j in (-1, 0, 1)]; nw = [np.roll(np.roll(w, i, 0), j, 1) for i in (-1, 0, 1) for j in (-1, 0, 1)]; s = sum(nw); fill = (w == 0) & (s > 0); c[fill] = (sum(near)[fill] / s[fill][:, None]); w[fill] = 1
        c[w == 0] = a[..., :3][alpha > .3].mean(0); rgba = np.dstack([c, alpha if key == 'color' else np.ones_like(alpha)]); im = bpy.data.images.new(key, SIZE, SIZE, alpha=True); im.colorspace_settings.name = 'Non-Color'; im.alpha_mode = 'CHANNEL_PACKED'; im.pixels.foreach_set(rgba.astype('f').ravel()); im.filepath_raw = str(PICTURES / f'{name}_twig_{key}.png'); im.file_format = 'PNG'; im.save()
    print('cover of the picture %.2f' % (alpha > .3).mean(), flush=True)
    for p in (scan.SCANS / name / 'textures').iterdir():
        if '_twig_' not in p.name and '_arm_' not in p.name: shutil.copyfile(p, PICTURES / p.name.replace('_1k', ''))
    for tree, parts in trees.items():
        wood = [p for p in parts if not p[0].endswith('_twig')]; total = sum(len(q[1]) for q in kinds[tree]); trunk = next(p for p in wood if '_trunk_' in p[0]); tv = np.asarray(trunk[1]); ring = tv[(tv[:, 2] > 1.1) & (tv[:, 2] < 1.6)]; axis = (ring[:, :2].min(0) + ring[:, :2].max(0)) / 2; radius = float(np.median(np.linalg.norm(ring[:, :2] - axis, axis=1))); top = max(float(np.asarray(p[1])[:, 2].max()) for p in parts); heart = np.array([*axis, top * .45]); row = {}
        for lod, (share, grow, side, t_tris, b_tris, d_tris) in enumerate(((1, 1.04, True, 2600, 4200, 700), (1, 1.12, False, 800, 1300, 0), (.42, 1.62, False, 260, 260, 0), (.13, 2.7, False, 90, 0, 0))):
            out, cards, rng = {}, [], np.random.default_rng(4)
            for mat, v, n, uv, f in wood:
                want = t_tris if '_trunk_' in mat else d_tris if 'dead' in mat else b_tris
                if not want: continue
                used, g = (np.arange(len(v)), f) if lod == 0 or '_trunk_' in mat else longest(np.asarray(v), f, (0, .3, .07)[lod]); bark = mat.replace('_dead_branches', '_bark'); out[bark] = join(([out[bark]] if bark in out else []) + [thin(v[used], g, uv[used], want)])
            for i, fits in kinds[tree]:
                q = shared[i]; R = np.array([a for a, _, _ in fits]); S = np.array([s for _, s, _ in fits]); T = np.array([t for _, _, t in fits]); pick = rng.random(len(fits)) < share; R, S, T = R[pick], S[pick], T[pick]
                for a, b, mid, half, place, fit in q['views'][:2 if side else 1]:
                    c = q['at'] + a * mid[0] + b * mid[1] + np.cross(a, b) * mid[2]; corner = np.array([(-1, -1), (1, -1), (1, 1), (-1, 1)]); local = c + ((corner * half * grow)[:, :1] * a + (corner * half * grow)[:, 1:] * b); u = (place + corner * half * fit) / GRID; u = np.c_[u[:, 0], 1 - u[:, 1]]
                    p = (S[:, None, None] * np.einsum('nij,kj->nki', R, local) + T[:, None]).reshape(-1, 3); face = np.einsum('nij,j->ni', R, np.cross(a, b)); away = unit((S[:, None] * np.einsum('nij,j->ni', R, c) + T) - heart); normal = unit(np.repeat(away * (1, 1, .7) + (0, 0, .35), 4, 0) + .35 * np.repeat(np.sign((face * away).sum(1))[:, None] * face, 4, 0)); k = np.arange(len(R))[:, None] * 4; cards.append((p, np.concatenate([k + [0, 1, 2], k + [0, 2, 3]]), normal, np.tile(u, (len(R), 1))))
            out[f'{name}_twig'] = join(cards); file = tree if lod == 0 else f'{tree}_lod{lod}'; row[file] = gltf.write(MESHES, file, out, 'tree')
        doc[tree] = dict(lods=row, radius=round(radius, 3), axis=[round(float(a), 3) for a in axis], height=round(top, 2), twigs=total)


def level(name, objects):
    """This log was scanned resting on one end. Lay it flat, or it seems to float."""
    if name != 'dead_tree_trunk_02': return objects
    a = np.radians(9.3); R = np.array([[np.cos(a), 0, np.sin(a)], [0, 1, 0], [-np.sin(a), 0, np.cos(a)]]); return {k: [(m, np.asarray(v) @ R.T, np.asarray(n) @ R.T, uv, f) for m, v, n, uv, f in rows] for k, rows in objects.items()}


def prop(name, keep, tris, label):
    for ob, parts in level(name, scan.read(name)).items():
        if keep and not any(k in ob for k in keep): continue
        row, whole = {}, sum(len(p[4]) for p in parts)
        for lod, part in enumerate((1, .3, .08) if label != 'plant' else (1, .4)):
            want = max(24, int(min(tris, whole) * part)); out = {mat: thin(v, f, uv, max(12, want * len(f) // whole)) for mat, v, n, uv, f in parts}; file = ob if lod == 0 else f'{ob}_lod{lod}'; row[file] = gltf.write(MESHES, file, out, label)
        doc[ob] = dict(lods=row)
    for p in (scan.SCANS / name / 'textures').iterdir():
        if p.suffix == '.jpg' and not (label == 'plant' and '_diff_' in p.name) and '_arm_' not in p.name: shutil.copyfile(p, PICTURES / p.name.replace('_2k', ''))
    if label == 'plant':             # colour and transparency in one picture
        both = [bpy.data.images.load(str(next((scan.SCANS / name / 'textures').glob(f'*_{k}_*')))) for k in ('diff', 'alpha')]; data = []
        for im in both: im.colorspace_settings.name = 'Non-Color'; im.scale(1024, 1024); a = np.empty(1024 * 1024 * 4, 'f'); im.pixels.foreach_get(a); data.append(a.reshape(-1, 4))
        data[0][:, 3] = data[1][:, 0]; im = bpy.data.images.new(name, 1024, 1024, alpha=True); im.colorspace_settings.name = 'Non-Color'; im.alpha_mode = 'CHANNEL_PACKED'; im.pixels.foreach_set(data[0].ravel()); im.filepath_raw = str(PICTURES / f'{name}_color.png'); im.file_format = 'PNG'; im.save(); print(name, 'share left standing %.2f' % (data[1][:, 0] > .4).mean())


if GROUP == 'props':
    for name, keep, tris, label in (('rock_moss_set_01', None, 3500, 'rock'), ('rock_moss_set_02', None, 2600, 'rock'), ('boulder_01', None, 4000, 'rock'), ('dead_tree_trunk', None, 3500, 'wood'), ('dead_tree_trunk_02', None, 4000, 'wood'), ('tree_stump_01', None, 3000, 'wood'), ('tree_stump_02', None, 3000, 'wood'), ('root_cluster_01', None, 6000, 'wood'), ('dry_branches_medium_01', None, 900, 'wood'), ('bark_debris_01', ('_a', '_c'), 500, 'wood'),
                                    ('fern_02', None, 2400, 'plant'), ('grass_medium_01', ('large_b', 'mid_a', 'mid_c', 'tall_a', 'tall_b', 'tall_c'), 700, 'plant'), ('grass_medium_02', ('_c', '_d', '_e'), 700, 'plant'), ('celandine_01', ('_a', '_b'), 600, 'plant'), ('dandelion_01', ('_c', '_d'), 900, 'plant')): prop(name, keep, tris, label)
else: tree_group(GROUP)
(MESHES / f'{GROUP}.json').write_text(json.dumps(doc, indent=1) + '\n', encoding='utf8'); print('DONE', GROUP)

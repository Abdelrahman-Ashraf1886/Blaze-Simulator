"""Make the light garden plants and the lawn grass of step 04, from code only. No downloaded models.

    blender -b --factory-startup --python-exit-code 1 -P make_plants.py

Writes plants/*.glb and plants/plants.json. Run make_grass.py afterwards: it replaces the lawn patch with a thicker one. Plants keep the height, pivot and positions of the kit parts they replace; build_campus.py
swaps them in. Collision still comes from the V9 files. In every mesh UV.y runs from 0 at the root of a leaf to 1 at its tip.
"""
import json, math, pathlib, random
import bpy
HERE = pathlib.Path(__file__).resolve().parent; OUT = HERE / 'plants'; OUT.mkdir(exist_ok=True); TAU = math.tau
LAYOUT = json.loads((HERE / 'layout.json').read_text(encoding='utf8')); CAMPUS = json.loads((HERE.parents[1] / 'scripts/alamein/world/v9/campus_v9.json').read_text(encoding='utf8'))
MATERIALS = dict(leaf=('6d8a3a', .7), leaf_dark=('3f5a2c', .75), leaf_dry=('8f7a50', .9), bark=('6b5138', .95), trunk=('a98a62', .95), core=('3a4d26', 1), blade=('76854f', .8), blade_dry=('9a9159', .9)); doc = dict(materials={k: dict(color=c, roughness=r, metallic=0) for k, (c, r) in MATERIALS.items()}, meshes={}, replaces={}, grass=[])


class Plant:
    def __init__(self): self.v, self.n, self.t, self.f, self.m = [], [], [], [], []
    def add(self, material, points, faces, root_to_tip, normals=None):
        i = len(self.v); self.v += points; self.t += root_to_tip; self.n += normals or [None] * len(points); self.f += [tuple(i + k for k in q) for q in faces]; self.m += [material] * len(faces)
    def ring(self, material, rings, sides):
        """A round stem through rings of (x, y, z, radius)."""
        p, n = [], []
        for j, (x, y, z, r) in enumerate(rings):
            for k in range(sides): a = TAU * k / sides; p.append((x + r * math.cos(a), y + r * math.sin(a), z)); n.append((math.cos(a), math.sin(a), .1))
        self.add(material, p, [q for j in range(len(rings) - 1) for k in range(sides) for a, b in [(j * sides + k, j * sides + (k + 1) % sides)] for q in ((a, b, b + sides), (a, b + sides, a + sides))], [0.5] * len(p), n)
    def save(self, name, label, replaces=None):
        used = list(dict.fromkeys(self.m)); me = bpy.data.meshes.new(name); me.from_pydata(self.v, [], self.f)
        for k in used: me.materials.append(bpy.data.materials.get(k) or bpy.data.materials.new(k))
        me.polygons.foreach_set('material_index', [used.index(k) for k in self.m]); me.polygons.foreach_set('use_smooth', [True] * len(self.f)); uv = me.uv_layers.new(name='UVMap')
        # glTF flips V, so 1 - v here arrives in Unreal as v.
        for l in me.loops: uv.data[l.index].uv = (.5, 1 - self.t[l.vertex_index])
        me.update(); own = [tuple(v.normal) for v in me.vertices]; me.normals_split_custom_set_from_vertices([n or o for n, o in zip(self.n, own)])
        ob = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(ob); bpy.ops.object.select_all(action='DESELECT'); ob.select_set(True); bpy.context.view_layer.objects.active = ob
        bpy.ops.export_scene.gltf(filepath=str(OUT / f'{name}.glb'), use_selection=True, export_image_format='NONE', export_yup=True)
        doc['meshes'][name] = dict(label=label, triangles=len(self.f), min=[round(min(p[i] for p in self.v), 4) for i in range(3)], max=[round(max(p[i] for p in self.v), 4) for i in range(3)])
        if replaces: doc['replaces'][replaces] = name
        print(name, len(self.f), 'triangles', doc['meshes'][name]['min'], doc['meshes'][name]['max'])


def unit(v): d = math.sqrt(sum(c * c for c in v)) or 1; return tuple(c / d for c in v)


def fan(p, base, turn, tilt, stalk, size, blades, rng, material, droop):
    """One leaf of a fan palm: a stalk and a half disc of narrow, folded blades with hanging tips."""
    d = (math.cos(turn) * math.cos(tilt), math.sin(turn) * math.cos(tilt), math.sin(tilt)); s = (-math.sin(turn), math.cos(turn), 0); up = (d[1] * s[2] - d[2] * s[1], d[2] * s[0] - d[0] * s[2], d[0] * s[1] - d[1] * s[0]); up = tuple(-c for c in up) if up[2] < 0 else up
    tip = tuple(b + stalk * c for b, c in zip(base, d)); w = .013; p.add(material, [tuple(b - w * c for b, c in zip(base, s)), tuple(b + w * c for b, c in zip(base, s)), tuple(b + w * .5 * c for b, c in zip(tip, s)), tuple(b - w * .5 * c for b, c in zip(tip, s))], [(0, 1, 2), (0, 2, 3)], [0, 0, .2, .2])
    def at(t, r, fold, sag): return tuple(tip[i] + r * (math.cos(t) * d[i] + math.sin(t) * s[i]) + fold * up[i] - (sag if i == 2 else 0) for i in range(3))
    for k in range(blades):
        t = -2.0 + 4.0 * k / (blades - 1) + rng.uniform(-.03, .03); L = size * (1 - .3 * (abs(t) / 2) ** 2) * rng.uniform(.88, 1.06); h = .062; g = droop * rng.uniform(.6, 1.4)
        q = [tip, at(t - h, L * .55, 0, g * .12), at(t, L * .55, .022, g * .12), at(t + h, L * .55, 0, g * .12), at(t, L, 0, g * .5)]
        p.add(material, q, [(0, 1, 2), (0, 2, 3), (1, 4, 2), (2, 4, 3)], [.15, .6, .5, .6, 1], [unit(tuple(.75 * u + .25 * c for u, c in zip(up, (math.cos(turn), math.sin(turn), .4))))] * 5)


for name, seed, height, radius, leaves, dry, stalk, size, blades in (('fan_palm_tall', 2, 4.6, .19, 36, 13, .8, .84, 20), ('fan_palm_low', 1, .95, .17, 28, 6, .72, .74, 18)):
    rng = random.Random(seed); p = Plant(); steps = int(height / .1) + 1
    p.ring('trunk', [(.02 * math.sin(j * .5), .02 * math.cos(j * .4), min(height, j * height / steps), radius * (1.3 - .38 * min(1, j / steps * 1.6)) * (1.16 if j % 2 else .93)) for j in range(steps + 1)], 12)
    for k in range(dry): fan(p, (0, 0, height - .12 - .25 * rng.random()), k * 2.39996 + .4, -1.0 - .35 * rng.random(), stalk * .55, size * .8, 10, rng, 'leaf_dry', .35)
    for k in range(leaves): fan(p, (0, 0, height - .04), k * 2.39996, 1.32 - 1.75 * k / leaves, stalk * rng.uniform(.78, 1), size, blades, rng, 'leaf' if rng.random() < .68 else 'leaf_dark', .3 + .3 * k / leaves)
    p.save(f'plant_{name}', 'vegetation', name)

rng = random.Random(3); p = Plant(); p.ring('bark', [(.03 * math.sin(z), .02 * math.cos(z * 1.3), z, .13 * (1 - z / 7.2) + .012) for z in [i * .55 for i in range(13)]], 8)
for k in range(104):              # feathery tree: many thin branches with hanging needle sprays
    z = .95 + 5.45 * (k / 104) ** .9; a = k * 2.39996; L = (1.35 * (1 - (z - 1) / 6.2) + .2) * rng.uniform(.65, 1.15); e = (L * math.cos(a), L * math.sin(a), z + .42 * L)
    p.add('bark', [(0, 0, z - .012), (0, 0, z + .012), e], [(0, 1, 2)], [.4, .4, .4])
    for j in range(30):
        f = .12 + .88 * j / 29; c = tuple((1 - f) * u + f * v for u, v in zip((0, 0, z), e)); t = a + rng.uniform(-1.5, 1.5); q = rng.uniform(.2, .42); d = (q * math.cos(t), q * math.sin(t), rng.uniform(-.26, .1)); w = (-math.sin(t) * .036, math.cos(t) * .036, .02); n = unit((c[0] + d[0], c[1] + d[1], .55)); m = tuple(u + .55 * v for u, v in zip(c, d))
        p.add('leaf_dark' if rng.random() < .7 else 'leaf', [c, tuple(u - v for u, v in zip(m, w)), tuple(u + v for u, v in zip(m, w)), tuple(u + v - (.06 if i == 2 else 0) for i, (u, v) in enumerate(zip(c, d)))], [(0, 1, 2), (1, 3, 2)], [.2, .6, .6, 1], [n] * 4)
p.save('plant_casuarina', 'vegetation', 'casuarina')

rng = random.Random(7); p = Plant(); lump = [(rng.uniform(0, TAU), rng.uniform(-.2, 1.2), rng.uniform(.04, .1)) for _ in range(9)]
def body(a, b, r):               # a clipped bush with soft lumps
    q = (math.cos(a) * math.cos(b), math.sin(a) * math.cos(b), math.sin(b)); s = r + sum(h * max(0, sum(u * v for u, v in zip(q, (math.cos(x) * math.cos(y), math.sin(x) * math.cos(y), math.sin(y))))) ** 6 for x, y, h in lump); return (q[0] * s, q[1] * s, max(.0, .47 + q[2] * s * .98)), q
grid = [[body(TAU * i / 10, -1.1 + 2.6 * j / 5, .4) for i in range(10)] for j in range(6)]; p.add('core', [q[0] for r in grid for q in r], [f for j in range(5) for i in range(10) for a, b in [(j * 10 + i, j * 10 + (i + 1) % 10)] for f in ((a, b, b + 10), (a, b + 10, a + 10))], [.1] * 60, [q[1] for r in grid for q in r])
for k in range(1150):
    b = math.asin(max(-.75, min(1, 1 - 1.75 * (k + .5) / 1150))); a = k * 2.39996; c, n = body(a, b, rng.uniform(.43, .6)); t = rng.uniform(0, TAU); x = unit((-n[1] + .001, n[0], .3 * math.sin(t))); y = unit((n[0] * .55 + math.cos(t) * .4, n[1] * .55 + math.sin(t) * .4, n[2] * .4 + .55)); l, w = rng.uniform(.09, .14), rng.uniform(.03, .044)
    p.add('leaf_dark' if rng.random() < .62 else 'leaf', [c, tuple(u + l * .5 * v - w * q for u, v, q in zip(c, y, x)), tuple(u + l * v for u, v in zip(c, y)), tuple(u + l * .5 * v + w * q for u, v, q in zip(c, y, x))], [(0, 1, 2), (0, 2, 3)], [.25, .6, 1, .6], [unit((n[0], n[1], n[2] + .35))] * 4)
p.save('plant_shrub', 'vegetation', 'shrub')

PATCH = 1.0; rng = random.Random(5); p = Plant()
for _ in range(330):             # one square metre of mown lawn, repeated and turned
    x, y, a, h = rng.uniform(-.53, .53), rng.uniform(-.53, .53), rng.uniform(0, TAU), rng.uniform(.03, .075); c, s = math.cos(a) * .0055, math.sin(a) * .0055; q = rng.uniform(0, TAU); l = h * rng.uniform(.15, .7)
    p.add('blade' if rng.random() < .86 else 'blade_dry', [(x - c, y - s, -.005), (x + c, y + s, -.005), (x + l * math.cos(q), y + l * math.sin(q), h)], [(0, 1, 2)], [0, 0, 1], [(0, 0, 1)] * 3)
p.save('grass_patch', 'grass')


def inside(p, o):
    hit = False
    for a, b in zip(o, o[1:] + o[:1]):
        if (a[1] > p[1]) != (b[1] > p[1]) and p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]: hit = not hit
    return hit


rng = random.Random(9); ground = CAMPUS['ground']; hard = [q['outline'] for q in ground if q['kind'] in ('paving', 'water', 'asphalt')]
for q in ground:
    if q['kind'] != 'grass': continue
    o = q['outline']; z = LAYOUT['meshes'][q['id']]['max'][2]; x0, x1, y0, y1 = min(v[0] for v in o), max(v[0] for v in o), min(v[1] for v in o), max(v[1] for v in o)
    for i in range(int((x1 - x0) / PATCH) + 1):
        for j in range(int((y1 - y0) / PATCH) + 1):
            x, y = x0 + (i + .5) * PATCH, y0 + (j + .5) * PATCH; corners = [(x + u, y + v) for u in (-.45, .45) for v in (-.45, .45)]
            if all(inside(c, o) for c in corners) and not any(inside(c, h) for c in corners for h in hard): doc['grass'].append([round(x, 2), round(y, 2), z, rng.choice((0, 90, 180, 270)), 1, 1, round(rng.uniform(.8, 1.2), 2)])
(OUT / 'plants.json').write_text(json.dumps(doc, separators=(',', ':')).replace('],[', '],\n[') + '\n', encoding='utf8'); print('GRASS PATCHES', len(doc['grass']))

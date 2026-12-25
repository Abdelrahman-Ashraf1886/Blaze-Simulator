"""Make the signs, the mosque front and the decal masks of step 07, from code only.

    blender -b --factory-startup --python-exit-code 1 -P make_details.py

Writes details/*.glb, details/*.png and details/details.json for build_details.py. Sign texts are the uses in campus_v9.json. There is no photo of the
mosque's front in the sources, so its arches and portal are a plain design on the walls of the V9 outline, and stand out less than 0.35 m from them.
"""
import json, math, pathlib, random
import bpy, numpy as np
HERE = pathlib.Path(__file__).resolve().parent; OUT = HERE / 'details'; OUT.mkdir(exist_ok=True); LAYOUT = json.loads((HERE / 'layout.json').read_text(encoding='utf8')); CAMPUS = json.loads((HERE.parents[1] / 'scripts/alamein/world/v9/campus_v9.json').read_text(encoding='utf8')); B = {b['id']: b for b in CAMPUS['buildings']}
doc = dict(meshes={}, placements={}, decals=[])


def save(name, ob):
    bpy.ops.object.select_all(action='DESELECT'); ob.select_set(True); bpy.context.view_layer.objects.active = ob; ob.name = ob.data.name = name
    bpy.ops.export_scene.gltf(filepath=str(OUT / f'{name}.glb'), use_selection=True, export_image_format='NONE', export_yup=True); v = [p.co for p in ob.data.vertices]
    doc['meshes'][name] = dict(label='detail', triangles=sum(len(p.vertices) - 2 for p in ob.data.polygons), min=[round(min(p[i] for p in v), 4) for i in range(3)], max=[round(max(p[i] for p in v), 4) for i in range(3)]); print(name, doc['meshes'][name])
def material(k): return bpy.data.materials.get(k) or bpy.data.materials.new(k)


# Signs: raised letters on the parapet above each main door. A part's x runs along the wall and -y points away from it.
front = LAYOUT['meshes']['parapet']['min'][1]
for key, at in (('A2', (243.38, 147.95)), ('AI', (301.245, 175.845)), ('LOG', (366.885, 125.7)), ('B1', (429.66, 105.965))):
    row = next(r for r in LAYOUT['placements']['entrance'] if math.dist(r[:2], at) < .1); c = bpy.data.curves.new(key, 'FONT'); c.body = B[key]['use'].split(',')[0].upper(); c.align_x, c.align_y, c.extrude, c.size, c.space_character = 'CENTER', 'CENTER', .035, .72, 1.12; o = bpy.data.objects.new(key, c); bpy.context.scene.collection.objects.link(o); bpy.context.view_layer.update()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get())); bpy.data.objects.remove(o); wide = max(v.co.x for v in me.vertices) - min(v.co.x for v in me.vertices); k = min(1, 10.4 / wide)
    for v in me.vertices: x, y, z = v.co; v.co = (x * k, front - .035 - z, y * k)
    me.materials.clear(); me.materials.append(material('navy')); me.update(); o = bpy.data.objects.new(key, me); bpy.context.scene.collection.objects.link(o); save(f'sign_{key}', o); doc['placements'][f'sign_{key}'] = [[row[0], row[1], round(B[key]['top_m'] - .9 + .45, 3), row[3], 1, 1, 1]]


class Mesh:
    def __init__(self): self.v, self.f, self.m = [], [], []
    def add(self, mat, v, f): i = len(self.v); self.v += v; self.f += [tuple(i + k for k in q) for q in f]; self.m += [mat] * len(f)
    def slab(self, mat, line, y0, y1):
        """A flat shape in the wall plane (x, z), counter-clockwise, from depth y0 forward to y1 (more negative)."""
        n = len(line); self.add(mat, [(x, y1, z) for x, z in line] + [(x, y0, z) for x, z in line], [tuple(range(n)), *[(i, n + i, n + (i + 1) % n, (i + 1) % n) for i in range(n)]])
    def frame(self, mat, outer, inner, y0, y1):
        n = len(outer); q = lambda k: range(k * n, k * n + n); ring = [(x, y1, z) for x, z in outer] + [(x, y1, z) for x, z in inner] + [(x, y0, z) for x, z in outer] + [(x, y0, z) for x, z in inner]
        self.add(mat, ring, [f for i in range(n - 1) for f in ((i, i + 1, n + i + 1, n + i), (i, 2 * n + i, 2 * n + i + 1, i + 1), (n + i, n + i + 1, 3 * n + i + 1, 3 * n + i))])
    def build(self, name):
        used = list(dict.fromkeys(self.m)); me = bpy.data.meshes.new(name); me.from_pydata(self.v, [], self.f); [me.materials.append(material(k)) for k in used]; me.polygons.foreach_set('material_index', [used.index(k) for k in self.m]); me.update(); o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o); return o


def arch(x, w, z0, spring, n=9):
    """A pointed arch from the left foot over the point to the right foot."""
    r = w * 1.25; c = w / 2 - r; top = math.acos((r - w / 2) / r); side = [(x + c + r * math.cos(top * i / n), spring + r * math.sin(top * i / n)) for i in range(n + 1)]
    return [(x + w / 2, z0), *side, *[(2 * x - p, z) for p, z in side[::-1][1:]], (x - w / 2, z0)]


m = B['M']; o = m['outline']; area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(o, o[1:] + o[:1])); o = o if area > 0 else o[::-1]; top = m['top_m']; plaza = (222, 113)
sides = [(a, b, ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) for a, b in zip(o, o[1:] + o[:1])]; main = min(sides, key=lambda s: math.dist(s[2], plaza)); L = math.dist(main[0], main[1])
for name, door in (('mosque_wall', False), ('mosque_front', True)):
    q = Mesh(); step = L / 7; h = L / 2
    q.slab('concrete', [(-h, 0), (h, 0), (h, .9), (-h, .9)], .02, -.1); q.slab('white', [(-h, top - 1.0), (h, top - 1.0), (h, top - .62), (-h, top - .62)], .02, -.22); q.slab('stucco_dark', [(-h, 8.55), (h, 8.55), (h, 8.8), (-h, 8.8)], .02, -.08)
    for i in range(int(L / .9)):         # stepped crest on the roof edge
        x = -h + (i + .5) * L / int(L / .9); q.slab('white', [(x - .3, top - .05), (x + .3, top - .05), (x + .3, top + .3), (x + .14, top + .3), (x + .14, top + .6), (x - .14, top + .6), (x - .14, top + .3), (x - .3, top + .3)], .0, -.2)
    for i in range(7):
        x = -h + (i + .5) * step
        if door and 2 <= i <= 4: continue
        q.slab('glass', arch(x, 1.5, 1.5, 5.6), .02, -.03); q.frame('white', arch(x, 2.05, 1.3, 5.6), arch(x, 1.5, 1.5, 5.6), .02, -.16); q.slab('white', [(x - 1.1, 1.18), (x + 1.1, 1.18), (x + 1.1, 1.36), (x - 1.1, 1.36)], .02, -.24)
        for z in (2.9, 4.3, 5.7): q.slab('frame', [(x - .74, z - .035), (x + .74, z - .035), (x + .74, z + .035), (x - .74, z + .035)], -.02, -.07)
        q.slab('frame', [(x - .035, 1.5), (x + .035, 1.5), (x + .035, 7.2), (x - .035, 7.2)], -.02, -.07); q.slab('glass', arch(x, .8, 9.25, 10.0, 6), .02, -.03); q.frame('white', arch(x, 1.1, 9.15, 10.0, 6), arch(x, .8, 9.25, 10.0, 6), .02, -.12)
    if door:                              # portal: tall panel, two nested arches, a wooden double door
        q.slab('stucco', [(-3.6, 0), (3.6, 0), (3.6, 11.2), (-3.6, 11.2)], .02, -.24); q.slab('white', [(-3.75, 11.0), (3.75, 11.0), (3.75, 11.35), (-3.75, 11.35)], .02, -.34); q.frame('white', arch(0, 5.4, 0, 5.4), arch(0, 4.4, 0, 5.4), -.2, -.34); q.slab('stucco_dark', arch(0, 4.4, 0, 5.4), -.2, -.26)
        q.frame('gold', arch(0, 3.1, 0, 3.3), arch(0, 2.8, 0, 3.3), -.24, -.32); q.slab('wood', arch(0, 2.8, 0, 3.3), -.24, -.29); q.slab('frame', [(-.03, 0), (.03, 0), (.03, 5.4), (-.03, 5.4)], -.28, -.31)
        for s in (-1, 1):
            for z in (.4, 1.7): q.slab('bark', [(s * .7 - .42, z), (s * .7 + .42, z), (s * .7 + .42, z + 1.05), (s * .7 - .42, z + 1.05)], -.28, -.31)
    save(name, q.build(name))
for a, b, c in sides: doc['placements'].setdefault('mosque_front' if c == main[2] else 'mosque_wall', []).append([round(c[0], 3), round(c[1], 3), 0, round(math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])), 3), round(math.dist(a, b) / L, 4), 1, 1])

# Decal masks: white is covered. Smooth noise from a few random grids.
N = 512; rng = np.random.default_rng(4); yy, xx = np.mgrid[0:N, 0:N] / (N - 1)
def noise(cells, seed):
    g = np.random.default_rng(seed).random((cells + 1, cells + 1)); u, v = xx * cells, yy * cells; i, j = np.minimum(u.astype(int), cells - 1), np.minimum(v.astype(int), cells - 1); f, h = u - i, v - j; f, h = f * f * (3 - 2 * f), h * h * (3 - 2 * h); return (g[j, i] * (1 - f) + g[j, i + 1] * f) * (1 - h) + (g[j + 1, i] * (1 - f) + g[j + 1, i + 1] * f) * h
cloud = lambda s: .5 * noise(4, s) + .27 * noise(9, s + 1) + .15 * noise(23, s + 2) + .08 * noise(61, s + 3); smooth = lambda a, b, x: np.clip((x - a) / (b - a), 0, 1) ** 2 * (3 - 2 * np.clip((x - a) / (b - a), 0, 1)); edge = lambda w: smooth(0, w, xx) * smooth(0, w, 1 - xx) * smooth(0, w, yy) * smooth(0, w, 1 - yy)
masks = dict(stain=smooth(.42, .62, cloud(10) + .35 * (1 - 2.2 * np.hypot(xx - .5, yy - .5))) * edge(.12), drift=smooth(.25, .75, 1.15 * (1 - yy) ** 1.4 + .75 * (cloud(20) - .5)) * smooth(0, .14, xx) * smooth(0, .14, 1 - xx) * smooth(0, .3, 1 - yy))
crack = np.zeros((N, N)); r = random.Random(8)
def walk(x, y, a, steps, w):
    for k in range(steps):
        a += r.gauss(0, .32); a *= .985; x += 2.2 * math.cos(a); y += 2.2 * math.sin(a)
        if not (6 < x < N - 6 and 6 < y < N - 6): return
        t = w * (1 - .6 * k / steps); j, i = int(y), int(x); crack[j - 3:j + 4, i - 3:i + 4] = np.maximum(crack[j - 3:j + 4, i - 3:i + 4], np.clip(t - np.hypot(np.mgrid[j - 3:j + 4, i - 3:i + 4][0] - y, np.mgrid[j - 3:j + 4, i - 3:i + 4][1] - x), 0, 1))
        if r.random() < .022 and w > 1: walk(x, y, a + r.choice((-1, 1)) * r.uniform(.6, 1.2), steps // 2, w * .7)
walk(20, 250, 0, 230, 2.0); walk(120, 210, .5, 120, 1.5); masks['crack'] = crack * edge(.08)
for k, v in masks.items(): i = bpy.data.images.new(k, N, N); i.colorspace_settings.name = 'Non-Color'; i.pixels.foreach_set(np.dstack([v, v, v, np.ones_like(v)]).astype(np.float32).ravel()); i.filepath_raw = str(OUT / f'decal_{k}.png'); i.file_format = 'PNG'; i.save()

# Where the decals lie: name, x, y, yaw, length, width, strength. Always on ground that is there, never on grass or water.
def on(p, o):
    hit = False
    for a, b in zip(o, o[1:] + o[:1]):
        if (a[1] > p[1]) != (b[1] > p[1]) and p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]: hit = not hit
    return hit
r = random.Random(12); G = CAMPUS['ground']; hard = [q['outline'] for q in G if q['kind'] in ('paving', 'asphalt')]; soft = [q['outline'] for q in G if q['kind'] in ('grass', 'water')]; solid = [b['outline'] for b in CAMPUS['buildings'] if b['base_m'] < 1]; WEST, SOUTH, EAST, NORTH = 195, 0, 480, 230; firm = lambda p: any(on(p, o) for o in hard) and not any(on(p, o) for o in soft + solid)
walls = [(n, w) for n, rows in LAYOUT['placements'].items() if n.startswith(('window', 'wall', 'ground_glazing')) for w in rows if w[2] == 0 and WEST <= w[0] <= EAST and SOUTH <= w[1] <= NORTH]; r.shuffle(walls); feet = []
for n, w in walls:                        # sand blown against the foot of the walls
    t = math.radians(w[3]); p = (w[0] + 1.0 * math.sin(t), w[1] - 1.0 * math.cos(t))
    if firm(p) and all(math.dist(p, q) > 5.5 for q in feet) and len(feet) < 34: feet.append(p); doc['decals'].append(['drift', round(w[0] + 1.1 * math.sin(t), 2), round(w[1] - 1.1 * math.cos(t), 2), round(w[3] + 180, 1), round(r.uniform(4.5, 8), 1), 2.2, round(r.uniform(.5, .85), 2)])
for w in LAYOUT['placements']['cafe_set']: doc['decals'].append(['stain', w[0], w[1], r.randrange(360), round(r.uniform(1.6, 2.8), 1), round(r.uniform(1.4, 2.4), 1), round(r.uniform(.25, .45), 2)])
count = dict(crack=0, stain=0)
for _ in range(6000):
    k = 'crack' if count['crack'] < 26 else 'stain'; p = (r.uniform(WEST, EAST), r.uniform(SOUTH, NORTH))
    if count[k] >= 26: break
    if firm(p) and all(firm((p[0] + a, p[1] + b)) for a in (-2, 2) for b in (-2, 2)): count[k] += 1; s = r.uniform(3, 6); doc['decals'].append([k, round(p[0], 2), round(p[1], 2), r.randrange(360), round(s, 1), round(s * r.uniform(.6, 1), 1), round(r.uniform(.5, .8) if k == 'crack' else r.uniform(.2, .4), 2)])
(OUT / 'details.json').write_text(json.dumps(doc, indent=0) + '\n', encoding='utf8'); print('DECALS', len(doc['decals']), 'SIGNS', sum(k.startswith('sign') for k in doc['meshes']))

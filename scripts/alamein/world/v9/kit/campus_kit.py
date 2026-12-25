"""The V9 campus built from the kit, with the traffic running through it.

blender -b --factory-startup --python-exit-code 1 -P campus_kit.py -- OUT_DIR [--stills SECONDS] [--film [EVERY_NTH_FRAME]] [--save] [--glb]
Front patterns, planting and parked vehicles are estimates; positions of buildings and roads come from campus_v9.json.
"""
import json, math, pathlib, random, sys
HERE = pathlib.Path(__file__).parent; sys.path.insert(0, str(HERE)); sys.dont_write_bytecode = True
import bpy, scene, kit as K
from mathutils import Vector
from mathutils.geometry import tessellate_polygon
OUT = pathlib.Path(sys.argv[sys.argv.index('--') + 1]); OUT.mkdir(parents=True, exist_ok=True); ROOT = HERE.parents[4]
D = json.loads((HERE.parent / 'campus_v9.json').read_text()); TRAFFIC = json.loads((ROOT / 'src/domain/campus-traffic.json').read_text()); MOVERS = TRAFFIC['levels']['busy']
scene.reset(); L = scene.Library(); rng = random.Random(9); sc = bpy.context.scene; B = {b['id']: b for b in D['buildings']}
K.MATERIALS.update(asphalt=('5b5a59', .95, 0), dirt=('a8906c', 1, 0), sand=('c9b592', 1, 0), grass=('76854f', 1, 0), sport=('5b7f4c', .95, 0), water=('2f6478', .05, 0), mark=('e8e6dc', .8, 0))


def inside(p, poly):
    hit = False
    for a, b in zip(poly, poly[1:] + poly[:1]):
        if (a[1] > p[1]) != (b[1] > p[1]) and p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]: hit = not hit
    return hit
def ccw(o): return o if sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(o, o[1:] + o[:1])) > 0 else o[::-1]
def centre(o): return sum(p[0] for p in o) / len(o), sum(p[1] for p in o) / len(o)
def add(name, mesh, label): ob = bpy.data.objects.new(name, scene.data(name, mesh)); sc.collection.objects.link(ob); ob['label'] = label; return ob
def flat(m, mat, outline, holes, z, down=False):
    loops = [outline, *holes]; pts = [p for l in loops for p in l]
    for t in tessellate_polygon([[Vector((*p, 0)) for p in l] for l in loops]):
        a, b, c = (pts[i] for i in t); up = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0; q = (a, b, c) if up != down else (c, b, a); m.add(mat, [(*p, z) for p in q], [(0, 1, 2)])
def skirt(m, mat, loops, z0, z1):
    for i, l in enumerate(loops):
        l = ccw(l) if i == 0 else ccw(l)[::-1]
        for a, b in zip(l, l[1:] + l[:1]): m.quad(mat, (*a, z0), (*b, z0), (*b, z1), (*a, z1))
ROADS = [g['outline'] for g in D['ground'] if g['kind'] == 'asphalt']; HARD = [g['outline'] for g in D['ground'] if g['kind'] in ('paving', 'water', 'sport')]; SOLID = [b['outline'] for b in D['buildings'] if b['base_m'] < 3]; LAWNS = [g for g in D['ground'] if g['kind'] == 'grass']
on = lambda p, polys: any(inside(p, q) for q in polys)

# ------------------------------------------------ ground
m = K.Mesh(); m.quad('sand', (-1500, -1500, 0), (1700, -1500, 0), (1700, 1500, 0), (-1500, 1500, 0)); add('sand', m, 'ground')
for i, g in enumerate(D['ground']): m = K.Mesh(); flat(m, g['kind'], g['outline'], g['holes'], (.115 if g['kind'] == 'asphalt' else min(g['z_m'], .08)) + i * .0008); add(g['id'], m, 'ground')

# ------------------------------------------------ building fronts
MAIN = ['window_strip', 'window_balcony', 'wall_blank', 'window_ribbon', 'window_pair', 'wall_dark', 'window_ribbon', 'window_pair']; SERVICE = ['wall_blank', 'louvre_pair', 'window_ribbon', 'window_pair', 'wall_dark', 'window_strip']; HOSPITAL = ['window_pair', 'window_ribbon', 'window_pair', 'window_strip']
ENTRANCE = {'A2': (258, 142), 'B1': (470, 100), 'AI': (288, 180), 'S2': (0, -190), 'LOG': (330, 110)}      # a point in front of each main door
def run(length, pattern, start=0):
    names, total, i = [], 0, start
    while total < length - .9: names.append(pattern[i % len(pattern)]); total += L.parts[names[-1]].width; i += 1
    if len(names) > 1 and total - length > length - (total - L.parts[names[-1]].width): total -= L.parts[names.pop()].width
    return names, length / total
def front(b, others, pattern):
    o = ccw(b['outline']); top = b['top_m'] - .9; n = max(1, round(top / K.STOREY)); h = top / n; zs = h / K.STOREY; door = ENTRANCE.get(b['id'])
    edges = list(zip(o, o[1:] + o[:1])); best = min(range(len(edges)), key=lambda i: math.dist(((edges[i][0][0] + edges[i][1][0]) / 2, (edges[i][0][1] + edges[i][1][1]) / 2), door)) if door else None
    for k, (a, c) in enumerate(edges):
        length = math.dist(a, c); yaw = math.atan2(c[1] - a[1], c[0] - a[0]); u = (math.cos(yaw), math.sin(yaw)); at = lambda s, out=0: (a[0] + u[0] * s + u[1] * out, a[1] + u[1] * s - u[0] * out)
        if length < 1.2: m = K.Mesh(); m.quad('stucco', (*a, 0), (*c, 0), (*c, top + .9), (*a, top + .9)); add(f"{b['id']}-corner", m, 'building'); continue
        for f in range(n):
            if k == best and length > 26:       # doors in the middle, glass above them, a round tower on each side
                mid = 10.8; wing = (length - mid) / 2; spans = [(0, *run(wing, MAIN)), (wing, ['entrance'] if f == 0 else ['curtain_wall'], 1 if f == 0 else 10.8 / 7.2), (wing + mid, *(lambda r: (r[0][::-1], r[1]))(run(wing, MAIN)))]
            else: spans = [(0, *run(length, pattern, k))]
            for s, names, xs in spans:
                for name in names:
                    w = L.parts[name].width * xs; p = at(s + w / 2)
                    if f == 0 and name == 'window_ribbon' and (int(s) % 3 == 0): name = 'ground_glazing'
                    if not on(at(s + w / 2, 1.0), others): L.place(name, (*p, f * h), yaw, (xs, 1, zs))
                    s += w
            if k == best and length > 26:
                for s in (length / 2 - 7.3, length / 2 + 7.3): L.place('round_tower', (*at(s, .4), f * h), 0, (1, 1, zs))
        if k == best and length > 26:
            for s in (length / 2 - 7.3, length / 2 + 7.3): L.place('round_tower_cap', (*at(s, .4), top))
            for j in (-2, -1, 1, 2): L.place('planter', (*at(length / 2 + j * 4.4 + (1.4 if j > 0 else -1.4), 2.6), 0), j)
        r = round(length / 3.6) or 1
        for j in range(r):
            q = at((j + .5) * length / r, 1)
            if not on(q, [x['outline'] for x in D['buildings'] if x['id'] != b['id'] and x['top_m'] > b['top_m'] + .5]): L.place('parapet', (*at((j + .5) * length / r), top), yaw, (length / r / 3.6, 1, 1))
    m = K.Mesh(); flat(m, 'concrete', b['outline'], b['holes'], top); [skirt(m, 'stucco', [ccw(q)[::-1]], 0, top) for q in b['holes']]; add(f"{b['id']}-roof", m, 'building')
    x0, x1, y0, y1 = min(p[0] for p in o), max(p[0] for p in o), min(p[1] for p in o), max(p[1] for p in o); e = max(edges, key=lambda q: math.dist(*q)); yaw = math.atan2(e[1][1] - e[0][1], e[1][0] - e[0][0])
    for _ in range(40):
        p = (rng.uniform(x0, x1), rng.uniform(y0, y1))
        if all(on((p[0] + i, p[1] + j), [o]) for i in (-3, 3) for j in (-3, 3)) and rng.random() < .3: L.place('roof_unit', (*p, top), yaw)
def drum(b, others):
    c = centre(b['outline']); R = sum(math.dist(c, p) for p in b['outline']) / len(b['outline']); top = b['top_m'] - .4; n = max(1, round(top / K.STOREY)); zs = top / n / K.STOREY; bare = b['state'] == 'unfinished'
    m = K.Mesh(); ring = [(c[0] + R * math.cos(math.tau * i / 48), c[1] + R * math.sin(math.tau * i / 48)) for i in range(48)]; flat(m, 'concrete', ring, [], top)
    if bare: [skirt(m, 'concrete', [ring], z, z + .35) or flat(m, 'concrete', ring, [], z, True) for z in [min(top - .35, i * top / n) for i in range(1, n + 1)]]
    else: skirt(m, 'stucco', [ring], top, b['top_m'] + .3); flat(m, 'stucco', ring, [[(c[0] + (R - .25) * math.cos(-math.tau * i / 48), c[1] + (R - .25) * math.sin(-math.tau * i / 48)) for i in range(48)]], b['top_m'] + .3)
    for i in range(24):
        t = math.tau * i / 24; p = (c[0] + (R + .5) * math.cos(t), c[1] + (R + .5) * math.sin(t))
        if on(p, others): continue
        if bare: i % 3 or m.tube('concrete', (c[0] + (R - .5) * math.cos(t), c[1] + (R - .5) * math.sin(t), 0), (c[0] + (R - .5) * math.cos(t), c[1] + (R - .5) * math.sin(t), top - .3), .25, n=8)
        else: [L.place('drum_sector', (*c, f * top / n), t, (R / 10, R / 10, zs)) for f in range(n)]
    add(f"{b['id']}-top", m, 'building')
def bare(b):
    """An unfinished block: columns and slabs with nothing between them."""
    o = ccw(b['outline']); n = max(1, round(b['top_m'] / K.STOREY)); h = b['top_m'] / n; m = K.Mesh()
    for f in range(1, n + 1): flat(m, 'concrete', o, b['holes'], f * h); flat(m, 'concrete', o, b['holes'], f * h - .25, True); skirt(m, 'concrete', [o, *b['holes']], f * h - .25, f * h)
    for l in [o, *(ccw(q)[::-1] for q in b['holes'])]:
        for a, c in zip(l, l[1:] + l[:1]):
            length = math.dist(a, c); r = max(1, round(length / 6)); yaw = math.atan2(c[1] - a[1], c[0] - a[0])
            for j in range(r):
                s = (j + .5) / r
                for f in range(n): L.place('frame_bay', (a[0] + (c[0] - a[0]) * s, a[1] + (c[1] - a[1]) * s, f * h), yaw, (length / r / 6, 1, h / K.STOREY))
    # A blockwork core, so the block does not look like a car park.
    c = centre(o); core = [[c[0] + (p[0] - c[0]) * .62, c[1] + (p[1] - c[1]) * .62] for p in o]
    if not b['holes'] and len(o) < 8 and all(on(p, [o]) for p in core): skirt(m, 'band', [core], 0, (n - 1) * h + 1 if n > 1 else h)
    add(b['id'], m, 'building')
def plain(b, mat, roof):
    m = K.Mesh(); flat(m, roof, b['outline'], b['holes'], b['top_m']); skirt(m, mat, [b['outline'], *b['holes']], b['base_m'], b['top_m']); b['base_m'] and flat(m, mat, b['outline'], b['holes'], b['base_m'], True); add(b['id'], m, 'building')
for k, b in B.items():
    kin = [x['outline'] for x in D['buildings'] if x['id'] != k and x['top_m'] > b['top_m'] - 4 and x['base_m'] < 3]
    if k.endswith('-drum'): drum(b, kin)
    elif k in ('A1', 'A2', 'A4', 'AI', 'LOG', 'B1'): front(b, kin, MAIN)
    elif k in ('S1', 'S2', 'S2-front'): front(b, kin, HOSPITAL)
    elif k in ('W1', 'W2', 'S3', 'S4', 'D1', 'D4'): bare(b)
    elif k == 'H': plain(b, 'concrete', 'sport')
    elif k == 'M':
        plain(b, 'stucco', 'stucco'); c = centre(b['outline']); m = K.Mesh(); m.tube('stucco', (*c, b['top_m']), (*c, b['top_m'] + 1.6), 4.2, n=24, caps=False); m.blob('white', (*c, b['top_m'] + 1.5), (4.1, 4.1, 4.4), 24, 8, 0); m.tube('gold', (*c, b['top_m'] + 5.8), (*c, b['top_m'] + 7.4), .09, .02); add('mosque-dome', m, 'building')
    elif k in ('Y1', 'O1'): plain(b, 'white', 'navy')
    else: plain(b, 'stucco' if b['state'] == 'built' else 'concrete', 'stucco' if b['state'] == 'built' else 'concrete')
for g in ('G', 'G2', 'GN'):                       # gate roofs stand on columns
    o = B[g]['outline']; m = K.Mesh(); c = centre(o)
    for a, b in zip(o, o[1:] + o[:1]):
        r = max(1, round(math.dist(a, b) / 9)); [m.tube('stucco', (*(q := [(a[i] + (b[i] - a[i]) * j / r) * .93 + c[i] * .07 for i in (0, 1)]), 0), (*q, B[g]['base_m']), .35, n=12) for j in range(r)]
    add(f'{g}-columns', m, 'building')

# ------------------------------------------------ kerbs, lights, planting, wall
PATHS = [[p['positionM'] for p in m['path']] for m in MOVERS if m['type'] == 'box']
def from_buses(p): return min(math.dist(p, q[:2]) for path in PATHS for q in path)
def free(p, r=1.2): return not any(on((p[0] + i, p[1] + j), [*ROADS, *HARD, *SOLID]) for i in (-r, 0, r) for j in (-r, 0, r)) and from_buses(p) > 3.4
for g in D['ground']:
    if g['kind'] != 'asphalt' or not g['id'].startswith(('inner', 'west-parking', 'entry')): continue
    o = ccw(g['outline'])
    for a, b in zip(o, o[1:] + o[:1]):
        length = math.dist(a, b); r = max(1, round(length / 3)); yaw = math.atan2(b[1] - a[1], b[0] - a[0]); out = (math.sin(yaw), -math.cos(yaw)); at = lambda s, d: (a[0] + (b[0] - a[0]) * s + out[0] * d, a[1] + (b[1] - a[1]) * s + out[1] * d)
        for j in range(r):
            s = (j + .5) / r
            if on(at(s, 1), [*ROADS, *SOLID]) or from_buses(at(s, 0)) < 2.2: continue
            L.place('kerb', (*at(s, .1), 0), yaw, (length / r / 3, 1, 1))
            if j % 3 == 1 and free(at(s, 1.8)): L.place('fan_palm_low', (*at(s, 1.8), 0), rng.uniform(0, 6), [rng.uniform(.8, 1.15)] * 3)
            if j % 10 == 6 and free(at(s, 1.2), .6): L.place('street_light', (*at(s, 1.2), 0), yaw + math.pi / 2)
for path in PATHS[:1]:                             # dashed centre line along the bus loop
    mid = K.Mesh(); d = 0
    for (x, y, _), (u, v, _) in zip(path, path[1:]):
        seg = math.dist((x, y), (u, v))
        if seg < .01: continue
        t = ((u - x) / seg, (v - y) / seg); n = (-t[1], t[0]); s = (-d) % 7
        while s < seg - 2.5:
            c = (x + t[0] * s + n[0] * 1.7, y + t[1] * s + n[1] * 1.7); s += 7
            if on(c, ROADS): mid.quad('mark', *[(c[0] + t[0] * i + n[0] * j, c[1] + t[1] * i + n[1] * j, .15) for i, j in ((0, -.07), (2.5, -.07), (2.5, .07), (0, .07))])
        d += seg
    add('lane-marks', mid, 'ground')
    # No paved road shows on the east side in V9, so the loop runs over a dirt track there.
    m = K.Mesh(); q = [p for i, p in enumerate(path) if i == 0 or math.dist(p, path[i - 1]) > .5]; edge = []
    for i, p in enumerate(q):
        a, b = q[i - 1] if i else q[-2], q[(i + 1) % len(q)]; w = math.dist(a, b) or 1; n = (-(b[1] - a[1]) / w, (b[0] - a[0]) / w); edge.append(((p[0] + n[0] * 5.4, p[1] + n[1] * 5.4, .02), (p[0] - n[0] * 2.4, p[1] - n[1] * 2.4, .02)))
    for (a, b), (c, d) in zip(edge, edge[1:]): m.quad('dirt', b, d, c, a)
    add('dirt-track', m, 'ground')
for g in LAWNS:
    o = g['outline']; x0, x1, y0, y1 = min(p[0] for p in o), max(p[0] for p in o), min(p[1] for p in o), max(p[1] for p in o); put = []
    for _ in range(900):
        p = (rng.uniform(x0, x1), rng.uniform(y0, y1))
        if len(put) > (x1 - x0) * (y1 - y0) / 130: break
        if inside(p, o) and free(p, 1.0) and all(math.dist(p, q) > 3.4 for q in put): put.append(p); L.place(rng.choice(['shrub', 'shrub', 'shrub', 'fan_palm_tall', 'fan_palm_low', 'casuarina']), (*p, g['z_m']), rng.uniform(0, 6), [rng.uniform(.8, 1.25)] * 3)
W = D['wall']['outline']; GATES = [centre(B[g]['outline']) for g in ('G', 'GN')]
for a, b in zip(W, W[1:] + W[:1]):
    length = math.dist(a, b); r = round(length / 4); yaw = math.atan2(b[1] - a[1], b[0] - a[0])
    for j in range(r):
        p = (a[0] + (b[0] - a[0]) * (j + .5) / r, a[1] + (b[1] - a[1]) * (j + .5) / r)
        if min(math.dist(p, q) for q in GATES) > 26: L.place('campus_wall', (*p, 0), yaw, (length / r / 4, 1, D['wall']['height_m'] / 2.3))
        q = [(p[i] * .985 + centre(W)[i] * .015) for i in (0, 1)]
        if j % 2 == 0 and free(q) and min(math.dist(p, g) for g in GATES) > 30: L.place('casuarina', (*q, 0), rng.uniform(0, 6), [rng.uniform(.8, 1.2)] * 3)
park = next(g['outline'] for g in D['ground'] if g['id'] == 'west-parking'); yaw = math.radians(59); u, v = (math.cos(yaw), math.sin(yaw)), (math.sin(yaw), -math.cos(yaw)); c = centre(park); i = 0
def bay(p, name, r, w, turn):                      # park only where the whole vehicle fits and the bus loop stays clear
    if all(inside((p[0] + v[0] * k + u[0] * e, p[1] + v[1] * k + u[1] * e), park) for k in (-r, 0, r) for e in (-w, w)) and from_buses(p) > r + 3 and rng.random() < .85: L.place(name, (*p, .12), yaw - math.pi / 2 + turn)
at = lambda a, d: (c[0] + u[0] * a + v[0] * d, c[1] + u[1] * a + v[1] * d)
west = min((d for d in range(-40, 41) if inside(at(0, d), park)), default=0)
for k in range(-30, 31): bay(at(k * 2.75, west + 3), 'car', 2.5, .9, math.pi * (k % 3 == 0))
for k in range(-22, 23): name = ('bus_white', 'minibus', 'bus_academy', 'minibus', 'bus_striped', 'bus_white')[k % 6]; bay(at(k * 3.7, west + 18), name, 4 if name == 'minibus' else 6.1, 1.3, 0)
plaza = next(g['outline'] for g in D['ground'] if g['id'] == 'medical-plaza'); walkers = [[p['positionM'][:2] for p in m['path']] for m in MOVERS if m['type'] == 'cylinder']; seats = []
def off_line(p, a, b):
    L2 = math.dist(a, b) ** 2; f = max(0, min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / L2)) if L2 else 0
    return math.dist(p, (a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])))
def off_paths(p): return min(off_line(p, a, b) for w in walkers for a, b in zip(w, w[1:]))
for _ in range(400):
    p = (rng.uniform(170, 280), rng.uniform(40, 190))
    if len(seats) < 16 and inside(p, plaza) and not on(p, SOLID + ROADS) and off_paths(p) > 1.6 and all(math.dist(p, q) > 3.4 for q in seats): seats.append(p); L.place('cafe_set', (*p, .12), rng.uniform(0, 6))

# ------------------------------------------------ traffic
LIVERY = ['bus_academy', 'bus_white', 'bus_academy', 'bus_striped']; ACTORS = []
for m in MOVERS:
    k = int(m['id'].split('-')[1]) - 1; name = LIVERY[k % 4] if m['type'] == 'box' else f'student_{k % 8 + 1}'; size = 1 if m['type'] == 'box' else m['height'] / 1.75
    ACTORS.append((m, L.parts[name], L.place(name, scale=[size] * 3, label=m['id'])))
def sample(m, t):
    """Position, heading, distance covered this cycle and whether it moves."""
    P = m['path']; ms = t * 1000 % P[-1]['timeMs']; run = 0
    for i, (a, b) in enumerate(zip(P, P[1:])):
        d = math.dist(a['positionM'], b['positionM'])
        if ms <= b['timeMs']: break
        run += d
    f = (ms - a['timeMs']) / (b['timeMs'] - a['timeMs']); p = [x + f * (y - x) for x, y in zip(a['positionM'], b['positionM'])]; yaw = a['yawRad'] + f * math.remainder(b['yawRad'] - a['yawRad'], math.tau)
    if m['type'] == 'cylinder':
        j = i
        while math.dist(P[j]['positionM'], P[j + 1]['positionM']) < .01: j = (j - 1) % (len(P) - 1)
        yaw = math.atan2(P[j + 1]['positionM'][1] - P[j]['positionM'][1], P[j + 1]['positionM'][0] - P[j]['positionM'][0])
    return p, yaw, run + f * d, d > .01
def traffic(t):
    for m, part, obs in ACTORS:
        p, yaw, run, moving = sample(m, t); obs['body'].location = (p[0], p[1], .13 if on(p, ROADS + HARD) else .02); obs['body'].rotation_euler = (0, 0, yaw)
        if m['type'] == 'box': [setattr(o, 'rotation_euler', (0, run / part.wheel_radius, 0)) for k, o in obs.items() if k != 'body']
        else: q = K.pose(run / (1.45 * part.stride ** .5), moving, part.stride); [setattr(o, 'rotation_euler', (0, q.get(k, 0), 0)) for k, o in obs.items() if k != 'body']
scene.daylight(4.0, .6, 46, 150)
tris = sum(len(p.vertices) - 2 for o in bpy.data.objects if o.type == 'MESH' for p in o.data.polygons); print('OBJECTS', len(bpy.data.objects), 'MESHES', len(bpy.data.meshes), 'TRIS SHOWN', tris, 'TRIS STORED', sum(len(p.vertices) - 2 for m in bpy.data.meshes for p in m.polygons))
C = lambda *a, **k: scene.camera(*a, **k)
if '--stills' in sys.argv:
    traffic(float(sys.argv[sys.argv.index('--stills') + 1]))
    for n, eye, at, lens in (('campus_air', (-60, -330, 210), (190, 60, 0), 34), ('campus_plaza', (300, 52, 9), (205, 125, 9), 24), ('campus_buses', (60, 70, 5), (150, 175, 8), 26), ('campus_launch', (478, 74, 4.5), (428, 118, 8), 24)): scene.render(C(n, eye, at, lens), OUT / f'{n}.jpg', (1500, 860), 32)
if '--film' in sys.argv:                          # two shots at 20 fps: the road crossing by the mosque, then a low pass at the Engineering doors
    FPS = 20; SHOTS = json.loads((HERE / 'film.json').read_text()); sc.render.use_persistent_data = True; only = sys.argv[sys.argv.index('--film') + 1:]; step = int(only[0]) if only and only[0].isdigit() else 1
    for shot in SHOTS:
        cam = C(shot['name'], shot['eye'][0], shot['at'][0], shot['lens']); (OUT / shot['name']).mkdir(exist_ok=True); n = round(shot['seconds'] * FPS)
        for i in range(0, n, step):
            if (OUT / shot['name'] / f'{i:04d}.jpg').exists(): continue      # carry on after a stopped render
            f = i / n; f = f * f * (3 - 2 * f); mix = lambda a: Vector(a[0]).lerp(Vector(a[1]), f); traffic(shot['start'] + i / FPS); eye, look = mix(shot['eye']), mix(shot['at']); cam.location = eye; cam.rotation_euler = (look - eye).to_track_quat('-Z', 'Y').to_euler()
            scene.render(cam, OUT / shot['name'] / f'{i:04d}.jpg', (960, 540), 12)
if '--save' in sys.argv: traffic(0); bpy.ops.wm.save_as_mainfile(filepath=str(OUT / 'campus_kit.blend'))
if '--glb' in sys.argv: traffic(0); bpy.ops.export_scene.gltf(filepath=str(OUT / 'campus_kit.glb'), export_extras=True, export_image_format='JPEG')

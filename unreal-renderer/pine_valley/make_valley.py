"""Pine Valley: the hills, the lake, and where everything stands. Writes what you see and what the drone can hit from the same numbers:

    python make_valley.py

valley.json and meshes/{ground,far_hills,lake,stream}.glb for Unreal, and ../../src/domain/pine-valley.json for the flight physics. Blaze metres: x east, y north, z up.
Run prepare.py first. Trunks, boulders, logs and stumps are solid. Twigs, ferns and grass are not. The water is solid: a drone lands on it instead of sinking.
"""
import json, math, struct, sys
from pathlib import Path
import numpy as np
HERE = Path(__file__).resolve().parent; ROOT = HERE.parents[1]; sys.path.insert(0, str(HERE.parent / 'campus_v9')); import gltf
N, CELL = 241, 2.0; AXIS = (np.arange(N) - N // 2) * CELL; WATER = -2.2; RNG = np.random.default_rng(20); TAU = math.tau; DOC = {}
for g in ('pine_tree_01', 'fir_tree_01', 'props'): DOC.update(json.loads((HERE / f'meshes/{g}.json').read_text(encoding='utf8')))
smooth = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((np.asarray(x, float) - a) / (b - a), 0, 1)); mix = lambda a, b, t: a + (b - a) * t


def noise(x, y, seed=0):
    x, y = np.asarray(x, float), np.asarray(y, float); i, j = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64); u, v = x - i, y - j; u, v = u * u * u * (u * (6 * u - 15) + 10), v * v * v * (v * (6 * v - 15) + 10)
    def h(a, b): n = (a * 374761393 + b * 668265263 + seed * 1442695041) & 0xffffffff; n = ((n ^ (n >> 13)) * 1274126177) & 0xffffffff; return ((n ^ (n >> 16)) & 0xffff) / 65535
    return mix(mix(h(i, j), h(i + 1, j), u), mix(h(i, j + 1), h(i + 1, j + 1), u), v)
def fbm(x, y, seed=0, octaves=5):
    s = t = 0
    for k in range(octaves): c, d = math.cos(k * 1.1), math.sin(k * 1.1); s = s + noise((c * x - d * y) * 2 ** k + 31.7 * k, (d * x + c * y) * 2 ** k + 17.3 * k, seed + k) * .5 ** k; t += .5 ** k
    return s / t


def path_near(x, y, line, values=None):
    """Distance to a line, and a value read along it."""
    line = np.asarray(line, float); best = np.full(np.shape(x), 1e9); at = np.zeros(np.shape(x))
    for k in range(len(line) - 1): a, b = line[k], line[k + 1]; d = b - a; t = np.clip(((x - a[0]) * d[0] + (y - a[1]) * d[1]) / (d @ d), 0, 1); q = np.hypot(x - a[0] - t * d[0], y - a[1] - t * d[1]); near = q < best; best = np.where(near, q, best); at = np.where(near, k + t, at)
    return best, (at if values is None else np.interp(at, np.arange(len(line)), values))
def curve(points, step=2.0):
    p = np.asarray(points, float); p = np.concatenate([[2 * p[0] - p[1]], p, [2 * p[-1] - p[-2]]]); out = []
    for a, b, c, d in zip(p, p[1:], p[2:], p[3:]):
        for t in np.linspace(0, 1, max(2, int(np.linalg.norm(c - b) / step)), endpoint=False): out.append(.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    return np.array([*out, p[-2]])


STREAM = curve([(58, 262), (52, 222), (74, 186), (60, 150), (84, 116), (78, 84), (101, 52), (104, 22), (110, -6)]); FALL = WATER + .02 + 13 * np.linspace(1, 0, len(STREAM)) ** 1.35; FALL[-14:] = WATER
TRAIL = curve([(-150, -120), (-104, -84), (-70, -36), (-30, -14), (4, -7), (40, 14), (66, 30), (76, 62), (52, 92), (20, 128), (-10, 176), (-34, 236)])
LAKE = (126, -34)
def lake(x, y): a = np.arctan2(y - LAKE[1], x - LAKE[0]); r = np.hypot((x - LAKE[0]) / 1.35, y - LAKE[1]); return r / (31 * (1 + .30 * (noise(np.cos(a) * 1.6 + 5, np.sin(a) * 1.6 + 5, 3) - .5) + .12 * (noise(np.cos(a) * 5 + 9, np.sin(a) * 5 + 9, 4) - .5)))
def meadow(x, y): return path_near(x, y, [(-14, 0), (34, 2), (84, -8)])[0]


def height(x, y, bed=False):
    """bed: with the lake bottom, as it is seen. The flight physics has the water surface there."""
    r = np.hypot(x, y); h = 30 * (fbm(x / 130 + 7, y / 130 + 3, 11) - .47) + 5.5 * (fbm(x / 34, y / 34, 23) - .5) + .9 * (fbm(x / 7, y / 7, 37, 3) - .5)
    h = h + 34 * smooth(120, 330, r) + 150 * smooth(260, 1300, r) * fbm(x / 420 + 2, y / 420 + 9, 51) ** 1.3
    d = meadow(x, y); h = h * smooth(9, 62, d) + .35 * (fbm(x / 9, y / 9, 5, 3) - .5) * smooth(3, 9, r) * (1 - smooth(9, 40, d))
    e = lake(x, y); beach = WATER + 5.5 * (e - 1) + .5 * (fbm(x / 6, y / 6, 61, 3) - .5) * smooth(1, 1.1, e); h = mix(beach, np.maximum(h, np.minimum(beach, WATER + .6)), smooth(1.03, 1.75, e)); h = np.maximum(h, WATER - 3) if bed else np.maximum(h, WATER)
    q, z = path_near(x, y, STREAM, FALL); wide = 2.4 + 9 * smooth(110, 250, y); h = np.where(e < 1, h, mix(z, np.maximum(h, z + .15), smooth(2.2, 9 + wide, q)))
    t = path_near(x, y, TRAIL)[0]; return h - .10 * (1 - smooth(.6, 1.7, t)) * smooth(4, 10, r) * (e > 1.1)


def cover(x, y, z, slope):
    """uv.x: below 0 meadow, above 0 trodden earth. uv.y: pebbles at the water."""
    e, (q, s) = lake(x, y), path_near(x, y, STREAM, FALL); t = path_near(x, y, TRAIL)[0]; trail = 1 - smooth(.8, 2.6, t); wet = np.maximum(1 - smooth(1.02, 1.20, e), 1 - smooth(2.6, 5.5, q)); green = (1 - smooth(16, 40, meadow(x, y))) * .9 + .55 * smooth(.56, .72, fbm(x / 26, y / 26, 71, 3)) * (1 - smooth(16, 40, meadow(x, y)) < .5)
    return np.stack([np.where(trail > .05, trail, -np.clip(green, 0, 1)), wet], -1)


def sheet(X, Y, Z, keep, material, down=0):
    R, C = Z.shape; i = (np.arange(R - 1)[:, None] * C + np.arange(C - 1)).ravel(); nw, ne, sw, se = i, i + 1, i + C, i + C + 1; f = np.concatenate([np.c_[nw, sw, ne], np.c_[sw, se, ne]])          # the physics' own diagonal, south-west to north-east
    v = np.c_[X.ravel(), Y.ravel(), Z.ravel()]; c = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]]); n = np.zeros_like(v); [np.add.at(n, f[:, k], c) for k in range(3)]; n /= np.linalg.norm(n, axis=1, keepdims=True); assert c[:, 2].min() > 0
    uv = cover(v[:, 0], v[:, 1], v[:, 2], n[:, 2]); f = f[keep(v[f])]; used, f = np.unique(f, return_inverse=True); v = v[used]; v[:, 2] -= down; return {material: (v, f.reshape(-1, 3), n[used], uv[used])}


def corners(name):
    b = (HERE / f'meshes/{name}.glb').read_bytes(); n = struct.unpack('<I', b[12:16])[0]; d = json.loads(b[20:20 + n]); data = b[28 + n:]; out = []
    for p in d['meshes'][0]['primitives']: a = d['accessors'][p['attributes']['POSITION']]; o = d['bufferViews'][a['bufferView']]['byteOffset']; q = np.frombuffer(data, '<f4', a['count'] * 3, o).reshape(-1, 3); out.append(np.stack([q[:, 0], -q[:, 2], q[:, 1]], 1))
    return np.concatenate(out).astype(float)
def boxes(name, axis, cuts):
    """A rock or a log as a few boxes inside its skin, measured slice by slice."""
    v = corners(name); lo, hi = v[:, axis].min(), v[:, axis].max(); edge = np.linspace(lo, hi, cuts + 1); out = []
    for a, b in zip(edge, edge[1:]):
        s = v[(v[:, axis] >= a - .02) & (v[:, axis] <= b + .02)]
        if len(s) < 6: continue
        p, q = np.quantile(s, .05, axis=0), np.quantile(s, .95, axis=0); p[axis], q[axis] = a, b; q = np.maximum(q, p + .04); out.append(((p + q) / 2, q - p))
    return out


print('hills', flush=True); X, Y = np.meshgrid(AXIS, AXIS[::-1]); H = np.round(height(X, Y), 2); H[N // 2 - 1:N // 2 + 2, N // 2 - 1:N // 2 + 2] = 0; SEEN = np.where(H <= WATER, np.minimum(H, height(X, Y, True)), H); ROWS = H.tolist()
def ground(x, y):
    """The physics' own height between the samples."""
    c = np.clip((np.asarray(x) - AXIS[0]) / CELL, 0, N - 1.001); r = np.clip((AXIS[-1] - np.asarray(y)) / CELL, 0, N - 1.001); j, i = c.astype(int), r.astype(int); u, w = c - j, 1 - (r - i); sw, se, nw, ne = H[i + 1, j], H[i + 1, j + 1], H[i, j], H[i, j + 1]; return np.where(u >= w, sw + u * (se - sw) + w * (ne - se), sw + w * (nw - sw) + u * (ne - nw))
def steep(x, y): return np.hypot(ground(x + 1, y) - ground(x - 1, y), ground(x, y + 1) - ground(x, y - 1)) / 2


place, solid = {}, []; put = lambda name, x, y, z, yaw=0, s=1, h=None: place.setdefault(name, []).append([round(float(x), 2), round(float(y), 2), round(float(z), 3), round(float(yaw) % 360, 1), round(float(s), 3), round(float(s), 3), round(float(h or s), 3)])
def cylinder(id, kind, x, y, base, r, h): solid.append([id, kind, 'c', *(round(float(v), 3) for v in (x, y, base + h / 2, r, h))])
def block(name, id, kind, x, y, z, yaw, s, parts):
    c, d = math.cos(math.radians(yaw)), math.sin(math.radians(yaw))
    for k, (m, size) in enumerate(parts):
        if z + (m[2] + size[2] / 2) * s < ground(x, y) + .12: continue          # buried
        solid.append([f'{id}-{k}', kind, 'b', *(round(float(v), 3) for v in (x + s * (c * m[0] - d * m[1]), y + s * (d * m[0] + c * m[1]), z + s * m[2], *(size * s), math.radians(yaw)))])


def free(x, y, trail=2.6): return lake(x, y) > 1.12 and path_near(x, y, STREAM)[0] > 5 and path_near(x, y, TRAIL)[0] > trail
print('trees', flush=True); taken = []
grid = [(a, b) for a in np.arange(-236, 237, 5.6) for b in np.arange(-236, 237, 5.6)]; RNG.shuffle(grid)
for a, b in grid:
    x, y = a + RNG.uniform(-2.6, 2.6), b + RNG.uniform(-2.6, 2.6); r = math.hypot(x, y); m = float(meadow(x, y)); wood = float(noise(x / 28, y / 28, 81))
    if m < 15 + 9 * float(noise(x / 11, y / 11, 83)) or not free(x, y) or steep(x, y) > 1.05 or max(abs(x), abs(y)) > 236 or RNG.random() > (.95 if r < 135 else .62) * (.55 + wood * .9): continue
    if any((x - p) ** 2 + (y - q) ** 2 < 10 for p, q in taken[-400:]): continue
    taken.append((x, y)); fir = noise(x / 40, y / 40, 85) > .52 + RNG.uniform(-.16, .16); name = f"{'fir' if fir else 'pine'}_tree_01_{'abc'[int(RNG.random() * 3)]}"; young = RNG.random() < (.30 if m < 34 else .13); name = f"fir_tree_01_{'bc'[int(RNG.random() * 2)]}" if young else name
    s = RNG.uniform(.22, .55) if young else RNG.uniform(.78, 1.28); tall = s * RNG.uniform(.94, 1.1); yaw = RNG.uniform(0, 360); d = DOC[name]; z = float(ground(x, y)) - .04 - .25 * float(steep(x, y)) * s; put(name, x, y, z, yaw, s, tall)
    c, q = math.cos(math.radians(yaw)), math.sin(math.radians(yaw)); ax, ay = d['axis']; cylinder(f'tree-{len(taken)}', 'trunk', x + s * (c * ax - q * ay), y + s * (q * ax + c * ay), z, d['radius'] * s, d['height'] * tall * .9)
print('stones and logs', flush=True); ROCKS = [k for k in DOC if k.startswith('rock_moss')]; parts = {k: boxes(k, 2, 4) for k in [*ROCKS, 'boulder_01', 'tree_stump_01', 'tree_stump_02', 'root_cluster_01']}; parts.update({k: boxes(k, 0, 6) for k in ('dead_tree_trunk', 'dead_tree_trunk_02')}); low = {k: corners(k)[:, 2].min() for k in parts}; count = 0
def stone(name, x, y, s, sink):
    global count; count += 1; yaw = RNG.uniform(0, 360); base = float(ground(x, y))
    if 'trunk' in name:          # logs lie along the slope, down on the lowest ground under them
        yaw = math.degrees(math.atan2(ground(x + 1, y) - ground(x - 1, y), ground(x, y - 1) - ground(x, y + 1))) + RNG.uniform(-6, 6) + 180 * (RNG.random() < .5); t = np.linspace(-1.8, 1.8, 9) * s; base = float(np.min(ground(x + t * math.cos(math.radians(yaw)), y + t * math.sin(math.radians(yaw)))))
    z = base - low[name] * s - sink * s; put(name, x, y, z, yaw, s)
    if s * (corners(name)[:, 2].max() - low[name] - sink) > .3: block(name, f"{'log' if 'trunk' in name else 'stump' if 'stump' in name or 'root' in name else 'rock'}-{count}", 'rock' if 'rock' in name or 'boulder' in name else 'log', x, y, z, yaw, s, parts[name])
def scatter(n, test, make):
    k = tries = 0
    while k < n and tries < n * 400:
        tries += 1; x, y = RNG.uniform(-232, 232, 2)
        if tries % 2: x, y = x * .5 + 45, y * .5
        if math.hypot(x, y) > 7 and test(x, y): make(x, y); k += 1
    if k < n: raise RuntimeError(f'only {k} of {n} placed')
near_water = lambda x, y: 1.0 < lake(x, y) < 1.35 or 2.4 < path_near(x, y, STREAM)[0] < 7; corridor = lambda x, y: not (-20 < x < 95 and abs(y) < 9); pick = lambda a: a[int(RNG.random() * len(a))]
scatter(150, lambda x, y: near_water(x, y), lambda x, y: stone(pick(ROCKS), x, y, RNG.uniform(.25, .95), .22))
scatter(150, lambda x, y: free(x, y, 3) and corridor(x, y) and (steep(x, y) > .25 or RNG.random() < .3), lambda x, y: stone(pick([*ROCKS, 'boulder_01']), x, y, RNG.uniform(.4, 1.7), .25))
scatter(75, lambda x, y: free(x, y, 3) and corridor(x, y) and meadow(x, y) > 14 and steep(x, y) < .3, lambda x, y: stone(pick(['dead_tree_trunk', 'dead_tree_trunk_02', 'dead_tree_trunk_02']), x, y, RNG.uniform(.9, 1.7), .05))
scatter(80, lambda x, y: free(x, y, 2.4) and corridor(x, y) and meadow(x, y) > 14 and steep(x, y) < .4, lambda x, y: stone(pick(['tree_stump_01', 'tree_stump_02', 'root_cluster_01']), x, y, RNG.uniform(.6, 1.05), .06))
print('plants', flush=True); T = np.array(taken)
def plants(names, n, spread, chance, size):
    x, y = np.concatenate([RNG.normal(size=(n * 8, 2)) * spread + (32, 0), RNG.uniform(-236, 236, (n * 4, 2))]).T; ok = (np.maximum(abs(x), abs(y)) < 236) & (np.hypot(x, y) > .9) & (lake(x, y) > 1.10) & (path_near(x, y, STREAM)[0] > 3.6) & (RNG.random(len(x)) < chance(x, y)); x, y = x[ok], y[ok]; o = RNG.permutation(len(x))[:n]; x, y = x[o], y[o]; z = ground(x, y)
    for a, b, c in zip(x, y, z): put(pick(names), a, b, c - .015, RNG.uniform(0, 360), RNG.uniform(*size))
trail = lambda x, y: smooth(.9, 2.4, path_near(x, y, TRAIL)[0]); open_ = lambda x, y: 1 - smooth(14, 40, meadow(x, y))
plants(['grass_medium_01_large_b', 'grass_medium_01_mid_a', 'grass_medium_01_mid_c', 'grass_medium_01_tall_a', 'grass_medium_01_tall_b', 'grass_medium_01_tall_c', 'grass_medium_02_c', 'grass_medium_02_d', 'grass_medium_02_e'], 52000, (36, 17), lambda x, y: trail(x, y) * open_(x, y) * (.25 + .75 * smooth(.25, .6, noise(x / 3.1, y / 3.1, 91))), (.7, 1.9))
plants(['grass_medium_01_mid_a', 'grass_medium_01_mid_c', 'grass_medium_02_c', 'grass_medium_02_d', 'grass_medium_02_e'], 30000, (95, 80), lambda x, y: trail(x, y) * (1 - open_(x, y)) * smooth(.42, .7, noise(x / 7, y / 7, 97)), (.8, 1.8))
plants(['fern_02_a', 'fern_02_b', 'fern_02_c', 'fern_02_d'], 22000, (100, 85), lambda x, y: trail(x, y) * (1 - open_(x, y)) * smooth(.4, .66, noise(x / 9, y / 9, 93)), (.8, 1.7))
plants(['celandine_01_a', 'celandine_01_b', 'dandelion_01_c', 'dandelion_01_d'], 1500, (26, 14), lambda x, y: trail(x, y) * open_(x, y) * smooth(.55, .75, noise(x / 5, y / 5, 95)), (.9, 1.5))
plants(['dry_branches_medium_01_a', 'dry_branches_medium_01_b', 'dry_branches_medium_01_c', 'bark_debris_01_a', 'bark_debris_01_c'], 3200, (70, 60), lambda x, y: (1 - open_(x, y)) * .8, (.7, 1.6))
print('far hills', flush=True); W = 1500; F = np.arange(-W, W + 1, 20.); FX, FY = np.meshgrid(F, F[::-1]); FZ = height(FX, FY); FZ += RNG.uniform(0, 1, FZ.shape) * 15 * smooth(520, 640, np.hypot(FX, FY));          # treetops, too far to see one by one
x, y = RNG.uniform(-620, 620, (2, 9000)); ok = (np.maximum(abs(x), abs(y)) > 242) & (path_near(x, y, STREAM)[0] > 22); x, y = x[ok][:5200], y[ok][:5200]
# Trees beyond the flight area stand on the coarse hills. They are only seen, there is no ground to fly over.
c, r = (x + W) / 20, (W - y) / 20; j, i = c.astype(int), r.astype(int); u, w = c - j, 1 - (r - i); sw, se, nw, ne = FZ[i + 1, j], FZ[i + 1, j + 1], FZ[i, j], FZ[i, j + 1]; z = np.where(u >= w, sw + u * (se - sw) + w * (ne - se), sw + w * (nw - sw) + u * (ne - nw))
for a, b, h in zip(x, y, z): put('far_' + pick(['pine_tree_01_a', 'pine_tree_01_c', 'fir_tree_01_a', 'fir_tree_01_b']), a, b, h - .6, RNG.uniform(0, 360), RNG.uniform(.95, 1.5))
unique = {}; add = lambda name, m: unique.update({name: gltf.write(HERE / 'meshes', name, m, 'ground')}); add('ground', sheet(X, Y, SEEN, lambda t: np.ones(len(t), bool), 'ground')); add('far_hills', sheet(FX, FY, FZ, lambda t: (abs(t[:, :, :2]).max(2) > 238).any(1), 'ground', .5))
a = np.linspace(0, TAU, 160, endpoint=False); ring = []
for q in a:              # the shore, a little beyond where the ground comes up through the water
    t = np.linspace(5, 90, 1200); e = lake(LAKE[0] + np.cos(q) * t, LAKE[1] + np.sin(q) * t); k = t[np.argmax(e > 1.14)]; ring.append((LAKE[0] + k * math.cos(q), LAKE[1] + k * math.sin(q), WATER + .04))
flat = lambda v: np.c_[np.zeros((len(v), 2)), np.ones(len(v))]; v = np.array([(*LAKE, WATER + .04), *ring]); add('lake', dict(water=(v, np.array([(0, 1 + i, 1 + (i + 1) % 160) for i in range(160)]), flat(v), v[:, :2])))
d = np.gradient(STREAM, axis=0); d /= np.linalg.norm(d, axis=1, keepdims=True); side = np.c_[-d[:, 1], d[:, 0]]; K = np.linspace(-1, 1, 5); v = np.array([(*(p + s * k * 3.1), z + .07 - .4 * float(smooth(1.16, 1.02, lake(*p)))) for p, s, z in zip(STREAM, side, FALL) for k in K])          # dips under the lake
uv = np.array([(k, i * 2.0) for i in range(len(STREAM)) for k in K]); f = [t for i in range(len(STREAM) - 1) for k in range(4) for q in [i * 5 + k] for t in ((q, q + 5, q + 1), (q + 1, q + 5, q + 6))]; f = np.array(f); f = f[:, ::-1] if np.cross(v[f[0, 1]] - v[f[0, 0]], v[f[0, 2]] - v[f[0, 0]])[2] < 0 else f; add('stream', dict(stream=(v, f, flat(v), uv)))
write = lambda p, d: p.write_text(json.dumps(d, separators=(',', ':')).replace('],[', '],\n[') + '\n', encoding='utf8', newline='\n'); write(HERE / 'valley.json', dict(unique=unique, lods={k: q['lods'] for k, q in DOC.items()}, placements=place, water=WATER))
write(ROOT / 'src/domain/pine-valley.json', dict(terrain=dict(rows=N, columns=N, cellSizeM=CELL, cornerM=[float(AXIS[0] - CELL / 2)] * 2, heightsM=[round(v, 2) for r in ROWS for v in r]), solids=solid))
print('TREES', len(taken), 'SOLIDS', len(solid), 'heights', H.min(), H.max(), {k: len(v) for k, v in place.items() if len(v) > 300})

"""Make the ground of step 12 from code only: dunes, roads on to the horizon, scrub, stones, ground maps, asphalt patches and clouds.

    python unreal-renderer/campus_v9/make_ground.py            (numpy and Pillow, about 75 s)

Writes ground/ for build_ground.py. Nothing of V9 is moved: dunes start outside the campus wall and stay clear of every V9 road and building, and all of
this is only for the eye, without collision.

ground_map.png  1,640 m square, west edge -640, north edge 790.   red: sand creeping in from the edge of the asphalt   green: tyre tracks   blue: bare gravel
noise.png       tiling noise in three grains      clouds.png  tiling clouds, thin veils in red and small heaps in green      decal_patch.png  a mended place in asphalt
"""
import json, math, struct
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
HERE = Path(__file__).resolve().parent; ROOT = HERE.parents[1]; OUT = HERE / 'ground'; OUT.mkdir(exist_ok=True)
V9 = json.loads((ROOT / 'scripts/alamein/world/v9/campus_v9.json').read_text(encoding='utf8')); LAYOUT = json.loads((HERE / 'layout.json').read_text(encoding='utf8')); MOVERS = json.loads((ROOT / 'src/domain/campus-traffic.json').read_text(encoding='utf8'))['levels']['busy']
RNG = np.random.default_rng(12); GROUND = V9['ground']; WALL = V9['wall']['outline']; ROADS = [g for g in GROUND if g['kind'] == 'asphalt']; WEST, NORTH, SPAN, N = -640, 790, 1640, 4096; doc = dict(meshes={}, placements={}, decals=[])
smooth = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))


def noise(n, cells, seed, octaves=5, stretch=1):
    """Tiling fractal noise, 0 to 1, n pixels square."""
    r = np.random.default_rng(seed); total = np.zeros((n, n)); weight = 0
    for o in range(octaves):
        cy, cx = cells * 2 ** o * stretch, cells * 2 ** o; g = r.random((cy, cx)); y, x = np.arange(n) * cy / n, np.arange(n) * cx / n; i, j = y.astype(int), x.astype(int); f, e = y - i, x - j; f, e = (f * f * (3 - 2 * f))[:, None], (e * e * (3 - 2 * e))[None]
        a = lambda p, q: g[(i + p) % cy][:, (j + q) % cx]; total += ((a(0, 0) * (1 - e) + a(0, 1) * e) * (1 - f) + (a(1, 0) * (1 - e) + a(1, 1) * e) * f) / 2 ** o; weight += 1 / 2 ** o
    total /= weight; return (total - total.min()) / (total.max() - total.min())


def at(field, x, y, size):
    """Read a tiling field at places in metres; one tile is size metres."""
    n = len(field); u, v = np.asarray(x) / size * n % n, np.asarray(y) / size * n % n; i, j = v.astype(int) % n, u.astype(int) % n; f, e = v % 1, u % 1
    return (field[i, j] * (1 - e) + field[i, (j + 1) % n] * e) * (1 - f) + (field[(i + 1) % n, j] * (1 - e) + field[(i + 1) % n, (j + 1) % n] * e) * f


def distance(x, y, outline):
    """Metres from places to an outline, 0 inside."""
    d = np.full(np.shape(x), 1e9); hit = np.zeros(np.shape(x), bool)
    for (ax, ay), (bx, by) in zip(outline, outline[1:] + outline[:1]):
        dx, dy = bx - ax, by - ay; t = np.clip(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy or 1), 0, 1); d = np.minimum(d, np.hypot(x - ax - t * dx, y - ay - t * dy))
        if ay != by: hit ^= ((ay > y) != (by > y)) & (x < (bx - ax) * (y - ay) / (by - ay) + ax)
    return np.where(hit, 0, d)


def glb(name, parts, label='desert'):
    """One mesh with one or more materials. parts: material -> (places, faces, normals, uv). Blaze metres in, glTF axes out."""
    blob = b''; views, access, prims = [], [], []
    def put(a, kind, target, **more):
        nonlocal blob; views.append(dict(buffer=0, byteOffset=len(blob), byteLength=a.nbytes, target=target)); access.append(dict(bufferView=len(views) - 1, componentType={'f': 5126, 'u': 5125}[a.dtype.kind], count=len(a) if kind != 'SCALAR' else a.size, type=kind, **more)); blob += a.tobytes(); blob += b'\0' * (-len(blob) % 4); return len(access) - 1
    turn = lambda v: np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1).astype('<f4'); every = np.concatenate([p[0] for p in parts.values()])
    for i, (v, f, n, uv) in enumerate(parts.values()): g = turn(v); prims.append(dict(attributes=dict(POSITION=put(g, 'VEC3', 34962, min=g.min(0).tolist(), max=g.max(0).tolist()), NORMAL=put(turn(n), 'VEC3', 34962), TEXCOORD_0=put(uv.astype('<f4'), 'VEC2', 34962)), indices=put(np.asarray(f, '<u4').ravel(), 'SCALAR', 34963), material=i))
    head = json.dumps(dict(asset=dict(version='2.0'), scene=0, scenes=[dict(nodes=[0])], nodes=[dict(mesh=0, name=name)], meshes=[dict(name=name, primitives=prims)], materials=[dict(name=k) for k in parts], buffers=[dict(byteLength=len(blob))], bufferViews=views, accessors=access)).encode(); head += b' ' * (-len(head) % 4)
    (OUT / f'{name}.glb').write_bytes(struct.pack('<4sII', b'glTF', 2, 28 + len(head) + len(blob)) + struct.pack('<I4s', len(head), b'JSON') + head + struct.pack('<I4s', len(blob), b'BIN\0') + blob)
    doc['meshes'][name] = dict(label=label, triangles=int(sum(len(p[1]) for p in parts.values())), min=[round(float(q), 4) for q in every.min(0)], max=[round(float(q), 4) for q in every.max(0)]); print(name, doc['meshes'][name])


# ---- roads on to the horizon --------------------------------------------------------------------------------------------------------------------------
def far_ends():
    """The two short sides of each of the four outer roads, with the direction the road leaves the map."""
    ends = []
    for g in (g for g in ROADS if g['id'] in ('west-road', 'north-road', 'east-road', 'south-road')):
        o = g['outline']; n = len(o) // 2; mid = [((o[i][0] + o[-1 - i][0]) / 2, (o[i][1] + o[-1 - i][1]) / 2) for i in range(n)]
        for a, b, p, q in ((mid[1], mid[0], o[0], o[-1]), (mid[-2], mid[-1], o[n], o[n - 1])): L = math.dist(a, b); ends.append((g['id'], p, q, ((b[0] - a[0]) / L, (b[1] - a[1]) / L)))
    return ends


FAR = 9000; strips = []; v, f = [], []
for name, p, q, d in far_ends():
    z = LAYOUT['meshes'][name]['max'][2]; steps = [0, 40, 120, 300, 700, 1500, 3500, FAR]; i = len(v); strips.append([list(p), [p[0] + d[0] * FAR, p[1] + d[1] * FAR], [q[0] + d[0] * FAR, q[1] + d[1] * FAR], list(q)])
    for s in steps: v += [(p[0] + d[0] * (s - .3), p[1] + d[1] * (s - .3), z), (q[0] + d[0] * (s - .3), q[1] + d[1] * (s - .3), z)]
    for k in range(len(steps) - 1): a = i + 2 * k; f += [(a, a + 1, a + 3), (a, a + 3, a + 2)]
v = np.array(v, float); f = np.array(f); up = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])[:, 2] < 0; f[up] = f[up][:, ::-1]; glb('roads_far', dict(asphalt=(v, f, np.tile([0, 0, 1.0], (len(v), 1)), v[:, :2] / 10)))


# ---- dunes --------------------------------------------------------------------------------------------------------------------------------------------
A, B = noise(512, 4, 1, 4), noise(512, 5, 2, 3); FLAT = [WALL, *[g['outline'] for g in GROUND if g['kind'] != 'water'], *strips, *[b['outline'] for b in V9['buildings']]]


def clear(x, y): d = np.full(np.shape(x), 1e9); [np.minimum(d, distance(x, y, o), out=d) for o in FLAT]; return d


def height(x, y, d):
    """Low sand ridges across the wind, higher the further out. 6 cm under the flat sand sheet where the ground has to stay flat."""
    along, side = (x - y) * .7071, (x + y) * .7071; bend = 60 * at(B, x, y, 1300); ridge = 1 - np.abs(2 * at(A, along + bend, side * .45, 420) - 1); small = 1 - np.abs(2 * at(B, along * 1.1 + bend * .5, side * .5, 130) - 1); rise = smooth(6, 70, d)
    return rise * ((.9 + 2.3 * smooth(40, 300, d)) * small ** 2.6 * (.35 + .65 * at(A, x, y, 1700)) + (1.5 + 7 * smooth(60, 700, d) + 26 * smooth(1000, 6000, d)) * ridge ** 2.6) - .06


n = 380; t = np.linspace(-1, 1, n + 1); line = 200 * np.sinh(4.5 * t); X, Y = np.meshgrid(190 + line, 30 + line); D = clear(X, Y); Z = height(X, Y, D); gy, gx = np.gradient(Z); gx, gy = gx / np.gradient(X, axis=1), gy / np.gradient(Y, axis=0); normal = np.stack([-gx, -gy, np.ones_like(Z)], -1); normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
i = np.arange((n + 1) ** 2).reshape(n + 1, n + 1); a, b, c, e = i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]; f = np.concatenate([np.stack([a, b, c], -1).reshape(-1, 3), np.stack([a, c, e], -1).reshape(-1, 3)]); used = (Z.ravel()[f] > -.0599).any(1); f = f[used]; keep = np.unique(f); new = np.zeros(i.size, int); new[keep] = np.arange(len(keep))
glb('dunes', dict(sand=(np.stack([X, Y, Z], -1).reshape(-1, 3)[keep], new[f], normal.reshape(-1, 3)[keep], np.stack([X, Y], -1).reshape(-1, 2)[keep] / 100)))


# ---- scrub and stones ---------------------------------------------------------------------------------------------------------------------------------
def tuft(blades, reach, tall, wide, seed):
    r = np.random.default_rng(seed); v, f, nn, uv = [], [], [], []
    for _ in range(blades):
        t = r.uniform(0, 6.283); lean = r.uniform(.25, 1); h = tall * r.uniform(.6, 1) * (1.15 - .5 * lean); d = np.array([math.cos(t), math.sin(t)]); s = np.array([-d[1], d[0]]) * wide * r.uniform(.6, 1.2); root = d * r.uniform(0, .25) * reach; i = len(v)
        for k, w in ((0, .5), (.55, 1), (1, .12)): p = root + d * reach * lean * k ** 1.5; [v.append((*(p + s * w * q), h * k - .03)) or uv.append((q * .5 + .5, k)) or nn.append((d[0] * .5, d[1] * .5, .8)) for q in (-.5, .5)]
        f += [(i, i + 1, i + 3), (i, i + 3, i + 2), (i + 2, i + 3, i + 5), (i + 2, i + 5, i + 4)]
    return np.array(v), np.array(f), np.array(nn) / np.linalg.norm(nn, axis=1)[:, None], np.array(uv)


glb('scrub', dict(blade_dry=tuft(38, .46, .46, .02, 1), leaf_dry=tuft(26, .5, .34, .028, 2))); glb('scrub_low', dict(blade_dry=tuft(30, .32, .2, .018, 3)))
g = (1 + 5 ** .5) / 2; v = np.array([(-1, g, 0), (1, g, 0), (-1, -g, 0), (1, -g, 0), (0, -1, g), (0, 1, g), (0, -1, -g), (0, 1, -g), (g, 0, -1), (g, 0, 1), (-g, 0, -1), (-g, 0, 1)], float); v /= np.linalg.norm(v[0]); f = np.array([(0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11), (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8), (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9), (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)])
v = v * RNG.uniform(.75, 1.1, (12, 1)) * (1, .75, .55); w = v[f].reshape(-1, 3); nn = np.repeat(np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]]), 3, 0); nn /= np.linalg.norm(nn, axis=1)[:, None]; glb('stone', dict(rock=(w * .2, np.arange(60).reshape(-1, 3), nn, w[:, :2])))
paths = [[(p['positionM'][0], p['positionM'][1]) for p in m['path']] for m in MOVERS]; ways = np.array([(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) for q in paths for a, b in zip(q, q[1:]) for t in np.linspace(0, 1, max(2, int(math.dist(a, b) / 2)))])
hard = [g['outline'] for g in GROUND] + [b['outline'] for b in V9['buildings']] + strips


def scatter(name, count, near, inside, sizes, thick):
    """Clumps: more where the noise is high and near the campus. Never on a road, lawn, building or anybody's path."""
    rows = []; tries = 0
    while len(rows) < count and tries < 60:
        tries += 1; r = np.abs(RNG.normal(0, near, 4000)) + 5; t = RNG.uniform(0, 6.283, 4000); x, y = 190 + (330 + r) * np.cos(t), 30 + (330 + r) * np.sin(t)
        if inside: x, y = RNG.uniform(-130, 520, 4000), RNG.uniform(-400, 320, 4000)
        ok = at(B, x, y, 170) > thick; x, y = x[ok], y[ok]; out = distance(x, y, WALL); ok = (out == 0) if inside else (out > 3); x, y = x[ok], y[ok]; d = np.full(len(x), 1e9); [np.minimum(d, distance(x, y, o), out=d) for o in hard]; ok = d > 2.5; x, y = x[ok], y[ok]
        if inside and len(x): ok = np.array([np.hypot(ways[:, 0] - p, ways[:, 1] - q).min() > 4 for p, q in zip(x, y)]); x, y = x[ok], y[ok]
        z = np.maximum(height(x, y, clear(x, y)), 0) if len(x) else x; s = RNG.uniform(*sizes, len(x)); w = RNG.uniform(0, 360, len(x)); rows += [[round(float(q), 3) for q in (a, b, c, e, k, k, k * RNG.uniform(.8, 1.2))] for a, b, c, e, k in zip(x, y, z, w, s)]
    doc['placements'].setdefault(name, []).extend(rows[:count]); print(name, len(rows[:count]), 'inside' if inside else 'outside')


scatter('scrub', 3600, 330, False, (.8, 2.4), .5); scatter('scrub_low', 2600, 260, False, (.8, 2.2), .42); scatter('stone', 1500, 260, False, (.5, 2.6), .35); scatter('scrub', 160, 0, True, (.7, 1.5), .52); scatter('scrub_low', 420, 0, True, (.7, 1.6), .45); scatter('stone', 260, 0, True, (.35, 1.1), .3)


# ---- maps ---------------------------------------------------------------------------------------------------------------------------------------------
px = N / SPAN; to = lambda o: [((p[0] - WEST) * px, (NORTH - p[1]) * px) for p in o]
road = Image.new('L', (N, N), 0); d = ImageDraw.Draw(road); [d.polygon(to(o), fill=255) for o in [g['outline'] for g in ROADS] + strips]; edge = np.asarray(road.filter(ImageFilter.GaussianBlur(1.6 * px)), float) / 255; creep = np.clip(2 * (1 - edge), 0, 1)
tracks = Image.new('L', (N, N), 0); d = ImageDraw.Draw(tracks)


def wheels(line, strength, gauge=1.9, width=.5):
    p = np.array(line, float); g = np.gradient(p, axis=0); g /= np.linalg.norm(g, axis=1)[:, None] + 1e-9; s = np.stack([-g[:, 1], g[:, 0]], 1)
    for k in (-.5, .5): layer = Image.new('L', (N, N), 0); ImageDraw.Draw(layer).line(to(p + s * gauge * k), fill=strength, width=max(1, round(width * px)), joint='curve'); tracks.paste(Image.fromarray(np.maximum(np.asarray(tracks), np.asarray(layer))))


def wander(a, b, bend, seed, n=90):
    r = np.random.default_rng(seed); t = np.linspace(0, 1, n)[:, None]; a, b = np.array(a, float), np.array(b, float); s = np.array([-(b - a)[1], (b - a)[0]]) / np.linalg.norm(b - a); return a + (b - a) * t + s * sum(bend / k * r.uniform(-1, 1) * np.sin(math.pi * k * t) for k in (1, 2, 3, 5))


for m in MOVERS:
    if m['type'] == 'box': q = [(p['positionM'][0], p['positionM'][1]) for p in m['path']]; line = np.array([(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) for a, b in zip(q, q[1:]) if math.dist(a, b) > .2 for t in np.linspace(0, 1, max(2, int(math.dist(a, b) / 1.5)), endpoint=False)]); wheels(line, 150, 2.05, .42)
c = np.mean(WALL, 0); ring = np.array(WALL + WALL[:1], float); ring = np.concatenate([np.linspace(a, b, max(3, int(math.dist(a, b) / 6)), endpoint=False) for a, b in zip(ring, ring[1:])]); k = np.ones(9) / 9
for off, s in ((11, 190), (14.5, 120), (26, 90)): out = ring + (ring - c) / np.linalg.norm(ring - c, axis=1)[:, None] * off; out = np.stack([np.convolve(np.r_[out[-4:, j], out[:, j], out[:4, j]], k, 'valid') for j in (0, 1)], 1); wheels(np.vstack([out, out[:1]]), s)
spots = [((-420, -100), (-90, 330)), ((-300, 150), (60, 480)), ((-560, 230), (-60, 90)), ((230, 480), (640, 330)), ((330, 640), (240, 330)), ((520, 60), (760, 300)), ((560, -120), (900, 60)), ((420, -230), (820, -330)), ((250, -480), (640, -560)), ((-170, -300), (-60, -640)), ((-420, -420), (-220, -330)), ((-60, 560), (380, 760)), ((600, 420), (930, 640)), ((-500, 560), (-150, 380)), ((560, -20), (520, -420))]
for i, (a, b) in enumerate(spots): line = wander(a, b, 45, i); wheels(line, 170); i % 2 and wheels(line + (1.2, 1.7), 90)
off_road = distance(*np.meshgrid(WEST + (np.arange(N // 4) + .5) * 4 / px, NORTH - (np.arange(N // 4) + .5) * 4 / px), WALL); inner = np.asarray(Image.fromarray((off_road == 0).astype('u1') * 255).resize((N, N), Image.BILINEAR), float) / 255
yy, xx = np.mgrid[0:N, 0:N] / px; grain = at(A, .8 * xx + .6 * yy, .8 * yy - .6 * xx, 613) * .45 + at(B, xx, yy, 271) * .3 + at(A, xx + yy * .3, yy, 83) * .25; gravel = smooth(np.quantile(grain, .66), np.quantile(grain, .86), grain) * (1 - .55 * inner); frame = smooth(0, 60, xx) * smooth(0, 60, SPAN - xx) * smooth(0, 60, yy) * smooth(0, 60, SPAN - yy)
wear = .55 + .45 * at(A, xx, yy, 47); green = np.asarray(tracks.filter(ImageFilter.GaussianBlur(.5)), float) / 255 * wear * frame
Image.fromarray((np.dstack([creep, green, .35 + (gravel - .35) * frame]) * 255).clip(0, 255).astype('u1')).save(OUT / 'ground_map.png', optimize=True)
Image.fromarray((np.dstack([noise(1024, 4, 5, 7), noise(1024, 14, 6, 6), noise(1024, 60, 7, 4)]) * 255).astype('u1')).save(OUT / 'noise.png', optimize=True)
q = noise(1024, 3, 8, 7, 1); warp = noise(1024, 3, 9, 4); streak = noise(1024, 2, 10, 7, 4); yy, xx = np.mgrid[0:1024, 0:1024]; veil = streak[(yy + (warp * 170).astype(int)) % 1024, (xx + (q * 90).astype(int)) % 1024] * (.45 + .75 * noise(1024, 3, 11, 3)); heap = noise(1024, 5, 13, 7)
Image.fromarray((np.dstack([smooth(.38, .85, veil), smooth(.57, .82, heap), noise(1024, 9, 14, 5)]) * 255).astype('u1')).save(OUT / 'clouds.png', optimize=True)
s = 256; e = np.minimum.reduce(np.meshgrid(np.minimum(np.arange(s), s - 1 - np.arange(s)), np.minimum(np.arange(s), s - 1 - np.arange(s)))).astype(float); w = noise(s, 6, 15, 4); body = smooth(6, 12, e + 9 * (w - .5)); seam = np.exp(-((e + 9 * (w - .5) - 11) / 3) ** 2); Image.fromarray((np.dstack([body, seam, w]) * 255).clip(0, 255).astype('u1')).save(OUT / 'decal_patch.png')


# ---- mended places, cracks and stains on every road inside the wall -------------------------------------------------------------------------------------
inside_roads = [g['outline'] for g in ROADS if g['id'] not in ('west-road', 'north-road', 'east-road', 'south-road')] + [g['outline'] for g in ROADS if g['id'] in ('west-road', 'north-road', 'east-road')]
for kind, count, size in (('patch', 70, (1.2, 4.2)), ('crack', 55, (3, 6.5)), ('stain', 45, (1.5, 4))):
    left = count
    while left:
        o = inside_roads[RNG.integers(len(inside_roads))]; k = np.array(o); x, y = RNG.uniform(k[:, 0].min(), k[:, 0].max()), RNG.uniform(k[:, 1].min(), k[:, 1].max()); s = RNG.uniform(*size)
        ring_ = [(x + a * s * .7, y + b * s * .7) for a in (-1, 1) for b in (-1, 1)]
        if all(distance(np.array([p]), np.array([q]), o)[0] == 0 for p, q in ring_):
            j = min(range(len(o)), key=lambda i: math.dist(((o[i][0] + o[(i + 1) % len(o)][0]) / 2, (o[i][1] + o[(i + 1) % len(o)][1]) / 2), (x, y))); a, b = o[j], o[(j + 1) % len(o)]; yaw = math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) if kind == 'patch' else RNG.uniform(0, 360)
            doc['decals'].append([kind, round(x, 2), round(y, 2), round(yaw, 1), round(s, 2), round(s * RNG.uniform(.45, 1), 2), round(RNG.uniform(.55, .95) if kind != 'stain' else RNG.uniform(.2, .45), 2)]); left -= 1
doc['materials'] = dict(rock=dict(color='b8a07a', roughness=.95, metallic=0)); (OUT / 'ground.json').write_text(json.dumps(doc, separators=(',', ':')) + '\n', encoding='utf8'); print('decals', len(doc['decals']))

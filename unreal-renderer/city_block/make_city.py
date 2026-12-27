"""Old Town: streets, houses, shops, and everything that moves. Writes what you see and what the drone can hit from the same numbers:

    python make_city.py          after the four groups of prepare.py

city.json, meshes/{ground,shell_*,fountain,far}.glb and textures/sign_*.png for Unreal, and ../../src/domain/old-town.json for the flight physics. Blaze metres: x east, y north.
Nine blocks, 90 m apart: the square with the launch point, a park east of it, seven blocks of houses, and a closed row of houses around it all.
Traffic keeps right and every car circles one block clockwise, so no two cars ever cross. People stay on the pavement of their block.
"""
import json, math, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont
HERE = Path(__file__).resolve().parent; ROOT = HERE.parents[1]; sys.path.insert(0, str(HERE.parent / 'campus_v9')); import gltf
DOC = {k: v for g in ('kit', 'props', 'tree', 'animals') for k, v in json.loads((HERE / f'meshes/{g}.json').read_text(encoding='utf8')).items()}; RNG = np.random.default_rng(11); TAU = math.tau
STEP, KERB, HOUSE, ROAD, DROP = 90, 38, 33, 45, .10          # block to block; middle of a block to its kerb, to its houses, to the middle of the street; road below the pavement
HIGH0, HIGH, DEEP = 4.0, 3.2, 12
place, solid, parts, movers, cast = {}, [], {}, [], {}; pick = lambda a: a[int(RNG.random() * len(a))]
def put(mesh, look, x, y, z=0, yaw=0, s=1, h=None): place.setdefault(f'{mesh}|{look}', []).append([*(round(float(v), 3) for v in (x, y, z, yaw % 360, s, s, h or s))])
def block(id, kind, x, y, z, w, d, h, yaw=0): solid.append([id, kind, 'b', *(round(float(v), 4) for v in (x, y, z + h / 2, w, d, h, math.radians(yaw)))])
def post(id, kind, x, y, r, h): solid.append([id, kind, 'c', *(round(float(v), 4) for v in (x, y, h / 2, r, h))])
def quad(mat, *c, mesh='ground'):
    q = np.array(c, float); n = np.cross(q[1] - q[0], q[2] - q[0]); n /= np.linalg.norm(n); parts.setdefault(mesh, {}).setdefault(mat, []).append((q, n))
def slab(mat, x0, y0, x1, y1, z, mesh='ground'): quad(mat, (x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z), mesh=mesh)
SHELL = 'shell_0'          # one mesh for each block, so that light and distance are worked out block by block
def cube(mat, x0, y0, z0, x1, y1, z1, mesh=None):
    mesh = mesh or SHELL
    slab(mat, x0, y0, x1, y1, z1, mesh); [quad(mat, (*a, z0), (*b, z0), (*b, z1), (*a, z1), mesh=mesh) for a, b in (((x0, y0), (x1, y0)), ((x1, y0), (x1, y1)), ((x1, y1), (x0, y1)), ((x0, y1), (x0, y0)))]
def save(mesh):
    out = {}
    for mat, rows in parts[mesh].items(): v = np.concatenate([q for q, _ in rows]); k = np.arange(len(rows))[:, None] * 4; out[mat] = (v, np.concatenate([k + [0, 1, 2], k + [0, 2, 3]]), np.repeat([n for _, n in rows], 4, 0), np.tile([(0, 1), (1, 1), (1, 0), (0, 0)], (len(rows), 1)).astype(float))
    return gltf.write(HERE / 'meshes', mesh, out, mesh)


# ---- shops. name: goods, frame colour, awning colour
SHOPS = {'BAKERY': ('grocer', '5b2a1c', 'b5482f'), 'GREEN GROCER': ('grocer', '1f4a35', '2f7a4c'), 'BOOKS & PAPER': ('books', '1d2f4a', '34558a'), 'CAFE LUNA': ('cafe', '2a2522', '8a2b2b'), 'PHARMACY': ('books', '2f5a4a', '3d8a68'), 'TAILOR': ('clothes', '3b2436', '6b3a5c'), 'HARDWARE': ('books', '5a4a1e', 'a8842c'), 'FLOWERS': ('grocer', '4a5a3a', '9a4a6a'), 'TOY SHOP': ('clothes', '8a2f24', 'c9942c'), 'TEA HOUSE': ('cafe', '3a4a3a', '56714f')}
def signs():
    for i, (name, (_, frame, _)) in enumerate(SHOPS.items()):
        im = Image.new('RGB', (1024, 128), '#' + frame); d = ImageDraw.Draw(im); font = ImageFont.truetype(('georgiab.ttf', 'arialbd.ttf', 'timesbd.ttf')[i % 3], 82); a, b, c, e = d.textbbox((0, 0), name, font=font, spacing=8); d.rectangle((10, 10, 1013, 117), outline='#cdb070', width=3); d.text((512 - (a + c) / 2, 64 - (b + e) / 2), name, font=font, fill='#efe0b4'); im.save(HERE / f'textures/sign_{i}.png')
    for k, colours in dict(goods_food=('b8472a', 'd9a23a', '6f8f3a', 'c96f2a', '8a3b2b', 'e0c27a', '4f7a3a', 'a85f3a'), goods_books=('7a2b2b', '2b3f6a', '2f5a44', 'c9b48a', '4a3324', '8a6a2f', '5a5f66', 'b04a3a'), goods_cafe=('5a3a24', 'd8cdb8', '8a5a34', 'b08a5a', '3a2a22', 'e8dfd0', 'a03a2a', '6a7a6a'), goods_clothes=('3a4a6a', 'c9a9a0', '6a3a4a', 'd8d2c4', '4a5a4a', '8a7a5a', 'b05a4a', '2a2a30')).items():
        im = Image.new('RGB', (256, 64)); d = ImageDraw.Draw(im)
        for i in range(16): c = tuple(int(colours[(i * 5) % 8][j:j + 2], 16) for j in (0, 2, 4)); d.rectangle((i * 16, 0, i * 16 + 15, 63), fill=c); d.rectangle((i * 16, 22, i * 16 + 15, 38), fill=tuple(min(255, int(q * .5 + 120)) for q in c))
        im.save(HERE / f'textures/{k}.png')


STYLES = ['terracotta', 'cream', 'ochre', 'bluegrey', 'white', 'red_brick', 'brown_brick', 'yellow_brick']; houses = 0; last_style = None
def facade(ax, ay, yaw, bays, floors, style, kind, seed):
    """One side of a house, seen from the front it runs from A to the right."""
    r = np.random.default_rng(seed); c, s = math.cos(math.radians(yaw)), math.sin(math.radians(yaw)); at = lambda i: (ax + 3 * (i + 1) * c, ay + 3 * (i + 1) * s); plan = []
    if kind == 'street':
        door = int(r.integers(0, bays)) if bays > 2 else -1; run = []
        for i in range(bays + 1):
            if i == door or i == bays:
                while run:          # shops of two or three bays; a single one is a plain wall
                    n = len(run) if len(run) <= 3 else 2; own, run = run[:n], run[n:]
                    if n == 1: put('ground_blank', style, *at(own[0]), 0, yaw); continue
                    k = int(r.integers(0, len(SHOPS))); goods = list(SHOPS.values())[k][0]; d = int(r.integers(0, n)); [put(f"shop_{goods}_{'door' if j == d else 'window'}", f'shop{k}', *at(i2), 0, yaw) for j, i2 in enumerate(own)]; m = at(own[0]); put('sign', f'sign{k}', m[0] + 3 * c * (n - 2) / 2 + 3 * c, m[1] + 3 * s * (n - 2) / 2 + 3 * s, 0, yaw)
                    if r.random() < .62: [put('awning', f'awning{k}', *at(i2), 0, yaw) for i2 in own]; m0, m1 = at(own[0] - 1), at(own[-1]); shops.append((k, (m0[0] + m1[0]) / 2, (m0[1] + m1[1]) / 2, yaw, n * 3, True))
                    else: m0, m1 = at(own[0] - 1), at(own[-1]); shops.append((k, (m0[0] + m1[0]) / 2, (m0[1] + m1[1]) / 2, yaw, n * 3, False))
                if i == door: put('ground_door', style, *at(i), 0, yaw)
            else: run.append(i)
    else: [put('ground_blank', style, *at(i), 0, yaw) for i in range(bays)]
    columns = [['bay_small', 'bay_double', 'bay_double', 'bay_large', 'bay_small'][int(r.integers(0, 5))] for _ in range((bays + 1) // 2)]; columns = (columns + columns[::-1][bays % 2:])[:bays]; balcony = r.random() < .5
    for f in range(floors):
        for i in range(bays): m = columns[i]; m = 'bay_balcony' if kind == 'street' and balcony and m == 'bay_double' and (f + i) % 2 == 0 else m; put(m, style, *at(i), HIGH0 + f * HIGH, yaw)
    H = HIGH0 + floors * HIGH; [put('crown', 'plain', *at(i), H, yaw) for i in range(bays)]
    for x, y, turn in ((ax, ay, yaw), (*at(bays - 1), yaw + 90)): put('pier', style, x, y, 0, turn, 1, H / 3); put('crown_corner', 'plain', x, y, H, turn)


def house(x0, y0, x1, y1, floors, street, back):
    """street, back: sides of the house, out of S E N W, with shops or with plain windows. The other sides touch a neighbour."""
    global houses, last_style; houses += 1; style = pick([s for s in STYLES if s != last_style]); last_style = style; H = HIGH0 + floors * HIGH; seed = houses * 31
    sides = dict(S=(x0, y0, 0, x1 - x0), E=(x1, y0, 90, y1 - y0), N=(x1, y1, 180, x1 - x0), W=(x0, y1, 270, y1 - y0))
    for k, (ax, ay, yaw, long) in sides.items():
        if k in street + back: facade(ax, ay, yaw, round(long / 3), floors, style, 'street' if k in street else 'back', seed + ord(k))
        else: b = {'S': (x1, y0), 'E': (x1, y1), 'N': (x0, y1), 'W': (x0, y0)}[k]; quad('party', (ax, ay, 0), (*b, 0), (*b, H + .55), (ax, ay, H + .55), mesh=SHELL); quad('party', (*b, 0), (ax, ay, 0), (ax, ay, H + .55), (*b, H + .55), mesh=SHELL)
    i = .30; a, b, c, d = (x0 + (i if 'W' in street + back else .02), y0 + (i if 'S' in street + back else .02), x1 - (i if 'E' in street + back else .02), y1 - (i if 'N' in street + back else .02)); cube('dark_room', a, b, HIGH0 - .1, c, d, H - .1); slab('roof', x0 + .05, y0 + .05, x1 - .05, y1 - .05, H + .12, mesh=SHELL)
    for k, q in dict(S=(x0, y0 + .08, x1, y0 + .3), N=(x0, y1 - .3, x1, y1 - .08), W=(x0 + .08, y0, x0 + .3, y1), E=(x1 - .3, y0, x1 - .08, y1)).items():
        if k in street + back: cube('party', q[0], q[1], H, q[2], q[3], H + .72)
    block(f'house-{houses}', 'building', (x0 + x1) / 2, (y0 + y1) / 2, 0, x1 - x0, y1 - y0, H + .7)
    if x1 - x0 > 8 and y1 - y0 > 8:
        sx, sy = RNG.uniform(x0 + 3.5, x1 - 3.5), RNG.uniform(y0 + 3.5, y1 - 3.5); cube('party', sx - 1.6, sy - 1.4, H, sx + 1.6, sy + 1.4, H + 2.6); block(f'stairs-{houses}', 'building', sx, sy, H, 3.2, 2.8, 2.6)
        for j in range(int(RNG.integers(1, 4))):
            ux, uy = RNG.uniform(x0 + 1.4, x1 - 1.4), RNG.uniform(y0 + 1.4, y1 - 1.4)
            if abs(ux - sx) > 2.3 or abs(uy - sy) > 2.1: put('exterior_aircon_unit', 'plain', ux, uy, H + .44, pick((0, 90, 180, 270)))


def split(bays):
    out = []
    while bays > 9: n = int(RNG.integers(4, 8)); out.append(n); bays -= n
    return out + ([bays] if bays <= 7 else [bays // 2, bays - bays // 2])


def houses_of(cx, cy):
    h = HOUSE; low, top = (3, 6) if max(abs(cx), abs(cy)) == STEP and min(abs(cx), abs(cy)) == 0 else (3, 7)
    for side in 'SN':
        x = cx - h; row = split(22); y0, y1 = (cy - h, cy - h + DEEP) if side == 'S' else (cy + h - DEEP, cy + h)
        for i, n in enumerate(row): house(x, y0, x + 3 * n, y1, int(RNG.integers(low, top)), side + ('W' if i == 0 else '') + ('E' if i == len(row) - 1 else ''), 'N' if side == 'S' else 'S'); x += 3 * n
    for side in 'WE':
        y = cy - h + DEEP; x0, x1 = (cx - h, cx - h + DEEP) if side == 'W' else (cx + h - DEEP, cx + h)
        for n in split(14): house(x0, y, x1, y + 3 * n, int(RNG.integers(low, top)), side, 'E' if side == 'W' else 'W'); y += 3 * n


print('houses', flush=True); shops = []; signs(); blocks = [(i * STEP, j * STEP) for j in (1, 0, -1) for i in (-1, 0, 1)]; SQUARE, PARK = (0, 0), (STEP, 0); built = [b for b in blocks if b not in (SQUARE, PARK)]; R = 147
for i, b in enumerate(built): SHELL = f'shell_{i}'; houses_of(*b)
for side in 'SN':
    SHELL = f'shell_{side}'; x = -R - DEEP; y0, y1 = (-R - DEEP, -R) if side == 'S' else (R, R + DEEP)
    for n in split(106): house(x, y0, x + 3 * n, y1, int(RNG.integers(3, 7)), 'N' if side == 'S' else 'S', ''); x += 3 * n
for side in 'WE':
    SHELL = f'shell_{side}'; y = -R; x0, x1 = (-R - DEEP, -R) if side == 'W' else (R, R + DEEP)
    for n in split(98): house(x0, y, x1, y + 3 * n, int(RNG.integers(3, 7)), 'E' if side == 'W' else 'W', ''); y += 3 * n

print('streets', flush=True); E, Z = 142, -DROP; slab('asphalt', -E, -E, E, E, Z); [slab('pavement', *q, 0) for q in ((-R - 14, -R - 14, R + 14, -E), (-R - 14, E, R + 14, R + 14), (-R - 14, -E, -E, E), (E, -E, R + 14, E))]
def kerb(x0, y0, x1, y1, w=.16):
    [slab('kerb', *q, .004) for q in ((x0, y0, x1, y0 + w), (x0, y1 - w, x1, y1), (x0, y0, x0 + w, y1), (x1 - w, y0, x1, y1))]; [quad('kerb', (*a, Z), (*b, Z), (*b, .004), (*a, .004)) for a, b in (((x0, y0), (x1, y0)), ((x1, y0), (x1, y1)), ((x1, y1), (x0, y1)), ((x0, y1), (x0, y0)))]
for a, b in (((-E, E), (-E, -E)), ((-E, -E), (E, -E)), ((E, -E), (E, E)), ((E, E), (-E, E))): quad('kerb', (*b, Z), (*a, Z), (*a, 0), (*b, 0))
for cx, cy in blocks:
    k = KERB; kerb(cx - k, cy - k, cx + k, cy + k)
    if (cx, cy) in built: h = HOUSE; [slab('pavement', *q, 0) for q in ((cx - k, cy - k, cx + k, cy - h), (cx - k, cy + h, cx + k, cy + k), (cx - k, cy - h, cx - h, cy + h), (cx + h, cy - h, cx + k, cy + h))]; slab('lawn', cx - h, cy - h, cx + h, cy + h, -.01)
    elif (cx, cy) == SQUARE: slab('plaza', -k, -k, k, k, 0)
    else: h = 33; [slab('pavement', *q, 0) for q in ((cx - k, cy - k, cx + k, cy - h), (cx - k, cy + h, cx + k, cy + k), (cx - k, cy - h, cx - h, cy + h), (cx + h, cy - h, cx + k, cy + h))]; slab('lawn', cx - h, cy - h, cx + h, cy + h, 0); slab('path', cx - h, -2, cx + h, 2, .006)
M = Z + .006; lines = [-135, -45, 45, 135]
for c in lines:
    for t in np.arange(-132, 133, 6.0):
        if min(abs(t - q) for q in lines) < 12: continue
        slab('mark', t - 1.5, c - .06, t + 1.5, c + .06, M); slab('mark', c - .06, t - 1.5, c + .06, t + 1.5, M)
    for d in lines:          # crossings at every street corner that has a pavement on both sides
        for sgn in (-1, 1):
            for w in np.arange(-6.3, 6.4, .9):
                if abs(c + sgn * 10) < 136: slab('mark', c + sgn * 9.6 - 1.4, d + w - .22, c + sgn * 9.6 + 1.4, d + w + .22, M); slab('mark', d + w - .22, c + sgn * 9.6 - 1.4, d + w + .22, c + sgn * 9.6 + 1.4, M)
P = [(PARK[0] + 27 * math.cos(a), 23 * math.sin(a)) for a in np.linspace(0, TAU, 72, endpoint=False)]
for (a, b), (c, d) in zip(P, P[1:] + P[:1]): n = lambda x, y, r: (PARK[0] + (x - PARK[0]) * (1 + r / 27), y * (1 + r / 23), .004); quad('path', n(a, b, -1.4), n(a, b, 1.4), n(c, d, 1.4), n(c, d, -1.4))

print('street furniture', flush=True); on_path = lambda x, y: abs(math.hypot((x - PARK[0]) / 27, y / 23) - 1) * 25 < 2.4 or abs(y) < 7; TREE = DOC['street_tree']; n_tree = n_car = n_thing = 0; taken = []
def tree(x, y, s):
    global n_tree; n_tree += 1; yaw = RNG.uniform(0, 360); c, q = math.cos(math.radians(yaw)), math.sin(math.radians(yaw)); ax, ay = TREE['axis']; put('street_tree', 'plain', x, y, -.03, yaw, s, s * RNG.uniform(.95, 1.12)); post(f'tree-{n_tree}', 'trunk', x + s * (c * ax - q * ay), y + s * (q * ax + c * ay), TREE['radius'] * s, 2.6 * s); taken.append((x, y))
def thing(mesh, x, y, yaw, w, d, h, s=1, kind='post', z=0): global n_thing; n_thing += 1; put(mesh, 'plain', x, y, z, yaw, s); w and block(f'thing-{n_thing}', kind, x, y, 0, w * s, d * s, h * s, yaw)
def lamp(x, y, yaw): put('street_lamp_01', 'plain', x, y, 0, yaw, 1.18); post(f'lamp-{len(solid)}', 'post', x, y, .12, 4.55)
def car(x, y, yaw):
    global n_car; n_car += 1; mesh = pick(['car_sedan', 'car_hatch', 'car_suv', 'car_sedan', 'car_suv', 'car_hatch', 'covered_car' if RNG.random() < .3 else 'car_hatch'])
    put(mesh, 'plain', x, y, -DROP, yaw - 90 if mesh == 'covered_car' else yaw); block(f'parked-{n_car}', 'vehicle', x, y, 0, 4.4, 1.84, 1.35, yaw)
SIDE = [(0, -1, 0), (1, 0, 90), (0, 1, 180), (-1, 0, 270)]          # outward, and the direction with the block on the left hand
for cx, cy in blocks:
    for nx, ny, yaw in SIDE:
        tx, ty = -ny, nx; at = lambda along, out: (cx + tx * along + nx * out, cy + ty * along + ny * out); gap = (cx, cy) in (SQUARE, PARK) and nx and True          # the way out of the square stays open
        for i, t in enumerate(np.arange(-32, 33, 8.0)):
            if gap and abs(t) < 9: continue
            if i % 2 == 0: lamp(*at(t, KERB - .7), yaw)
            elif (cx, cy) != PARK: tree(*at(t, KERB - 1.1), RNG.uniform(.56, .66))
        for t in np.arange(-24.5, 25, 5.8):
            if RNG.random() < .74 and not (gap and abs(t) < 7): car(*at(t + RNG.uniform(-.3, .3), KERB + 1.2), yaw + 180 + 0)
        thing('fire_hydrant', *at(-28.5, KERB - .6), yaw, .3, .3, .8); (cx, cy) in built and thing('utility_box_02', *at(21.5, KERB - .6), yaw, .9, .4, 1.1)
for nx, ny, yaw in SIDE:
    tx, ty = -ny, nx
    for t in np.arange(-126, 127, 14.0): lamp(tx * t + nx * (E + .7), ty * t + ny * (E + .7), yaw)
    for t in np.arange(-119, 120, 14.0): tree(tx * t + nx * (E + 1.2), ty * t + ny * (E + 1.2), RNG.uniform(.56, .66))
    for t in np.arange(-124, 125, 5.8):
        if min(abs(t - q) for q in lines) > 14 and RNG.random() < .7: car(tx * t + nx * (E - 1.2), ty * t + ny * (E - 1.2), yaw)
for k, x, y, yaw, wide, roofed in shops:          # in front of the shops, close to the wall
    nx, ny = math.sin(math.radians(yaw)), -math.cos(math.radians(yaw)); tx, ty = -ny, nx; goods = list(SHOPS.values())[k][0]; at = lambda a, o: (x + tx * a + nx * o, y + ty * a + ny * o); edge = wide / 2 - .7
    if max(abs(x), abs(y)) > 140: continue
    if goods == 'cafe' or RNG.random() < .2: thing('standing_chalkboard_01', *at(edge, .75), yaw, .9, .6, 1.2, .8)
    if goods == 'grocer':
        for a in (-edge, -edge + .95): thing('wooden_crate_01', *at(a, .5), yaw, .83, .41, .35); put('cardboard_box_01', 'plain', *at(a, .5), .35, yaw + 90)
    elif RNG.random() < .55: thing('planter_box_02', *at(-edge, .45), yaw, 1.25, .46, .45)
for x in (-27, -13.5, 13.5, 27):
    for y in (-28, -17, 17, 28): tree(x + RNG.uniform(-.4, .4), y, RNG.uniform(.72, .86))
for x in (-20, -6.5, 6.5, 20):
    for y, yaw in ((-22, 0), (22, 180), (-12, 180), (12, 0)): thing('painted_wooden_bench', x, y, yaw, 1.16, .5, .85, 1.15)
for x, y, yaw in ((8.5, -15.5, 0), (-10, 15.5, 180)): thing('CoffeeCart_01', x, y, yaw, 1.5, .8, 1.5)
while sum(1 for x, y in taken if 57 < x < 123 and abs(y) < 33) < 30:
    x, y = RNG.uniform(59, 121), RNG.uniform(-31, 31)
    if not on_path(x, y) and math.hypot((x - 74) / 7.5, (y + 11) / 4.6) > 1 and all(math.hypot(x - a, y - b) > 6.5 for a, b in taken): tree(x, y, RNG.uniform(.7, 1.25))
for a in np.linspace(.4, .4 + TAU, 8, endpoint=False):
    x, y = PARK[0] + 30.0 * math.cos(a), 26 * math.sin(a)
    if abs(y) > 8 and all(math.hypot(x - p, y - q) > 1.6 for p, q in taken): thing('painted_wooden_bench', x, y, math.degrees(a) + 90, 1.16, .5, .85, 1.15)
for cx, cy in built:
    for _ in range(5):
        x, y = cx + RNG.uniform(-16, 16), cy + RNG.uniform(-16, 16)
        if all(math.hypot(x - a, y - b) > 7 for a, b in taken): tree(x, y, RNG.uniform(.7, 1.0))
FX, FY = -21, 0; ring = np.linspace(0, TAU, 40, endpoint=False)          # the fountain
def turned(mat, line):
    for (r0, z0), (r1, z1) in zip(line, line[1:]):
        for a, b in zip(ring, np.r_[ring[1:], TAU]): q = [(FX + r * math.cos(t), FY + r * math.sin(t), z) for r, z, t in ((r0, z0, a), (r0, z0, b), (r1, z1, b), (r1, z1, a))]; len({tuple(np.round(p, 5)) for p in q}) == 4 and quad(mat, *q, mesh='fountain')
turned('stone', [(3.6, 0), (3.6, .12), (3.4, .16), (3.35, .52), (3.5, .6), (3.5, .66), (3.1, .66), (3.1, .2)]); turned('stone', [(.55, .2), (.5, .5), (.28, .7), (.24, 1.5), (.5, 1.62), (1.25, 1.8), (1.3, 1.9), (1.2, 1.9), (.4, 1.78), (.2, 1.85), (.16, 2.5), (.3, 2.6), (.02, 2.85)]); turned('fountain_water', [(3.1, .5), (.02, .5)]); turned('fountain_water', [(1.22, 1.86), (.02, 1.86)])
post('fountain', 'wall', FX, FY, 3.5, .66); post('fountain-top', 'wall', FX, FY, .5, 2.8)

print('traffic', flush=True)
def lane(cx, cy, half, r, speed, corner=None, way=-1, step=1.0):
    """A square with round corners: [(second, x, y, heading)], once round. way -1 is clockwise."""
    s = half - r; path = []          # (x, y, heading, on a corner)
    for i in range(4):
        a = TAU / 4 * i; c, q = math.cos(a), math.sin(a); T = lambda x, y, h: (c * x + q * y if way < 0 else c * x - q * y, -q * x + c * y if way < 0 else q * x + c * y, h + way * a)          # start on the west side going north, or on the east side
        if way < 0: path += [(*T(-half, y, TAU / 4), 0) for y in np.linspace(-s, s, max(2, int(2 * s / step)), endpoint=False)] + [(*T(-s - r * math.cos(t), s + r * math.sin(t), TAU / 4 - t), 1) for t in np.linspace(0, TAU / 4, 7)[:-1]]
        else: path += [(*T(half, y, TAU / 4), 0) for y in np.linspace(-s, s, max(2, int(2 * s / step)), endpoint=False)] + [(*T(s + r * math.cos(t), s + r * math.sin(t), TAU / 4 + t), 1) for t in np.linspace(0, TAU / 4, 7)[:-1]]
    n = len(path); d = [math.dist(path[i][:2], path[(i + 1) % n][:2]) for i in range(n)]; v = [corner if corner and p[3] else speed for p in path]
    for _ in range(2):
        for i in range(2 * n - 1, -1, -1): v[i % n] = min(v[i % n], math.sqrt(v[(i + 1) % n] ** 2 + 2 * 1.8 * d[i % n]))
        for i in range(2 * n): v[(i + 1) % n] = min(v[(i + 1) % n], math.sqrt(v[i % n] ** 2 + 2 * 1.4 * d[i % n]))
    t = 0; out = []
    for i in range(n): out.append((t, cx + path[i][0], cy + path[i][1], path[i][2])); t += 2 * d[i] / (v[i] + v[(i + 1) % n])
    return out, t
def oval(cx, cy, a, b, speed, n=60):
    p = [(cx + a * math.cos(k), cy + b * math.sin(k), k + TAU / 4) for k in np.linspace(0, TAU, n, endpoint=False)]; t = 0; out = []
    for i in range(n): out.append((t, *p[i])); t += math.dist(p[i][:2], p[(i + 1) % n][:2]) / speed
    return out, t
wrap = lambda a: math.remainder(a, TAU)
def mover(id, kind, loop, phase, size, look):
    path, T = loop; shift = phase % 1 * T; T_ms = round(T * 1000); times = [q[0] for q in path] + [T]; full = path + [(T, *path[0][1:])]
    i = max(k for k in range(len(times)) if times[k] <= shift); i = min(i, len(path) - 1); a, b = full[i], full[i + 1]; f = (shift - a[0]) / (b[0] - a[0]); first = (0, a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2]), a[3] + f * wrap(b[3] - a[3])); rest = sorted(((q[0] - shift) % T, *q[1:]) for q in path); rows = [first] + [q for q in rest if .12 < q[0] < T - .12]; high = size[2] / 2 if kind == 'box' else size[1] / 2
    points = [dict(timeMs=round(t * 1000), positionM=[round(x, 3), round(y, 3), round(high, 3)], yawRad=round(wrap(h), 5) if kind == 'box' else 0) for t, x, y, h in rows]; points.append({**points[0], 'timeMs': T_ms}); cast[id] = look
    movers.append(dict(id=id, type=kind, friction=.65, restitution=.05, loop=True, **(dict(halfExtents=[round(v / 2, 3) for v in size]) if kind == 'box' else dict(radius=size[0], height=size[1])), path=points))
PAINT = ['b3b6b8', '16181a', 'e6e4de', '6f1a18', '1f3352', '4a4f52', '2f4a3a', 'd9a21b', '8a8d8f', '5a2a1a']; k = 0
for c, n in ((SQUARE, 5), (PARK, 4), *(((x, y), 3 if min(abs(x), abs(y)) == 0 else 1) for x, y in built)):
    loop = lane(*c, KERB + 4.4, 5.6, 8.0, 3.8, step=4.0); off = RNG.random()
    for i in range(n): k += 1; mover(f'car-{k}', 'box', loop, off + i / n, (4.4, 1.84, 1.45), dict(mesh=('car_sedan', 'car_suv', 'car_hatch')[k % 3], paint='d9a21b' if k % 7 == 0 else PAINT[k % 10]))
man = 0; SIZE = {1: 1.78, 2: 1.75, 3: 1.80, 4: 1.76, 5: 1.66, 6: 1.68, 7: 1.77, 8: 1.64}
def person(loop, phase): global man; man += 1; who = man % 8 + 1; mover(f'person-{man}', 'cylinder', loop, phase, (.25, SIZE[who]), dict(person=who, clothes=int(RNG.integers(0, 6))))
near = [SQUARE, (0, 90), (0, -90), (-90, 0)]
for c, a, b in ((SQUARE, 6, 5), ((0, 90), 3, 2), ((0, -90), 3, 2), ((-90, 0), 2, 2)):
    for n, half, way in ((a, KERB - 2.4, -1), (b, KERB - 3.4, 1)): loop = lane(*c, half, 1.2, RNG.uniform(1.15, 1.3), way=way, step=30); off = RNG.random(); [person(loop, off + i / n) for i in range(n)]
stroll = oval(*PARK, 27.4, 23.4, 1.2); [person(stroll, p) for p in (.05, .3, .52, .8)]
def animal(id, loop, phase, name, coat): mover(id, 'cylinder', loop, phase, (.2, .72) if name == 'dog' else (.12, .36), dict(animal=name, coat=coat))
animal('dog-1', oval(*PARK, 26.6, 22.6, stroll[1] and 1.2 * 26.6 / 27.4), .056, 'dog', 'brown'); animal('dog-2', oval(*PARK, 26.6, 22.6, 1.2 * 26.6 / 27.4), .526, 'dog', 'black'); animal('dog-3', oval(74, -11, 5.5, 2.6, 1.3, 28), .2, 'dog', 'sand')
animal('cat-1', oval(-6.5, -26, 3.0, 2.2, .45, 24), 0, 'cat', 'ginger'); animal('cat-2', oval(6.5, 26, 2.6, 2.6, .4, 24), .4, 'cat', 'grey')
standing = []
for x, y, yaw, idle in ((8.0, -13.9, 270, 0), (9.6, -13.8, 250, 1), (-9.4, 13.8, 90, 2), (-17, 3.2, 200, 3), (-17.4, 1.8, 140, 4), (-4.5, 10.4, 30, 5), (-3.2, 11.2, 215, 6), (62, 9.5, 260, 7), (63.2, 8.6, 130, 8), (11, 19.5, 90, 9)):
    who = idle % 8 + 1; standing.append(dict(x=x, y=y, yaw=yaw, person=who, clothes=int(RNG.integers(0, 6)))); post(f'standing-{idle + 1}', 'post', x, y, .25, SIZE[who])
pigeons = [(x + RNG.normal(0, 1.1), y + RNG.normal(0, .9)) for x, y in ((7, -8), (-13.5, -6.5), (-12, 8.5), (4, 14), (18, 6.8), (57, -5)) for _ in range(11)]; [put('pigeon', 'plain', x, y, 0, RNG.uniform(0, 360), RNG.uniform(.95, 1.15)) for x, y in pigeons]
flock = [[round(float(v), 2) for v in (cx + RNG.uniform(-6, 6), cy + RNG.uniform(-6, 6), h + RNG.uniform(-3, 3))] + [0, 1, 1, 1] for cx, cy, h in ((-10, 5, 27), (85, -5, 24), (0, 95, 34), (-90, -20, 36)) for _ in range(14)]
GRASS = ['grass_medium_01_mid_a', 'grass_medium_01_mid_c', 'grass_medium_02_c', 'grass_medium_02_d', 'grass_medium_02_e']; grass = {}
for x, y in RNG.uniform((57.5, -32.5), (122.5, 32.5), (24000, 2)):
    if abs(y) > 2.2 and abs(math.hypot((x - 90) / 27, y / 23) - 1) * 25 > 1.6: grass.setdefault(pick(GRASS), []).append([round(float(x), 2), round(float(y), 2), -.02, round(float(RNG.uniform(0, 360))), *[round(float(RNG.uniform(.8, 1.5)), 2)] * 3])
S = 1600; slab('far_ground', -S, -S, S, S, -.35, mesh='far')          # and the rest of the city, only seen
for _ in range(1500):
    x, y = RNG.uniform(-1100, 1100, 2); r = max(abs(x), abs(y))
    if r < 185: continue
    x, y = round(x / 38) * 38 + RNG.uniform(-3, 3), round(y / 38) * 38 + RNG.uniform(-3, 3)
    if max(abs(x), abs(y)) < 185: continue
    w, d = RNG.uniform(16, 28, 2); h = RNG.uniform(13, 26) + (RNG.random() < .10) * RNG.uniform(10, 38) * (r > 330); cube('far_house', x - w / 2, y - d / 2, -.4, x + w / 2, y + d / 2, h, mesh='far')
unique = {m: save(m) for m in sorted(parts)}


# ---- checks: nothing stands in the way of what moves, and the way out of the square is free
def clear(ignore=0.0):
    boxes = [s for s in solid if s[2] == 'b']; pins = np.array([s[3:7] for s in solid if s[2] == 'c']); B = np.array([[s[3], s[4], s[6] / 2, s[7] / 2, s[9], s[5] - s[8] / 2] for s in boxes]); worst = {}
    for m in movers:
        P = np.array([q['positionM'][:2] for q in m['path']]); P = np.concatenate([P + (np.roll(P, -1, 0) - P) * f for f in np.linspace(0, 1, 9)[:-1]]) if m['path'][0]['positionM'] else P; r = m.get('radius') or .98; low = B[B[:, 5] < 1.5]; d = P[:, None] - low[None, :, :2]; c, s = np.cos(low[:, 4]), np.sin(low[:, 4]); u, v = np.abs(d[..., 0] * c + d[..., 1] * s) - low[:, 2], np.abs(-d[..., 0] * s + d[..., 1] * c) - low[:, 3]; gap = np.hypot(np.maximum(u, 0), np.maximum(v, 0)); gap[(u < 0) & (v < 0)] = -1; g = gap.min() - r; g = min(g, (np.hypot(P[:, None, 0] - pins[:, 0], P[:, None, 1] - pins[:, 1]) - pins[:, 3]).min() - r); worst[m['id']] = round(float(g), 2)
    return worst
gaps = clear(); bad = {k: v for k, v in gaps.items() if v < .05}; way = [s[0] for s in solid if -7 < s[3] < 125 and abs(s[4]) < (s[7] / 2 if s[2] == 'b' and abs(math.sin(s[9])) < .5 else .3) + 2.2 and s[0] != 'house']
def meet():          # do two movers ever come closer than their sizes allow, over ten minutes
    t = np.arange(0, 600, .5) * 1000; at = {}
    for m in movers: T = np.array([q['timeMs'] for q in m['path']]); P = np.array([q['positionM'][:2] for q in m['path']]); at[m['id']] = np.stack([np.interp(t % T[-1], T, P[:, i]) for i in (0, 1)], 1)
    ids = list(at); out = []
    for i, a in enumerate(ids):
        for b in ids[i + 1:]:
            both = a.startswith('car') and b.startswith('car'); need = 2.2 if both else 1.45 if a.startswith('car') != b.startswith('car') else .4; d = np.hypot(*(at[a] - at[b]).T).min()
            if d < need: out.append((a, b, round(float(d), 2)))
    return out
close = meet(); print('CLOSEST', min(gaps.values()), 'BAD', bad, 'IN THE WAY', way, 'MEET', close); assert not bad and not way and not close, 'something is in the way'; assert len(movers) <= 64
write = lambda p, d: p.write_text(json.dumps(d, separators=(',', ':')).replace('],[', '],\n[').replace('},{"id"', '},\n{"id"') + '\n', encoding='utf8', newline='\n')
write(HERE / 'city.json', dict(unique=unique, lods={k: v['lods'] for k, v in DOC.items() if 'lods' in v}, wheels={k: v['wheel'] for k, v in DOC.items() if 'wheel' in v}, animals={k: v for k, v in DOC.items() if k in ('dog', 'cat')}, shops={k: v for k, v in enumerate(SHOPS.values())}, placements=place, grass=grass, flock=flock, standing=standing, cast=cast, starts={m['id']: m['path'][0] for m in movers}, drop=DROP))
write(ROOT / 'src/domain/old-town.json', dict(solids=solid, movers=movers)); print('CITY', houses, 'houses', len(solid), 'solids', len(movers), 'movers', n_tree, 'trees', n_car, 'parked', len(shops), 'shops', sum(map(len, place.values())), 'copies', len(place), 'groups', max(len(m['path']) for m in movers), 'points')

"""Make the fittings of step 13 from code only: air conditioners, pipes, stone feet, doors and roof clutter.

    python unreal-renderer/campus_v9/make_buildings.py            (numpy, a second)

Writes fittings/ for build_buildings.py. Every place follows from the V9 wall parts and roof outlines in layout.json and campus_v9.json; no V9 part moves.
All of it is only for the eye, without collision: nothing stands out more than 45 cm from a wall or 1.75 m from a roof.
"""
import json, math
from pathlib import Path
import numpy as np
import gltf
from random import Random
HERE = Path(__file__).resolve().parent; ROOT = HERE.parents[1]; OUT = HERE / 'fittings'; OUT.mkdir(exist_ok=True)
V9 = json.loads((ROOT / 'scripts/alamein/world/v9/campus_v9.json').read_text(encoding='utf8')); PLACED = json.loads((HERE / 'layout.json').read_text(encoding='utf8'))['placements']; RNG = Random(13); doc = dict(meshes={}, placements={}, stains=[])


class Shape:
    """Boxes, tubes and discs, sorted by material. A wall part looks towards -y, as in the V9 kit."""
    def __init__(self): self.parts = {}
    def face(self, mat, points, normals):
        p = self.parts.setdefault(mat, ([], [], [])); k = len(p[0]); p[0].extend(points); p[2].extend(normals); p[1].extend((k, k + i, k + i + 1) for i in range(1, len(points) - 1))
    def quad(self, mat, *q): n = np.cross(np.subtract(q[1], q[0]), np.subtract(q[2], q[0])); n = n / np.linalg.norm(n); self.face(mat, q, [n] * len(q))
    def box(self, mat, x0, x1, y0, y1, z0, z1):
        p = lambda i, j, k: ((x0, x1)[i], (y0, y1)[j], (z0, z1)[k])
        for q in (((0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1)), ((1, 1, 0), (0, 1, 0), (0, 1, 1), (1, 1, 1)), ((0, 1, 0), (0, 0, 0), (0, 0, 1), (0, 1, 1)), ((1, 0, 0), (1, 1, 0), (1, 1, 1), (1, 0, 1)), ((0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1)), ((0, 1, 0), (1, 1, 0), (1, 0, 0), (0, 0, 0))): self.quad(mat, *[p(*c) for c in q])
    def tube(self, mat, a, b, r, n=10, end=None, caps=True):
        """Round bar from a to b; end is the radius at b."""
        a, b = np.array(a, float), np.array(b, float); w = (b - a) / np.linalg.norm(b - a); u = np.cross(w, (1, 0, 0) if abs(w[0]) < .8 else (0, 1, 0)); u /= np.linalg.norm(u); v = np.cross(w, u); e = r if end is None else end
        c = [math.cos(math.tau * i / n) * u + math.sin(math.tau * i / n) * v for i in range(n + 1)]; lean = (r - e) / np.linalg.norm(b - a) * w
        for p, q in zip(c, c[1:]): self.face(mat, [a + p * r, a + q * r, b + q * e, b + p * e], [p + lean, q + lean, q + lean, p + lean])
        if caps: self.face(mat, [b + p * e for p in c[:-1]], [w] * n); self.face(mat, [a + p * r for p in c[:-1][::-1]], [-w] * n)
    def save(self, name):
        parts = {}
        for mat, (v, f, n) in self.parts.items(): v, n = np.array(v, float), np.array(n, float); n /= np.linalg.norm(n, axis=1)[:, None]; parts[mat] = (v, np.array(f), n, v[:, :2] + v[:, 2:] * .37)
        doc['meshes'][name] = gltf.write(OUT, name, parts, 'fitting')


# Wall parts
s = Shape(); s.box('white', -.43, .43, -.42, -.1, 0, .62); s.tube('dark', (-.12, -.42, .31), (-.12, -.424, .31), .25, 16); s.tube('dark', (-.12, -.43, .31), (-.12, -.436, .31), .06, 8)
[s.tube('white', (-.12 + .06 * math.cos(k * math.pi / 4), -.432, .31 + .06 * math.sin(k * math.pi / 4)), (-.12 + .26 * math.cos(k * math.pi / 4), -.432, .31 + .26 * math.sin(k * math.pi / 4)), .007, 4, caps=False) for k in range(8)]; [s.box('louvre', .2, .38, -.424, -.42, z, z + .015) for z in np.arange(.12, .52, .05)]
[s.box('metal', x - .02, x + .02, -.45, 0, -.05, 0) for x in (-.3, .3)]; s.tube('white', (.38, -.18, .14), (.62, -.05, .14), .03, 6); s.tube('white', (.62, -.05, .14), (.62, -.05, -.42), .03, 6); s.save('ac_split')
s = Shape(); s.tube('trim', (0, -.1, 0), (0, -.1, 4.2), .055, 8, caps=False); [s.box('metal', -.075, .075, -.17, 0, z, z + .035) for z in (.9, 3.0)]; s.tube('trim', (0, -.1, 4.0), (0, -.1, 4.12), .068, 8); s.save('down_pipe')
s = Shape(); s.box('kerb', -1.8, 1.8, -.04, 0, 0, .42); s.box('kerb', -1.8, 1.8, -.055, 0, .42, .46); s.save('plinth')
s = Shape(); s.tube('kerb', (0, 0, 0), (0, 0, .42), 2.25, 28, caps=False); s.tube('kerb', (0, 0, .42), (0, 0, .46), 2.265, 28); s.save('plinth_round')


def doors(s, lines, y, top):
    """Double doors in front of a glass wall: stiles, rails, bars to pull, a closer and a strip of steel on the floor. lines: left edge, middle, right edge."""
    for a, m, b in lines:
        [s.box('frame', x - w, x + w, y - .07, y, 0, top) for x, w in ((a, .05), (m - .055, .045), (m + .055, .045), (b, .05))]; s.box('frame', a, b, y - .08, y, top, top + .1); s.box('frame', a, b, y - .06, y, .02, .22); s.box('metal', a, b, y - .16, y, .02, .035)
        for x in (m - .13, m + .13): s.tube('metal', (x, y - .14, .8), (x, y - .14, 1.5), .017, 8); [s.tube('metal', (x, y - .14, z), (x, y - .06, z), .012, 6) for z in (.88, 1.42)]
        [s.box('silver', x - .14, x + .14, y - .12, y - .07, top - .07, top - .01) for x in ((a + m) / 2, (m + b) / 2)]; [s.box('white', x - .1, x + .1, y - .045, y - .04, 1.42, 1.56) for x in ((a + m) / 2, (m + b) / 2)]


s = Shape(); doors(s, ((-2.4, -1.2, 0), (0, 1.2, 2.4)), 2.92, 2.25); s.box('rubber', -2.2, 2.2, 1.5, 2.7, .02, .035); [s.box('metal', -2.2, 2.2, y, y + .02, .02, .04) for y in (1.48, 2.7)]
for side in (-1, 1): a, b = sorted((side * 4.8, side * 4.77)); s.box('kerb', a, b, .05, 3, .02, .2); a, b = sorted((side * 4.8, side * 4.72)); s.box('silver', a, b, 1.0, 2.0, 1.1, 1.9); a, b = sorted((side * 4.72, side * 4.715)); s.box('white', a, b, 1.05, 1.95, 1.15, 1.85); s.box('metal', side * 3.6 - .2, side * 3.6 + .2, 2.3, 2.7, .02, .75); s.box('dark', side * 3.6 - .12, side * 3.6 + .12, 2.29, 2.3, .55, .68)
s.save('entrance_doors')
s = Shape(); doors(s, ((-1.5, 0, 1.5),), .54, 2.2); s.box('rubber', -1.1, 1.1, -.55, .25, .004, .02); s.save('shop_doors')

# Roof parts
s = Shape(); s.box('silver', -1.5, 1.5, -.85, .85, .2, 1.5); [s.box('metal', -1.6, 1.6, y - .06, y + .06, .05, .2) for y in (-.7, .7)]; [s.box('louvre', -1.4, 1.4, y0, y1, z, z + .05) for y0, y1 in ((-.87, -.85), (.85, .87)) for z in np.arange(.35, 1.3, .1)]
for x in (-.72, .72): s.tube('trim', (x, 0, 1.5), (x, 0, 1.68), .58, 18); s.tube('dark', (x, 0, 1.68), (x, 0, 1.685), .52, 18); [s.tube('trim', (x, 0, 1.7), (x + .56 * math.cos(k * math.pi / 3), .56 * math.sin(k * math.pi / 3), 1.7), .012, 4, caps=False) for k in range(6)]
s.box('metal', 1.5, 3.1, -.35, .35, .55, 1.1); s.box('metal', 2.5, 3.1, -.35, .35, .02, .55); [s.box('silver', x, x + .04, -.38, .38, .52, 1.13) for x in (1.9, 2.45)]; s.save('roof_pack')
s = Shape(); s.tube('white', (0, 0, .35), (0, 0, 1.35), .62, 20, caps=False); s.tube('white', (0, 0, 1.35), (0, 0, 1.52), .62, 20, end=.25); s.tube('navy', (0, 0, 1.52), (0, 0, 1.58), .24, 14); [s.tube('white', (0, 0, z), (0, 0, z + .05), .64, 20) for z in (.55, .85, 1.15)]; s.box('metal', -.6, .6, -.6, .6, .3, .35)
[s.box('metal', x - .03, x + .03, y - .03, y + .03, 0, .3) for x in (-.55, .55) for y in (-.55, .55)]; s.tube('metal', (.62, 0, .45), (.95, 0, .45), .025, 6); s.tube('metal', (.95, 0, .45), (.95, 0, 0), .025, 6); s.save('roof_tank')
s = Shape(); [s.tube(m, (-3, y, .16 + r), (3, y, .16 + r), r, 8) for m, y, r in (('metal', -.16, .045), ('white', 0, .06), ('trim', .15, .035))]; [s.box('concrete', x - .09, x + .09, -.28, .28, 0, .16) for x in (-2.7, -.9, .9, 2.7)]; s.save('roof_pipes')
s = Shape(); s.box('metal', -3, 3, -.18, .18, .2, .215); [s.box('metal', -3, 3, y, y + .012, .2, .29) for y in (-.18, .168)]; [s.tube('rubber', (-3, y, .235), (3, y, .235), .018, 5) for y in (-.09, -.03, .04, .1)]; [s.box('concrete', x - .07, x + .07, -.22, .22, 0, .2) for x in (-2.6, 0, 2.6)]; s.save('roof_tray')
s = Shape(); s.tube('trim', (0, 0, 0), (0, 0, .62), .08, 10); s.tube('trim', (0, 0, .66), (0, 0, .78), .17, 12, end=.05); s.tube('concrete', (0, 0, 0), (0, 0, .08), .2, 12); s.save('roof_vent')
s = Shape(); s.box('concrete', -.65, .65, -.65, .65, 0, .42); s.box('metal', -.72, .72, -.72, .72, .42, .5); s.tube('metal', (-.2, -.74, .46), (.2, -.74, .46), .015, 6); s.save('roof_hatch')
s = Shape(); s.tube('metal', (0, 0, 0), (0, 0, .85), .035, 8); s.box('concrete', -.3, .3, -.3, .3, 0, .12); look = np.array((0, -.77, .64)); mid = np.array((0, 0, .95)); side = np.array((1, 0, 0)); over = np.cross(look, side)
ring = lambda r, d: [mid + look * d + (side * math.cos(math.tau * i / 18) + over * math.sin(math.tau * i / 18)) * r for i in range(19)]
for (r, d), (r2, d2) in zip(((.02, 0), (.3, .06), (.55, .2)), ((.3, .06), (.55, .2), (.56, .21))):
    for a, b, c, e in zip(ring(r, d), ring(r, d)[1:], ring(r2, d2)[1:], ring(r2, d2)): s.quad('white', a, b, c, e); s.quad('trim', e, c, b, a)
s.tube('metal', mid + over * -.5 + look * .2, mid + look * .55, .012, 5); s.tube('trim', mid + look * .5, mid + look * .6, .04, 8); s.save('roof_dish')


def at(row, x, y, z, turn=0, sx=1, sz=1):
    """A place on a wall part: x along the wall, y outwards is minus, z up, in the metres of that part."""
    px, py, pz, w, a, b, h = row; c, k = math.cos(math.radians(w)), math.sin(math.radians(w)); return [round(q, 4) for q in (px + c * x * a - k * y * b, py + k * x * a + c * y * b, pz + z * h, w + turn, sx, 1, sz)]
def column(row, salt): return Random(f'{salt} {row[0]:.1f} {row[1]:.1f}').random()     # the same for every storey of one column


P = {k: [] for k in doc['meshes']}
for r in PLACED['window_pair']:
    if r[2] > 1 and column(r, 'ac') < .6 and RNG.random() < .6: P['ac_split'].append(at(r, RNG.choice((-.72, .05, .72)), 0, .42))
for r in PLACED['louvre_pair'] if 'louvre_pair' in PLACED else []:
    if r[2] > 1 and RNG.random() < .5: P['ac_split'].append(at(r, 0, 0, .42))
P['down_pipe'] += [at(r, 1.45, 0, 0, sz=r[6]) for r in PLACED['wall_dark']] + [at(r, -1.5, 0, 0, sz=r[6]) for r in PLACED['wall_blank'] if column(r, 'pipe') < .5]
for name, half in dict(wall_blank=1.8, wall_dark=1.8, window_pair=1.8, window_ribbon=3.6, window_strip=.9, window_balcony=3.6).items(): P['plinth'] += [at(r, 0, 0, 0, sx=round(r[4] * half / 1.8, 4), sz=dict(window_strip=.42, window_balcony=.31).get(name, 1)) for r in PLACED[name] if r[2] == 0]
P['plinth_round'] = [[*r[:3], 0, 1, 1, 1] for r in PLACED['round_tower'] if r[2] == 0]; P['entrance_doors'] = [[*r[:6], 1] for r in PLACED['entrance']]; P['shop_doors'] = [[*r[:4], r[4], 1, 1] for r in PLACED['ground_glazing']]


def inside(x, y, o): return sum((a[1] > y) != (b[1] > y) and x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0] for a, b in zip(o, o[1:] + o[:1])) % 2 == 1
def edge(x, y, o):
    d = 1e9
    for a, b in zip(o, o[1:] + o[:1]): dx, dy = b[0] - a[0], b[1] - a[1]; t = max(0, min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy or 1))); d = min(d, math.hypot(x - a[0] - t * dx, y - a[1] - t * dy))
    return d


ROUND = [b for b in V9['buildings'] if b['id'].endswith('-drum')]; TOWERS = [r for r in PLACED['round_tower'] if r[2] == 0]; SIZE = dict(roof_pack=3.3, roof_tank=1.2, roof_pipes=3.2, roof_tray=3.2, roof_vent=.4, roof_hatch=1.1, roof_dish=.9)
for b in V9['buildings']:
    o = b['outline']; units = [r for r in PLACED['roof_unit'] if inside(r[0], r[1], o) and not b['id'].endswith('-drum') and 0 <= b['top_m'] - r[2] < 1.6]
    if not units: continue
    top = units[0][2]; full = [(r[0], r[1], 1.6) for r in units]; area = abs(sum(p[0] * q[1] - q[0] * p[1] for p, q in zip(o, o[1:] + o[:1]))) / 2; long = max(zip(o, o[1:] + o[:1]), key=lambda e: math.dist(*e)); yaw = math.degrees(math.atan2(long[1][1] - long[0][1], long[1][0] - long[0][0])); xs, ys = [p[0] for p in o], [p[1] for p in o]
    def spot(size, near=None):
        for _ in range(400):
            x, y = (RNG.uniform(min(xs), max(xs)), RNG.uniform(min(ys), max(ys))) if near is None else (near[0] + RNG.uniform(-4, 4), near[1] + RNG.uniform(-4, 4))
            if inside(x, y, o) and edge(x, y, o) > size + .5 and all(not inside(x, y, h) and edge(x, y, h) > size + .5 for h in b.get('holes', [])) and all(not inside(x, y, d['outline']) and edge(x, y, d['outline']) > size + .3 for d in ROUND) and all(math.dist((x, y), t[:2]) > size + 2.6 for t in TOWERS) and all(math.dist((x, y), f[:2]) > size + f[2] + .15 for f in full): full.append((x, y, size)); return x, y
    def put(name, count, group=1, turns=(0, 90, 180, 270)):
        for _ in range(max(1, round(count))):
            first = None
            for _ in range(group):
                p = spot(SIZE[name], first)
                if p: first = first or p; P[name].append([round(p[0], 3), round(p[1], 3), top, round(yaw + RNG.choice(turns), 3), 1, 1, 1])
    def free(x, y): return inside(x, y, o) and edge(x, y, o) > 1.3 and all(not inside(x, y, h) and edge(x, y, h) > 1 for h in b.get('holes', [])) and all(not inside(x, y, d['outline']) and edge(x, y, d['outline']) > .8 for d in ROUND) and all(math.dist((x, y), t[:2]) > 3 for t in TOWERS) and all(math.dist((x, y), f[:2]) > f[2] + .5 for f in full)
    def run(name, count):        # lengths of 6 m laid end to end, along or across the building
        for _ in range(max(1, round(count))):
            best = []
            for _ in range(60):
                x, y, w = RNG.uniform(min(xs), max(xs)), RNG.uniform(min(ys), max(ys)), yaw + RNG.choice((0, 0, 90)); c, s = math.cos(math.radians(w)), math.sin(math.radians(w)); line = []
                while len(line) < 6 and all(free(x + c * k, y + s * k) for k in (-3, -2, -1, 0, 1, 2, 3)): line.append((x, y, w)); x += 6 * c; y += 6 * s
                if len(line) > len(best): best = line
            for x, y, w in best: P[name].append([round(x, 3), round(y, 3), top, round(w, 3), 1, 1, 1]); c, s = math.cos(math.radians(w)), math.sin(math.radians(w)); full.extend((x + c * k, y + s * k, .5) for k in (-3, -2, -1, 0, 1, 2, 3))
    put('roof_pack', area / 420); put('roof_tank', area / 1300, 3); put('roof_hatch', 1); run('roof_pipes', area / 1100); run('roof_tray', area / 1900); put('roof_vent', area / 130); put('roof_dish', area / 1000, 2, (150 - yaw, 158 - yaw, 143 - yaw))
    for _ in range(round(area / 260)): x, y = RNG.uniform(min(xs), max(xs)), RNG.uniform(min(ys), max(ys)); inside(x, y, o) and edge(x, y, o) > 2.5 and not any(inside(x, y, h) for h in b.get('holes', [])) and doc['stains'].append([round(x, 2), round(y, 2), top, RNG.randrange(360), round(RNG.uniform(2, 5), 2), round(RNG.uniform(1.5, 3.5), 2), round(RNG.uniform(.35, .8), 2)])
doc['placements'] = P; (OUT / 'fittings.json').write_text(json.dumps(doc) + '\n', encoding='utf8'); print({k: len(v) for k, v in P.items()}, 'stains', len(doc['stains']), 'triangles', sum(doc['meshes'][k]['triangles'] * len(v) for k, v in P.items()))

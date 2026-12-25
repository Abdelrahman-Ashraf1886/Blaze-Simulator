"""Make the vehicles, bags and birds of step 14 from code only.

    python unreal-renderer/campus_v9/make_life.py            (numpy, a second)

Writes life/ for build_life.py and build_people.py:
bus_*_body, bus_wheel     the kit's coaches with their wheels apart, so the wheels can turn
car_sedan, car_hatch, car_suv   three rounder cars inside the V9 collision box of the kit's car (4.4 x 1.76 x 1.45 m, mirrors stand out)
backpack, bird            a bag for some students, and a bird whose wings flap in its material (uv.y runs from the body to the wing tip)
"""
import json, math, sys
from pathlib import Path
from random import Random
import numpy as np
import gltf
HERE = Path(__file__).resolve().parent; ROOT = HERE.parents[1]; OUT = HERE / 'life'; OUT.mkdir(exist_ok=True); sys.path.insert(0, str(ROOT / 'scripts/alamein/world/v9/kit')); sys.dont_write_bytecode = True
import kit as K
LAYOUT = json.loads((HERE / 'layout.json').read_text(encoding='utf8')); doc = dict(meshes={}, placements={}, birds=[])


def save(name, m, label='life'):
    """A kit mesh as GLB: smooth faces share normals, flat faces do not."""
    parts = {}; v = np.array(m.v, float)
    def normal(f): p = v[list(f)]; n = np.cross(p[2] - p[0], p[3 if len(f) > 3 else 1] - p[1]) if len(f) > 3 else np.cross(p[1] - p[0], p[2] - p[0]); return n / (np.linalg.norm(n) or 1)
    flat = [normal(f) for f in m.f]; soft = {}
    for f, n, s in zip(m.f, flat, m.smooth):
        if s: [soft.__setitem__(k, soft.get(k, 0) + n) for k in {tuple(np.round(v[i], 4)) for i in f}]
    for f, n, s, mat, uv in zip(m.f, flat, m.smooth, m.m, m.uv):
        p = parts.setdefault(mat, ([], [], [], [])); k = len(p[0]); p[0].extend(v[i] for i in f); p[1].extend((k, k + i, k + i + 1) for i in range(1, len(f) - 1)); q = [soft[tuple(np.round(v[i], 4))] if s else n for i in f]; p[2].extend(a / (np.linalg.norm(a) or 1) for a in q); p[3].extend((a, 1 - b) for a, b in uv) if uv else p[3].extend((v[i][0], v[i][1] + v[i][2]) for i in f)
    doc['meshes'][name] = gltf.write(OUT, name, {k: tuple(np.array(a) for a in p) for k, p in parts.items()}, label)


def arches(m, axles, half, r=.63, z=.5):
    """Open the sides round every axle, so a steered wheel does not sink into a painted arch: cells inside the circle go, a lip hides the edge."""
    n = K.Mesh()
    for f, mat, uv, smooth in zip(m.f, m.m, m.uv, m.smooth):
        p = [m.v[i] for i in f]; near = [x for x in axles if min(q[0] for q in p) < x + r + .1 and max(q[0] for q in p) > x - r - .1]; side = min(abs(q[1]) for q in p) > half - .13 and min(q[2] for q in p) < z + r and len({q[1] > 0 for q in p}) == 1
        if len(f) > 10 and side: continue                                 # the painted arch
        if not (near and side and len(f) == 4): n.add(mat, p, [tuple(range(len(f)))], smooth, [uv] if uv else None); continue
        long = max(q[0] for q in p) - min(q[0] for q in p); tall = max(q[2] for q in p) - min(q[2] for q in p); flat = abs(p[1][0] - p[0][0]) > abs(p[2][0] - p[1][0]); a, b = [max(1, math.ceil(c / .07)) for c in ((long, tall) if flat else (tall, long))]
        mix = lambda c, s, t: tuple((1 - t) * ((1 - s) * c[0][k] + s * c[1][k]) + t * ((1 - s) * c[3][k] + s * c[2][k]) for k in range(len(c[0])))
        for i in range(a):
            for j in range(b):
                c = [(i / a, j / b), ((i + 1) / a, j / b), ((i + 1) / a, (j + 1) / b), (i / a, (j + 1) / b)]; q = [mix(p, *k) for k in c]; mid = [sum(k[d] for k in q) / 4 for d in (0, 2)]
                if all(math.hypot(mid[0] - x, mid[1] - z) > r for x in near): n.add(mat, q, [(0, 1, 2, 3)], smooth, [[mix(uv, *k) for k in c]] if uv else None)
    for x in axles:
        for s in (-1, 1):
            at = lambda t, rr, y: (x + rr * math.cos(t), s * y, z + rr * math.sin(t)); steps = [math.pi * (-.09 + 1.18 * i / 22) for i in range(23)]
            for t, u in zip(steps, steps[1:]):
                for q in ([at(t, r - .05, half + .008), at(u, r - .05, half + .008), at(u, r + .06, half + .008), at(t, r + .06, half + .008)], [at(t, r - .05, half + .008), at(t, r - .05, half - .55), at(u, r - .05, half - .55), at(u, r - .05, half + .008)]): n.add('dark', q if s < 0 else q[::-1], [(0, 1, 2, 3)]); n.add('dark', q[::-1] if s < 0 else q, [(0, 1, 2, 3)])
            back = [at(t, r - .04, half - .54) for t in steps]; n.add('dark', back, [tuple(range(len(back))), tuple(reversed(range(len(back))))])
    return n


KIT = K.kit()
for name in ('bus_academy', 'bus_white', 'bus_striped'): part = KIT[name]; save(f'{name}_body', arches(part.body, (3.55, -2.35), 1.25))
wheel = part.meshes['wheel_FL'][2]; save('bus_wheel', wheel); doc['wheels'] = dict(radius=part.wheel_radius, at=[list(p) for k, (p, _, _) in part.meshes.items() if k.startswith('wheel')], base=round(abs(part.meshes['wheel_FL'][0][0] - part.meshes['wheel_RL'][0][0]), 3))
K.MATERIALS.update(paint=('ffffff', .25, 0), chrome=('c8ccd0', .2, .9), glass_car=('14202a', .08, 0), bag=('2a3038', .9, 0), lens=('e4e6e2', .12, 0), feather=('8a8d92', .8, 0))


def car(name, top, belt, plan, cabin, roof_in, pillars, wheels, boot):
    """Skin over cross-sections. top, belt, plan: (x, height or half width) lines from tail to nose. cabin: x of rear glass foot, roof back, roof front, windscreen foot."""
    m = K.Mesh(); f = lambda line, x: float(np.interp(x, *zip(*line))); back, r0, r1, front = cabin
    xs = sorted({*np.linspace(-2.2, 2.2, 45).round(3), *cabin, *[p + s for p in pillars for s in (-.04, .04)]}); xs = [x for i, x in enumerate(xs) if i == 0 or x - xs[i - 1] > .012 or x in cabin]
    ease = lambda line, x: sum(f(line, min(2.2, max(-2.2, x + d))) for d in (-.09, -.045, 0, .045, .09)) / 5
    def ring(x):
        w, b, t = ease(plan, x), ease(belt, x), max(ease(top, x), ease(belt, x) + .015); g = min(1, max(0, (t - b) / .42)); side = w - .035 - (roof_in * g if t - b > .02 else .06); tuck = .05 + .1 * max(0, abs(x) - 1.75)
        return [(w - tuck, .2 + .12 * max(0, abs(x) - 1.8)), (w - .012, .34), (w, .52), (w - .01, b - .14), (w - .035, b), (side + (w - .035 - side) * .5, b + (t - .07 * g - b) * .5), (side, t - .07 * g), (side - .09, t - .012 * g), (side * .5, t + .012), (0, t + .02)]
    R = [ring(x) for x in xs]
    for a, b, x0, x1 in zip(R, R[1:], xs, xs[1:]):
        x = (x0 + x1) / 2; post = any(abs(x - p) < .041 for p in pillars) or x < back + .06 or x > front - .05
        for j in range(9):
            tall = min(a[6][1] - a[4][1], b[6][1] - b[4][1]) > .1; mat = 'paint'
            if j == 0: mat = 'dark'
            elif j in (4, 5) and back < x < front and tall and not post: mat = 'glass_car'
            elif j in (7, 8) and (r1 < x < front - .03 or back + .05 < x < r0): mat = 'glass_car'
            for s in (1, -1): q = [(x0, s * a[j][0], a[j][1]), (x1, s * b[j][0], b[j][1]), (x1, s * b[j + 1][0], b[j + 1][1]), (x0, s * a[j + 1][0], a[j + 1][1])]; m.add(mat, q[::-1] if s > 0 else q, [(0, 1, 2, 3)], True)
    for r, x, s in ((R[0], xs[0], -1), (R[-1], xs[-1], 1)): q = [(x, a, b) for a, b in r] + [(x, -a, b) for a, b in reversed(r[:-1])]; m.add('paint', q, [tuple(range(len(q))) if s > 0 else tuple(reversed(range(len(q))))])
    m.box('dark', -1.95, 1.95, -.7, .7, .17, .26, 'Z'); nose, tail = R[-1], R[0]
    for s in (-1, 1):
        w1, w0 = f(plan, 2.14), f(plan, -2.14); z1, z0 = f(belt, 2.1), f(belt, -2.1); m.box('lens', 2.02, 2.215, s * (w1 - .17) - .15, s * (w1 - .17) + .13, z1 - .15, z1 - .04, 'x'); m.box('red', -2.215, -2.0, s * (w0 - .13) - .13, s * (w0 - .13) + .11, z0 - .2, z0 - .06, 'X'); m.box('amber', 2.0, 2.21, s * (w1 - .1) - .05, s * (w1 - .1) + .05, .42, .47, 'x')
        m.box('paint', front - .42, front - .24, s * .98 - .085, s * .98 + .085, f(belt, front) + .01, f(belt, front) + .15); m.box('dark', front - .43, front - .42, s * .98 - .07, s * .98 + .07, f(belt, front) + .025, f(belt, front) + .135); m.box('dark', front - .36, front - .3, *sorted((s * .84, s * .92)), f(belt, front) + .02, f(belt, front) + .06)
        for x in pillars[:2]: y = f(plan, x + .25); m.box('chrome', x + .1, x + .26, *sorted((s * (y - .02), s * (y + .012))), f(belt, x) - .1, f(belt, x) - .07)
        for x in pillars[:1]: y = f(plan, x); m.box('dark', x - .004, x + .004, *sorted((s * (y - .03), s * (y + .002))), .36, f(belt, x) - .02)
        for x in wheels:
            y = f(plan, x) + .004; arc = [(x + .39 * math.cos(math.pi * i / 16), s * y, .33 + .39 * math.sin(math.pi * i / 16)) for i in range(17)] + [(x - .39, s * y, .2), (x + .39, s * y, .2)]; m.add('dark', arc, [tuple(range(19)) if s < 0 else tuple(reversed(range(19)))])
            m.tube('rubber', (x, s * (y - .2), .32), (x, s * (y + .015), .32), .32, n=20); m.tube('silver', (x, s * (y + .01), .32), (x, s * (y + .02), .32), .215, .2, 18); m.tube('dark', (x, s * (y + .018), .32), (x, s * (y + .021), .32), .165, n=16)
            for k in range(5): t = math.tau * k / 5 + .3; m.tube('silver', (x, s * (y + .024), .32), (x + .19 * math.cos(t), s * (y + .022), .32 + .19 * math.sin(t)), .024, .018, 5)
    m.box('dark', 2.17, 2.215, -.42, .42, .4, .56, 'x'); m.box('white', 2.21, 2.222, -.2, .2, .3, .4, 'x'); m.box('white', -2.222, -2.2, -.2, .2, boot, boot + .1, 'X'); m.box('dark', -2.21, -2.1, -.7, .7, .3, .4, 'X'); save(name, m)


# plan narrows at both ends; one V9 box holds all three
PLAN = [(-2.2, .7), (-2.08, .8), (-1.7, .862), (-.8, .88), (.8, .88), (1.6, .86), (2.0, .79), (2.2, .64)]
car('car_sedan', [(-2.2, .78), (-2.1, .95), (-1.55, .99), (-.85, 1.38), (-.2, 1.43), (.35, 1.39), (1.12, .95), (1.7, .84), (2.05, .72), (2.2, .56)], [(-2.2, .76), (-2.1, .93), (-1.4, .95), (.9, .91), (1.7, .82), (2.05, .7), (2.2, .54)], PLAN, (-1.55, -.85, .3, 1.12), .2, (-.95, -.05), (1.36, -1.3), .62)
car('car_hatch', [(-2.2, .9), (-2.1, 1.0), (-1.72, 1.36), (-1.2, 1.42), (-.2, 1.44), (.45, 1.39), (1.22, .97), (1.75, .86), (2.05, .74), (2.2, .58)], [(-2.2, .88), (-2.05, .96), (1.0, .92), (1.75, .84), (2.05, .72), (2.2, .56)], PLAN, (-2.08, -1.7, .4, 1.22), .17, (-1.1, -.1), (1.36, -1.34), .6)
car('car_suv', [(-2.2, .98), (-2.12, 1.06), (-1.86, 1.4), (-1.4, 1.45), (0, 1.46), (.62, 1.42), (1.2, 1.05), (1.8, .97), (2.08, .88), (2.2, .7)], [(-2.2, .96), (-2.1, 1.0), (1.0, .99), (1.8, .95), (2.08, .86), (2.2, .68)], [(x, w if abs(x) < 1.7 else w + .02) for x, w in PLAN], (-2.1, -1.84, .58, 1.2), .13, (-1.15, -.12), (1.36, -1.34), .55)
r = Random(4); rows = {k: [] for k in ('car_sedan', 'car_hatch', 'car_suv')}
for row in LAYOUT['placements']['car']: rows[r.choice(('car_sedan',) * 5 + ('car_hatch',) * 3 + ('car_suv',) * 3)].append(row)
doc['placements'] = rows

m = K.Mesh(); m.loft('bag', [[(x * w, y * d - .02, z) for x, y in ((-1, -.5), (-.8, -.95), (.8, -.95), (1, -.5), (1, .3), (-1, .3))][::1] for z, w, d in ((-.2, .12, .1), (-.17, .145, .15), (.08, .14, .15), (.17, .11, .11), (.2, .06, .06))]); m.box('bag', -.1, .1, -.18, -.13, -.15, 0); save('backpack', m)
m = K.Mesh(); body = [(-.16, .008, 0), (-.08, .03, .005), (.02, .042, .005), (.1, .03, .01), (.14, .022, .015), (.18, .004, .01)]; m.loft('feather', [[(x, w * math.cos(math.tau * i / 6), z + w * .8 * math.sin(math.tau * i / 6)) for i in range(6)] for x, w, z in body]); m.uv = [[(0, 1)] * len(f) for f in m.f]
for s in (1, -1):
    line = [(0, .07, -.05), (.17, .075, -.06), (.36, .01, -.07)]
    for (y0, a0, b0), (y1, a1, b1) in zip(line, line[1:]):
        q = [(a0, s * y0, .012), (b0, s * y0, .012), (b1, s * y1, .012), (a1, s * y1, .012)]; t = [(0, 1 - y0 / .36), (0, 1 - y0 / .36), (0, 1 - y1 / .36), (0, 1 - y1 / .36)]; [m.add('feather', p, [(0, 1, 2, 3)], uv=[u]) for p, u in ((q, t), (q[::-1], t[::-1]))]
m.add('feather', [(-.14, .012, .003), (-.14, -.012, .003), (-.24, -.045, .003), (-.24, .045, .003)], [(0, 1, 2, 3), (3, 2, 1, 0)], uv=[[(0, 1)] * 4] * 2); save('bird', m)
for x, y, z, n in ((168, 45, 21, 26), (290, 85, 17, 16), (352, 160, 30, 14)): doc['birds'] += [[round(r.gauss(x, 4), 2), round(r.gauss(y, 4), 2), round(z + r.uniform(-3, 4), 2), 0, 1, 1, 1] for _ in range(n)]        # round the mosque, over the garden, above the AI building
(OUT / 'life.json').write_text(json.dumps(doc) + '\n', encoding='utf8'); print(doc['wheels'], {k: len(v) for k, v in rows.items()}, len(doc['birds']), 'birds')

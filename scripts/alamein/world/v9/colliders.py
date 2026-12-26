"""Solid shapes of the V9 campus for the flight engine, from the same files that place what you see.

    python3 -B scripts/alamein/world/v9/colliders.py            # rewrites src/domain/campus-v9-colliders.json

Boxes and cylinders in metres (east, north, up). Buildings come from campus_v9.json and follow kit/campus_kit.py: closed blocks are solid, unfinished ones are
slabs and columns to fly between, gate roofs stand on columns, main doors are recessed. Everything else is the kit's own collision at its place in layout.json.
Kerbs in one line are joined into one box. The engine's ground is flat, so whatever stands on a road or plaza is lowered from up to 12 cm to 0, here and in CampusV9Scene.tsx.
"""
import json, math
from pathlib import Path
ROOT = Path(__file__).resolve().parents[4]; OUT = ROOT / 'src/domain/campus-v9-colliders.json'
read = lambda p: json.loads((ROOT / p).read_text(encoding='utf8'))
CAMPUS, LAYOUT, KIT = read('scripts/alamein/world/v9/campus_v9.json'), read('unreal-renderer/campus_v9/layout.json'), read('scripts/alamein/world/v9/kit/kit.json')['parts']
KERB = [b - a for a, b in zip(LAYOUT['meshes']['kerb']['min'], LAYOUT['meshes']['kerb']['max'])]
STOREY = 4.2; SKIN = .3; ON_GROUND = .35
FRONT = 'A1', 'A2', 'A4', 'AI', 'LOG', 'B1', 'S1', 'S2', 'S2-front'; BARE = 'W1', 'W2', 'S3', 'S4', 'D1', 'D4'; GATES = 'G', 'G2', 'GN'
PLACED = {'campus_wall': 'wall', 'car': 'vehicle', 'minibus': 'vehicle', 'bus_white': 'vehicle', 'bus_academy': 'vehicle', 'bus_striped': 'vehicle', 'street_light': 'post', 'casuarina': 'tree',
          'fan_palm_low': 'tree', 'fan_palm_tall': 'tree', 'shrub': 'tree', 'planter': 'tree', 'cafe_set': 'furniture', 'roof_unit': 'roof', 'frame_bay': 'frame', 'round_tower': 'building', 'round_tower_cap': 'building'}
rows = []


def put(name, kind, center, yaw=0, size=None, radius=None, height=None):
    r = lambda v: round(v, 4); rows.append(dict(id=f'v9-{name}-{len(rows)}', kind=kind, center=[r(v) for v in center], **(dict(type='box', size=[r(v) for v in size], yaw=round(yaw, 6)) if size else dict(type='cylinder', radius=r(radius), height=r(height)))))


def ccw(o): return o if sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(o, o[1:] + o[:1])) > 0 else o[::-1]
def centre(o): return sum(p[0] for p in o) / len(o), sum(p[1] for p in o) / len(o)
def edges(o): return list(zip(o, o[1:] + o[:1]))
def inside(p, o):
    hit = False
    for a, b in edges(o):
        if (a[1] > p[1]) != (b[1] > p[1]) and p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]: hit = not hit
    return hit


def rim(name, kind, loops, z0, z1, thick=SKIN):
    """Boxes along the inner side of every edge, so the outer face is exact."""
    for i, l in enumerate(loops):
        l = ccw(l) if i == 0 else ccw(l)[::-1]
        for a, b in edges(l):
            n = math.dist(a, b)
            if n < .05: continue
            u = ((b[0] - a[0]) / n, (b[1] - a[1]) / n); put(name, kind, ((a[0] + b[0]) / 2 - u[1] * thick / 2, (a[1] + b[1]) / 2 + u[0] * thick / 2, (z0 + z1) / 2), math.atan2(u[1], u[0]), (n, thick, z1 - z0))


def solid(name, kind, outline, holes, z0, z1):
    """An upright prism: exact faces from rim(), filled with boxes that stay inside the shape and leave no gap wider than the rim."""
    loops = [outline, *holes]; rim(name, kind, loops, z0, z1); a, b = max(edges(outline), key=lambda e: math.dist(*e)); yaw = math.atan2(b[1] - a[1], b[0] - a[0]); c, s = math.cos(yaw), math.sin(yaw)
    turned = [[(p[0] * c + p[1] * s, -p[0] * s + p[1] * c) for p in l] for l in loops]; ys = [p[1] for l in turned for p in l]; stops = sorted({round(y, 6) for y in ys}); cuts = []
    for y0, y1 in zip(stops, stops[1:]):
        if y1 - y0 < .01: continue          # corners almost level with each other: the rim covers the sliver
        n = max(1, math.ceil((y1 - y0) / .25)); cuts += [(y0 + (y1 - y0) * i / n, y0 + (y1 - y0) * (i + 1) / n) for i in range(n)]
    def spans(y0, y1):
        """Stretches inside the shape across the whole thin strip."""
        e = []; m = (y0 + y1) / 2
        for l in turned:
            for p, q in edges(l):
                if min(p[1], q[1]) <= m < max(p[1], q[1]): x = lambda y: p[0] + (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1]); e.append((x(m), min(x(y0), x(y1)), max(x(y0), x(y1))))
        e.sort(); return [(e[i][2], e[i + 1][1]) for i in range(0, len(e) - 1, 2) if e[i + 1][1] - e[i][2] > .02]
    run = None
    def flush():
        for x0, x1 in run[2]: u, v = (x0 + x1) / 2, (run[0] + run[1]) / 2; put(name, kind, (u * c - v * s, u * s + v * c, (z0 + z1) / 2), yaw, (x1 - x0, run[1] - run[0], z1 - z0))
    for y0, y1 in cuts:          # join strips while the joined box is short of the true edge by less than the rim
        now = spans(y0, y1)
        if run and len(now) == len(run[2]):
            both = [(max(a[0], b[0]), min(a[1], b[1])) for a, b in zip(now, run[2])]; seen = run[3] + [now]
            if all(j[0] - s_[i][0] < SKIN * .9 and s_[i][1] - j[1] < SKIN * .9 for s_ in seen for i, j in enumerate(both)): run = (run[0], y1, both, seen); continue
        if run: flush()
        run = (y0, y1, now, [now])
    flush()


def notched(b, depth=3.0):
    """Outline with the recess of the main door cut out, and the height of the recess."""
    o = [tuple(p) for p in ccw(b['outline'])]
    for x, y, _, yaw, sx, _, sz in LAYOUT['placements']['entrance']:
        t = math.radians(yaw); u = (math.cos(t), math.sin(t)); n = (-u[1], u[0])
        for i, (a, c) in enumerate(edges(o)):
            along = (x - a[0]) * u[0] + (y - a[1]) * u[1]; off = (x - a[0]) * n[0] + (y - a[1]) * n[1]
            if abs(off) < .1 and 0 < along < math.dist(a, c) and abs(math.remainder(math.atan2(c[1] - a[1], c[0] - a[0]) - t, math.tau)) < .02:
                w = 4.8 * sx; at = lambda s, d: (x + u[0] * s + n[0] * d, y + u[1] * s + n[1] * d); return [*o[:i + 1], at(-w, 0), at(-w, depth), at(w, depth), at(w, 0), *o[i + 1:]], 2.95 * sz
    return None, 0


def building(b):
    k, o, holes, top = b['id'], [tuple(p) for p in ccw(b['outline'])], b['holes'], b['top_m']; c = centre(o)
    if k.endswith('-drum'):
        R = sum(math.dist(c, p) for p in o) / len(o); roof = top - .4; n = max(1, round(roof / STOREY))
        if b['state'] != 'unfinished':
            put(k, 'building', (*c, roof / 2), radius=R, height=roof); w = math.tau * R / 24
            for i in range(24): t = math.tau * (i + .5) / 24; put(k, 'building', (c[0] + (R - .125) * math.cos(t), c[1] + (R - .125) * math.sin(t), top - .05), t, (.25, w, .7))
            return
        others = [x['outline'] for x in CAMPUS['buildings'] if x['id'] != k and x['top_m'] > top - 4 and x['base_m'] < 3]
        for i in range(1, n + 1): put(k, 'building', (*c, min(roof - .35, i * roof / n) + .175), radius=R, height=.35)
        for i in range(0, 24, 3):
            t = math.tau * i / 24
            if not any(inside((c[0] + (R + .5) * math.cos(t), c[1] + (R + .5) * math.sin(t)), q) for q in others): put(k, 'building', (c[0] + (R - .5) * math.cos(t), c[1] + (R - .5) * math.sin(t), (roof - .3) / 2), radius=.25, height=roof - .3)
    elif k in FRONT:
        door, high = notched(b)
        if door: solid(k, 'building', door, holes, 0, high)
        solid(k, 'building', o, holes, high, top - .9); rim(k, 'building', [o], top - .9, top)
    elif k in BARE:
        n = max(1, round(top / STOREY)); h = top / n
        for f in range(1, n + 1): solid(k, 'building', o, holes, f * h - .25, f * h)
        core = [(c[0] + (p[0] - c[0]) * .62, c[1] + (p[1] - c[1]) * .62) for p in o]
        if not holes and len(o) < 8 and all(inside(p, o) for p in core): solid(k, 'building', core, [], 0, (n - 1) * h + 1 if n > 1 else h)
    else:
        solid(k, 'building', o, holes, b['base_m'], top)
        if k in GATES:
            for p, q in edges(b['outline']):
                r = max(1, round(math.dist(p, q) / 9))
                for j in range(r): put(k, 'building', (*((p[i] + (q[i] - p[i]) * j / r) * .93 + c[i] * .07 for i in (0, 1)), b['base_m'] / 2), radius=.35, height=b['base_m'])
        if k == 'M':
            put('dome', 'building', (*c, top + .8), radius=4.2, height=1.6)
            for i in range(5): z = 4.4 * i / 5; put('dome', 'building', (*c, top + 1.5 + z + .44), radius=4.1 * math.sqrt(1 - (z / 4.4) ** 2), height=.88)
            put('dome', 'building', (*c, top + 6.6), radius=.09, height=1.6)


def main():
    for b in CAMPUS['buildings']: building(b)
    for name, kind in PLACED.items():
        for x, y, z, yaw, sx, sy, sz in LAYOUT['placements'].get(name, []):
            t = math.radians(yaw); z = 0 if z < ON_GROUND else z
            for q in KIT[name]['collision']:
                u, v, w = q['center'][0] * sx, q['center'][1] * sy, q['center'][2] * sz; at = (x + u * math.cos(t) - v * math.sin(t), y + u * math.sin(t) + v * math.cos(t), z + w)
                if q['type'] == 'box': put(name, kind, at, t, (q['size'][0] * sx, q['size'][1] * sy, q['size'][2] * sz))
                else: put(name, kind, at, radius=q['radius'] * max(sx, sy), height=q['height'] * sz)
    run = []            # neighbours on one straight line: [x, y, yaw, length]
    for x, y, _, yaw, sx, *_ in LAYOUT['placements']['kerb']:
        t, n = math.radians(yaw), KERB[0] * sx; u = (math.cos(t), math.sin(t))
        if run:
            a = run[-1]; d = (x - a[0], y - a[1]); far = d[0] * u[0] + d[1] * u[1]
            if abs(yaw - a[2]) < .01 and abs(d[1] * u[0] - d[0] * u[1]) < .02 and abs(abs(far) - (a[3] + n) / 2) < .15:
                s = math.copysign(1, far); lo, hi = -s * a[3] / 2, far + s * n / 2; run[-1] = [a[0] + u[0] * (lo + hi) / 2, a[1] + u[1] * (lo + hi) / 2, yaw, abs(hi - lo)]; continue
        run.append([x, y, yaw, n])
    for x, y, yaw, n in run: put('kerb', 'kerb', (x, y, KERB[2] / 2), math.radians(yaw), (n, *KERB[1:]))
    return rows


if __name__ == '__main__': OUT.write_text('[\n' + ',\n'.join(json.dumps(r, separators=(',', ':')) for r in main()) + '\n]\n', encoding='utf8', newline='\n'); print(len(rows), 'shapes', OUT.stat().st_size // 1024, 'KB')

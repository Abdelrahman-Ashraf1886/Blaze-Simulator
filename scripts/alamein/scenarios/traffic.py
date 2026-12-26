"""Seeded campus traffic for dynamic obstacle avoidance: academy buses and students on the V8 or the V9 flight map.

All movers share one repeating cycle, so checking a single cycle covers a flight of any length.
Each candidate is kept only if it stays clear of the walls and of every mover already placed, all cycle long.

    python3 -B scripts/alamein/scenarios/traffic.py            # rewrites src/domain/campus-traffic.json
    python3 -B scripts/alamein/scenarios/traffic.py --world v9 # rewrites src/domain/campus-traffic-v9.json, after colliders.py
    python3 -B scripts/alamein/scenarios/traffic.py --plot traffic.png
"""
import argparse, hashlib, json, math
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
COLLIDERS = ROOT / 'src/domain/alamein-colliders.json'
V9 = ROOT / 'scripts/alamein/world/v9/campus_v9.json'
OUT = ROOT / 'src/domain/campus-traffic.json'
CYCLE_S = 280
DT = .1
# Academy coach: 11.95 m x 2.5 m x 2.91 m, as the parked coaches in V8.
BUS = (5.975, 1.25, 1.455)
BUS_Z = 1.775
SPAWN = (437.76407, 99.96612)
# V8 plan units to metres: 1.28 m a unit, plan top 31 degrees east of north, as in V8 build.py.
ROT = math.radians(31)
def plan(x, y):
    u, v = (x - 410) * 1.28, (y - 625) * 1.28
    return u * math.cos(ROT) - v * math.sin(ROT), -u * math.sin(ROT) - v * math.cos(ROT)
# The loop road around the teaching buildings, in V8 plan units.
LOOP = [(436, 377), (448, 359), (461, 351), (647, 351), (663, 364), (668, 382), (668, 500), (658, 518), (456, 518), (436, 506)]
ROUTE = [plan(*p) for p in LOOP]
LANE = 1.7          # metres right of the centre line: Egypt drives on the right
CRUISE, CORNER = 6.0, 2.5
STOPS = {'medicine': plan(436, 440), 'engineering': plan(668, 395)}

# Where students walk, east and north in metres.
ZONES = {
    'garden': [(274, 184), (292, 158), (333, 132), (300, 62), (228, 72), (218, 98), (238, 112), (272, 176)],
    'engineering': [(437, 118), (452, 126), (462, 118), (440, 78), (424, 84), (428, 98)],
    'mosque': [(205, 36), (252, 6), (240, -4), (212, 24), (190, 34)],
}
# (one side, other side) of a road
CROSSINGS = [((220, 44), (209, 24)), ((259, 20), (247, 1)), ((449, 104), (466, 95)), ((443, 90), (459, 82))]
LEVELS = {
    'quiet': dict(seed=11, buses=[(1, 0.)], students=10, crossers=2, near=3),
    'busy': dict(seed=23, buses=[(1, 0.), (1, .5), (-1, .2), (-1, .7)], students=44, crossers=8, near=10),
    'crossing': dict(seed=37, buses=[(1, .55)], students=14, crossers=4, near=10),
}


def use_v9():
    """V9 moved the west road and planted palms along the roads, so its buses and crossings differ. Metres, east and north."""
    global COLLIDERS, OUT, ROUTE, CROSSINGS
    COLLIDERS, OUT = ROOT / 'src/domain/campus-v9-colliders.json', ROOT / 'src/domain/campus-traffic-v9.json'
    west = [(98, 99.2), (195.5, 266.2)]             # middle of inner-west, from inner-cross to inner-north
    ROUTE = [west[0], west[1], (228, 268), *ROUTE[3:9]]
    CROSSINGS = [((204, 52.7), (193, 32.7)), ((239.8, 33.2), (228.8, 13.2)), *CROSSINGS[2:]]


class Walls:
    """Distance to the nearest obstacle a person or a bus could touch."""
    def __init__(self):
        self.boxes, self.rounds = [], []
        for o in json.loads(COLLIDERS.read_text()):
            x, y, z = o['center']
            if o.get('kind') == 'kerb': continue        # people step over it and buses clear it
            h = (o['size'][2] if o['type'] == 'box' else o['height']) / 2
            if z - h > 3.3 or z + h < .15: continue
            if o['type'] == 'box': self.boxes.append((x, y, o['size'][0] / 2, o['size'][1] / 2, o['yaw']))
            else: self.rounds.append((x, y, o['radius']))
        self.boxes, self.rounds = np.array(self.boxes), np.array(self.rounds)
        self.planted = 'v9' in COLLIDERS.name
        if self.planted:                # only what is near the traffic, to keep the search quick
            near = np.array([*rounded(ROUTE, 15., 4.), *[p for z in ZONES.values() for a, b in zip(z, z[1:] + z[:1]) for p in np.linspace(a, b, 12)], *[p for z in ZONES.values() for p in [np.mean(z, 0)]]])
            keep = lambda a, r: a[np.linalg.norm(a[:, None, :2] - near[None], axis=2).min(1) - r < 60]
            self.boxes, self.rounds = keep(self.boxes, np.hypot(self.boxes[:, 2], self.boxes[:, 3])), keep(self.rounds, self.rounds[:, 2])
        # The newer map moves some buildings and adds a pool. Staying out of those too lets the same traffic run on both maps.
        v9 = json.loads(V9.read_text())
        self.areas = [np.array(a['outline'], float) for a in v9['buildings'] if a['base_m'] < 3] + [np.array(g['outline'], float) for g in v9['ground'] if g['kind'] == 'water']

    def gap(self, points):
        p = np.asarray(points, float).reshape(-1, 2)
        best = np.full(len(p), np.inf)
        for i in range(0, len(p), 4000):
            q = p[i:i + 4000]
            d = q[:, None] - self.boxes[None, :, :2]
            c, s = np.cos(self.boxes[:, 4]), np.sin(self.boxes[:, 4])
            u = np.abs(d[..., 0] * c + d[..., 1] * s) - self.boxes[:, 2]
            v = np.abs(-d[..., 0] * s + d[..., 1] * c) - self.boxes[:, 3]
            box = np.hypot(np.maximum(u, 0), np.maximum(v, 0)) + np.minimum(np.maximum(u, v), 0)
            r = np.linalg.norm(q[:, None] - self.rounds[None, :, :2], axis=2) - self.rounds[:, 2]
            best[i:i + 4000] = np.minimum(box.min(1), r.min(1))
        for a in self.areas:
            b = np.roll(a, -1, 0); e = b - a; near = np.all((p > a.min(0) - 2) & (p < a.max(0) + 2), axis=1)
            if not near.any(): continue
            q = p[near][:, None]; f = np.clip(((q - a) * e).sum(2) / (e * e).sum(1), 0, 1)
            d = np.linalg.norm(q - a - f[..., None] * e, axis=2).min(1)
            up = (a[:, 1] > q[..., 1]) != (b[:, 1] > q[..., 1])
            with np.errstate(divide='ignore', invalid='ignore'): right = q[..., 0] < e[:, 0] * (q[..., 1] - a[:, 1]) / e[:, 1] + a[:, 0]
            best[near] = np.minimum(best[near], np.where((up & right).sum(1) % 2, -d, d))
        return best


def inside(p, poly):
    hit = False
    for a, b in zip(poly, poly[1:] + poly[:1]):
        if (a[1] > p[1]) != (b[1] > p[1]) and p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]: hit = not hit
    return hit


def rounded(corners, radius, step=1.):
    """Closed centre line with circular corners, sampled about every `step` metres."""
    P = [np.array(p) for p in corners]; out = []
    for i, b in enumerate(P):
        a, c = P[i - 1], P[(i + 1) % len(P)]
        u, v = (a - b) / np.linalg.norm(a - b), (c - b) / np.linalg.norm(c - b)
        half = math.acos(np.clip(u @ v, -1, 1)) / 2
        cut = min(radius / math.tan(half), .45 * min(np.linalg.norm(a - b), np.linalg.norm(c - b)))
        s, e = b + u * cut, b + v * cut
        n = max(4, int(np.linalg.norm(e - s) / step) + 1)
        out += [(1 - t)**2 * s + 2 * t * (1 - t) * b + t * t * e for t in np.linspace(0, 1, n)]
    dense = []
    for a, b in zip(out, out[1:] + out[:1]):
        n = max(1, int(np.linalg.norm(b - a) / step))
        dense += [a + (b - a) * k / n for k in range(n)]
    return np.array(dense)


def bus_path(direction, phase):
    line = rounded(ROUTE, 15.)
    if direction < 0: line = line[::-1]
    ahead, back = np.roll(line, -1, 0), np.roll(line, 1, 0)
    t = ahead - back; t /= np.linalg.norm(t, axis=1)[:, None]
    lane = line + LANE * np.c_[t[:, 1], -t[:, 0]]
    seg = np.linalg.norm(np.roll(lane, -1, 0) - lane, axis=1)
    yaw = np.unwrap(np.arctan2(*(np.roll(lane, -1, 0) - lane).T[::-1]))
    turn = np.abs(np.diff(np.r_[yaw, yaw[-1]])) / seg
    speed = np.where(turn > .015, CORNER, CRUISE)
    for _ in range(3 * len(speed)):            # comfortable braking and pulling away, 0.6 m/s2
        limit = np.sqrt(np.minimum(np.roll(speed, 1), np.roll(speed, -1))**2 + 2 * .6 * seg)
        new = np.minimum(speed, limit)
        if np.allclose(new, speed): break
        speed = new
    go = seg / speed
    stops = {int(np.linalg.norm(lane - np.array(p), axis=1).argmin()): name for name, p in STOPS.items()}
    wait = (CYCLE_S - go.sum()) / len(stops)
    assert wait > 5, wait
    clock, rows = 0., []
    for i, (p, a) in enumerate(zip(lane, yaw)):
        rows.append((clock, *p, a))
        if i in stops:
            clock += wait; rows.append((clock, *p, a))
        clock += go[i]
    rows.append((CYCLE_S, *lane[0], yaw[0] + round((yaw[-1] - yaw[0]) / math.tau) * math.tau))
    return shift(np.array(rows), phase)


def shift(rows, phase):
    """Start the same cycle at another point of it."""
    t0 = phase % 1 * CYCLE_S
    if t0 == 0: return rows
    first = np.array([np.interp(t0, rows[:, 0], rows[:, k]) for k in range(rows.shape[1])])
    turn = rows[-1, 3] - rows[0, 3] if rows.shape[1] > 3 else 0
    tail, head = rows[rows[:, 0] > t0 + .05].copy(), rows[(rows[:, 0] < t0 - .05) & (rows[:, 0] > 0)].copy()
    tail[:, 0] -= t0; head[:, 0] += CYCLE_S - t0
    first[0] = 0; last = first.copy(); last[0] = CYCLE_S
    if rows.shape[1] > 3: head[:, 3] += turn; last[3] += turn
    return np.vstack([first, tail, head, last])


def thin(rows, tol=.02):
    """Drop points a straight, steady segment already covers."""
    keep, i = [0], 0
    while i < len(rows) - 1:
        j = i + 1
        while j + 1 < len(rows):
            k = np.arange(i + 1, j + 1); f = (rows[k, 0] - rows[i, 0]) / (rows[j + 1, 0] - rows[i, 0])
            if np.abs(rows[i, 1:] + f[:, None] * (rows[j + 1, 1:] - rows[i, 1:]) - rows[k, 1:]).max() > tol: break
            j += 1
        keep.append(j); i = j
    return rows[keep]


def quantise(rows):
    return np.c_[np.round(rows[:, 0] * 1000) / 1000, np.round(rows[:, 1:3], 3), np.round(rows[:, 3], 5)] if rows.shape[1] > 3 else np.c_[np.round(rows[:, 0] * 1000) / 1000, np.round(rows[:, 1:3], 3)]


CLOCK = np.arange(0, CYCLE_S, DT)
def sample(rows): return np.stack([np.interp(CLOCK, rows[:, 0], rows[:, k]) for k in range(1, rows.shape[1])], 1)


def bus_gap(bus, points):
    """Distance from points to the bus body at the same instant."""
    d = points - bus[:, :2]; c, s = np.cos(bus[:, 2]), np.sin(bus[:, 2])
    u = np.abs(d[:, 0] * c + d[:, 1] * s) - BUS[0]; v = np.abs(-d[:, 0] * s + d[:, 1] * c) - BUS[1]
    return np.hypot(np.maximum(u, 0), np.maximum(v, 0)) + np.minimum(np.maximum(u, v), 0)


def outline(bus):
    c, s = np.cos(bus[:, 2])[:, None], np.sin(bus[:, 2])[:, None]
    u = np.r_[np.linspace(-1, 1, 13), np.linspace(-1, 1, 13), -1, 1] * BUS[0]; v = np.r_[np.full(13, 1.), np.full(13, -1.), 0, 0] * BUS[1]
    return np.stack([bus[:, :1] + u * c - v * s, bus[:, 1:2] + u * s + v * c], 2)


class Crowd:
    def __init__(self, walls, seed):
        self.walls, self.rng, self.buses, self.people, self.rows = walls, np.random.default_rng(seed), [], [], []

    def clear(self, rows, radius):
        """A person keeps 0.35 m from walls, 0.25 m from people, 0.8 m from buses and 1.5 m from the launch point."""
        P = sample(rows)
        corners = [rows[i, 1:3] + (rows[i + 1, 1:3] - rows[i, 1:3]) * f for i in range(len(rows) - 1) for f in np.linspace(0, 1, 2 + int(np.linalg.norm(rows[i + 1, 1:3] - rows[i, 1:3]) / .4))]
        return (self.walls.gap(corners).min() > radius + .35 and np.linalg.norm(P - SPAWN, axis=1).min() > radius + 1.5
                and all(bus_gap(b, P).min() > radius + .8 for b in self.buses)
                and all(np.linalg.norm(P - q, axis=1).min() > radius + r + .25 for q, r in self.people))

    def fill(self, points, speed):
        """Walk the closed round trip at one speed. The time left over becomes pauses at the points."""
        P = np.array([*points, points[0]]); go = np.linalg.norm(np.diff(P, axis=0), axis=1) / speed
        left = CYCLE_S - go.sum()
        if left < 0: return None
        share = self.rng.dirichlet(np.full(len(points), .8)) * left
        rows, clock = [], 0.
        for p, g, w in zip(P, go, share):
            rows.append((clock, *p)); clock += w
            if w > .05: rows.append((clock, *p))
            clock += g
        rows.append((CYCLE_S, *P[-1]))
        return quantise(shift(np.array(rows), self.rng.random()))

    def spot(self, zone):
        poly = ZONES[zone]; lo, hi = np.min(poly, 0), np.max(poly, 0)
        while True:
            p = self.rng.uniform(lo, hi)
            if inside(p, poly) and self.walls.gap([p])[0] > .8: return p

    def wander(self, zone, hops):
        if self.walls.planted:          # trees everywhere: pick each next spot so that the way there is clear, and at the end the way back
            free = lambda a, b: self.walls.gap(a + (b - a) * np.linspace(0, 1, 2 + int(np.linalg.norm(b - a) / .3))[:, None]).min() > .66
            while True:
                pts = [self.spot(zone)]
                for _ in range(200):
                    if len(pts) == hops: break
                    q = self.spot(zone)
                    if free(pts[-1], q): pts.append(q)
                if len(pts) == hops and free(pts[-1], pts[0]): return pts
        return [self.spot(zone) for _ in range(hops)]

    def cross(self, k):
        a, b = map(np.array, CROSSINGS[k]); side = np.array([b[1] - a[1], a[0] - b[0]]) / np.linalg.norm(b - a)
        j = lambda: side * self.rng.uniform(-1.6, 1.6)
        trips = self.rng.integers(2, 5); pts = []
        for _ in range(trips): pts += [a + j(), b + j()]
        return pts

    def add(self, name, make, tries=4000):
        for _ in range(tries):
            radius, height, speed = self.rng.uniform(.22, .28), self.rng.uniform(1.55, 1.88), self.rng.uniform(.9, 1.55)
            rows = self.fill(make(), speed)
            if rows is not None and np.all(np.diff(rows[:, 0]) > 0) and self.clear(rows, radius):
                self.people.append((sample(rows), radius)); self.rows.append((name, rows, radius, height)); return
        raise RuntimeError(f'No room for {name}')


def level(walls, seed, buses, students, crossers, near):
    c = Crowd(walls, seed); movers = []
    for i, (direction, phase) in enumerate(buses):
        rows = quantise(thin(bus_path(direction, phase))); rows[-1, 1:3] = rows[0, 1:3]
        pose = sample(rows)
        gap = walls.gap(outline(pose[::3]).reshape(-1, 2)).min()
        assert gap > .3, f'bus {i} is {gap:.2f} m from a wall'
        for other in c.buses:
            assert min(bus_gap(other, outline(pose)[:, k]).min() for k in range(28)) > .5
        c.buses.append(pose)
        turn = rows[-1, 3] - rows[0, 3]
        path = [dict(timeMs=round(t * 1000), positionM=[x, y, BUS_Z], yawRad=round(math.remainder(a, math.tau), 5)) for t, x, y, a in rows]
        path[-1] = {**path[0], 'timeMs': CYCLE_S * 1000}
        movers.append(dict(id=f'bus-{i + 1}', type='box', halfExtents=list(BUS), friction=.65, restitution=.05, loop=True, path=path)); assert abs(turn % math.tau) < 1e-3 or abs(turn % math.tau - math.tau) < 1e-3
    for i in range(crossers): c.add(f'student-{i + 1}', lambda i=i: c.cross((i + (2 if near >= crossers else 0)) % len(CROSSINGS)))
    for i in range(crossers, students):
        zone = 'engineering' if i - crossers < near else ('garden', 'garden', 'garden', 'mosque')[i % 4]
        c.add(f'student-{i + 1}', lambda zone=zone: c.wander(zone, c.rng.integers(2, 7)))
    for name, rows, radius, height in c.rows:
        r, h = round(radius, 3), round(height, 2)
        path = [dict(timeMs=round(t * 1000), positionM=[round(x, 3), round(y, 3), round(h / 2, 3)], yawRad=0) for t, x, y in rows]
        path[-1] = {**path[0], 'timeMs': CYCLE_S * 1000}
        movers.append(dict(id=name, type='cylinder', radius=r, height=h, friction=.65, restitution=.05, loop=True, path=path))
    return movers


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument('--world', choices=['v8', 'v9'], default='v8'); a.add_argument('--out', type=Path); a.add_argument('--plot', type=Path); a.add_argument('--seed', type=int, help='added to each level seed, for unseen scenes')
    args = a.parse_args()
    if args.world == 'v9': use_v9()
    args.out = args.out or OUT; walls = Walls()
    levels = {k: level(walls, **{**v, 'seed': v['seed'] + (args.seed or 0)}) for k, v in LEVELS.items()}
    doc = dict(schema='blaze.campus-traffic/1', cycleMs=CYCLE_S * 1000, collidersSha256=hashlib.sha256(COLLIDERS.read_bytes()).hexdigest(), v9Sha256=hashlib.sha256(V9.read_bytes()).hexdigest(), levels=levels)
    args.out.write_text(json.dumps(doc, separators=(',', ':')).replace('{"id"', '\n{"id"') + '\n')
    for k, v in levels.items(): print(k, len(v), 'movers,', max(len(m['path']) for m in v), 'points in the longest path')
    if args.plot:
        import matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
        from matplotlib.patches import Circle, Polygon
        fig, ax = plt.subplots(1, 3, figsize=(27, 11))
        for x, (k, v) in zip(ax, levels.items()):
            for bx, by, u, w, t in walls.boxes:
                x.add_patch(Polygon([(bx + p * u * math.cos(t) - q * w * math.sin(t), by + p * u * math.sin(t) + q * w * math.cos(t)) for p, q in ((-1, -1), (1, -1), (1, 1), (-1, 1))], color='#999'))
            for bx, by, r in walls.rounds: x.add_patch(Circle((bx, by), r, color='#777'))
            for m in v:
                p = np.array([q['positionM'] for q in m['path']]); x.plot(p[:, 0], p[:, 1], lw=2 if m['type'] == 'box' else .9)
            x.plot(*SPAWN, 'g*', ms=14); x.set(title=k, xlim=(90, 480), ylim=(-40, 300), aspect='equal')
        fig.tight_layout(); fig.savefig(args.plot, dpi=60)


if __name__ == '__main__': main()

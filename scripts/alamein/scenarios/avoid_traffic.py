"""Ground truth, scoring and a benchmark for dynamic obstacle avoidance in campus traffic.

    truth  LEVEL OUT.csv [--seconds 60] [--hz 20]     where every bus and student is, and how fast it moves
    score  LEVEL FLIGHT.csv [--start 0]               judge your own flight (columns timeS,x,y,z)
    bench  --engine ENGINE --out DIR [--cases 12]     run the three built-in policies on conflicts in the traffic

Give the truth to the judge, not to the algorithm under test: a drone must find the traffic with its own sensors.
"""
import argparse, csv, json, math
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

import run
import traffic

POLICIES = ('off', 'predict', 'evade')
RADIUS, HALF = .3, .15       # drone envelope used by the P14 study
NEAR_MISS = .5


def load(name): return json.loads(traffic.OUT.read_text())['levels'][name]


def state(m, ms):
    """Centre, heading and velocity at a time. The velocity is that of the path segment being driven."""
    p, yaw = run.pose(m, ms); a, _ = run.pose(m, ms - 1) if ms else (p, yaw); b, _ = run.pose(m, ms + 1)
    span = .002 if ms else .001
    return np.array(p), yaw, (np.array(b) - np.array(a)) / span


def separation(m, ms, point, radius=RADIUS, half=HALF):
    """Signed distance from a level drone envelope to one mover. Negative means contact."""
    c, yaw = run.pose(m, ms); d = np.asarray(point) - c
    if m['type'] == 'box':
        x, y = abs(math.cos(yaw) * d[0] + math.sin(yaw) * d[1]) - m['halfExtents'][0], abs(math.cos(yaw) * d[1] - math.sin(yaw) * d[0]) - m['halfExtents'][1]
        flat, tall = math.hypot(max(x, 0), max(y, 0)) + min(max(x, y), 0) - radius, abs(d[2]) - m['halfExtents'][2] - half
    else: flat, tall = math.hypot(d[0], d[1]) - m['radius'] - radius, abs(d[2]) - m['height'] / 2 - half
    return math.hypot(max(flat, 0), max(tall, 0)) if flat > 0 or tall > 0 else max(flat, tall)


def truth(movers, out, seconds, hz):
    with out.open('w', newline='') as f:
        w = csv.writer(f); w.writerow('timeS id kind x y z yawRad vx vy vz'.split())
        for k in range(int(seconds * hz) + 1):
            for m in movers:
                p, yaw, v = state(m, k * 1000 / hz)
                w.writerow([round(k / hz, 4), m['id'], 'bus' if m['type'] == 'box' else 'student', *np.round(p, 4), round(yaw, 5), *np.round(v, 4)])


def score(movers, flight, start=0.):
    """Closest approach to each mover. Flight samples are joined by straight lines and checked every 20 ms."""
    t = np.array([float(r['timeS']) for r in flight]); xyz = np.array([[float(r[k]) for k in 'xyz'] for r in flight])
    if len(t) < 2 or np.any(np.diff(t) <= 0): raise ValueError('flight needs at least two rows with increasing timeS')
    best = {m['id']: (math.inf, 0.) for m in movers}; walls = run.clearance.World(run.clearance.load()); wall = (math.inf, 0.)
    for s in np.append(np.arange(t[0], t[-1], .02), t[-1]):
        p = [np.interp(s, t, xyz[:, i]) for i in range(3)]
        for m in movers: best[m['id']] = min(best[m['id']], (separation(m, (s + start) * 1000, p), float(s)))
        wall = min(wall, (float(walls.signed(p, RADIUS, HALF).min()), float(s)))
    hits = sorted((v[1], k) for k, v in best.items() if v[0] <= 0)
    nearest = min(best, key=lambda k: best[k][0])
    return dict(durationS=float(t[-1] - t[0]), lengthM=round(float(np.linalg.norm(np.diff(xyz, axis=0), axis=1).sum()), 3),
                collisions=[dict(id=k, timeS=round(s, 3)) for s, k in hits], nearMisses=sorted(k for k, v in best.items() if 0 < v[0] < NEAR_MISS),
                nearest=dict(id=nearest, gapM=round(best[nearest][0], 3), timeS=round(best[nearest][1], 3)),
                nearestWall=dict(gapM=round(wall[0], 3), timeS=round(wall[1], 3)))


def window(m, start, span=16000):
    """The next 16 s of a mover's path as a path of its own."""
    end = m['path'][-1]['timeMs']; knots = {(p['timeMs'] - start) % end for p in m['path']}
    path = []
    for t in sorted({0, span, *(k for k in knots if 0 < k < span)}):
        p, yaw = run.pose(m, start + t); path.append(dict(timeMs=t, positionM=list(p), yawRad=yaw))
    return dict(m, loop=False, replaces=[], path=path)


def conflicts(count, seed):
    """Short legs that hit a bus or a student if the drone just flies straight. A quarter of them are buses."""
    rng, walls, cases = np.random.default_rng(seed), traffic.Walls(), []
    while len(cases) < count:
        bus = len(cases) % 4 == 3; movers = load('busy' if len(cases) % 2 else 'crossing')
        m = rng.choice([m for m in movers if (m['type'] == 'box') == bus])
        start, meet = int(rng.integers(0, 280000)), int(rng.integers(3000, 5000))
        p, yaw, v = state(m, start + meet)
        if np.linalg.norm(v[:2]) < .5: continue
        a = rng.uniform(0, math.tau); d = np.array([math.cos(a), math.sin(a), 0]); z = 1.5
        s = np.array([p[0], p[1], z]) - d * (.42 * meet / 1000); g = s + 3 * d
        leg = [s + (g - s) * f for f in np.linspace(0, 1, 13)]
        if walls.gap([q[:2] for q in leg]).min() < .9: continue
        near = [window(o, start) for o in movers if min(math.dist(run.pose(o, start + k)[0], s) for k in range(0, 16000, 1000)) < 45]
        if min(separation(o, k, s) for o in near for k in range(0, 1000, 100)) < 1.2: continue
        cases.append(dict(id=f"{'bus' if bus else 'student'}-{len(cases) + 1}", seed=42, description=f"Straight flight meets {m['id']}", movers=near,
                          weather='clear', gnssOutageMs=None, start=[round(x, 4) for x in s], goal=[round(x, 4) for x in g]))
    return cases


def gap(result):
    seen = [x['clearance']['sampled_m'] for x in result.get('log', []) if 'clearance' in x]
    return f'{min(seen):.2f} m' if seen else 'not recorded'


def bench(engine, out, count, seed):
    cases = conflicts(count, seed); [(out / p).mkdir(parents=True, exist_ok=True) for p in POLICIES]
    def one(case):
        cache = {}
        for p in POLICIES:
            try: run.run(case, engine, out / p, cache=cache, policy=p)
            except RuntimeError as e:
                # The study stops the clock at 15 s. Everything it judged up to then was clear, or it would have ended as a collision.
                if str(e) != 'unfinished trajectory': raise
                (out / p / f"{case['id']}.json").write_text(json.dumps(dict(id=case['id'], outcome='not finished in 15 s', case=case)))
    with ThreadPoolExecutor(2) as pool: list(pool.map(one, cases))
    rows = ['| Case | ' + ' | '.join(POLICIES) + ' | Smallest gap with evade |', '|---' * 5 + '|']; totals = {}
    for c in cases:
        r = {p: json.loads((out / p / f"{c['id']}.json").read_text()) for p in POLICIES}
        for p in POLICIES: totals[p] = totals.get(p, 0) + (r[p]['outcome'] == 'collision')
        rows.append(f"| {c['id']} | " + ' | '.join(r[p]['outcome'] for p in POLICIES) + f" | {gap(r['evade'])} |")
    rows.append(f"| **Collisions of {len(cases)}** | " + ' | '.join(str(totals[p]) for p in POLICIES) + ' | |')
    (out / 'comparison.md').write_text('\n'.join(rows) + '\n'); print('\n'.join(rows))


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter); s = p.add_subparsers(dest='cmd', required=True)
    levels = list(traffic.LEVELS)
    a = s.add_parser('truth'); a.add_argument('level', choices=levels); a.add_argument('out', type=Path); a.add_argument('--seconds', type=float, default=60); a.add_argument('--hz', type=float, default=20)
    a = s.add_parser('score'); a.add_argument('level', choices=levels); a.add_argument('flight', type=Path); a.add_argument('--start', type=float, default=0, help='traffic time at timeS 0')
    a = s.add_parser('bench'); a.add_argument('--engine', type=Path, required=True); a.add_argument('--out', type=Path, required=True); a.add_argument('--cases', type=int, default=12); a.add_argument('--seed', type=int, default=5)
    o = p.parse_args()
    if o.cmd == 'truth': truth(load(o.level), o.out, o.seconds, o.hz)
    elif o.cmd == 'score': print(json.dumps(score(load(o.level), list(csv.DictReader(o.flight.open())), o.start), indent=2))
    else: bench(o.engine, o.out, o.cases, o.seed)

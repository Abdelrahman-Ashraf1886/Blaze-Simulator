import json, math, sys, tempfile, unittest
from pathlib import Path
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import avoid_traffic as avoid
import traffic


class Traffic(unittest.TestCase):
    def test_file_is_reproducible(self):
        saved = traffic.OUT.read_text()
        with tempfile.TemporaryDirectory() as d:
            sys.argv = ['traffic.py', '--out', str(Path(d) / 't.json')]; traffic.main(); self.assertEqual((Path(d) / 't.json').read_text(), saved)

    def test_people_cross_the_bus_road(self):
        line = [traffic.plan(*p) for p in traffic.LOOP]
        def road(p): return min((abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / math.dist(a, b) for a, b in zip(line, line[1:] + line[:1]) if min(a[0], b[0]) - 5 < p[0] < max(a[0], b[0]) + 5 and min(a[1], b[1]) - 5 < p[1] < max(a[1], b[1]) + 5), default=99)
        crossed = sum(any(road(avoid.state(m, t)[0]) < .5 for t in range(0, 280000, 250)) for m in avoid.load('busy') if m['type'] == 'cylinder'); self.assertGreaterEqual(crossed, 6)

    def test_state_velocity_matches_motion(self):
        for m in avoid.load('quiet'):
            for t in range(500, 280000, 9973):
                p, _, v = avoid.state(m, t); q, _, _ = avoid.state(m, t + 20)
                knot = any(t - 2 < k['timeMs'] < t + 22 for k in m['path'])
                if not knot: self.assertLess(max(abs((b - a) / .02 - c) for a, b, c in zip(p, q, v)), 1e-6)

    def test_score_sees_a_hit_a_near_miss_and_a_clear_flight(self):
        movers = avoid.load('crossing'); m = next(m for m in movers if m['type'] == 'box'); p, yaw, _ = avoid.state(m, 20000)
        def flight(side, z): return [dict(timeS=t, x=p[0] - side * math.sin(yaw), y=p[1] + side * math.cos(yaw), z=z) for t in (19.99, 20.01)]
        self.assertEqual(avoid.score([m], flight(0, 1.5))['collisions'][0]['id'], m['id'])
        near = avoid.score([m], flight(1.25 + .3 + .3, 1.5)); self.assertFalse(near['collisions']); self.assertAlmostEqual(near['nearest']['gapM'], .3, delta=.03); self.assertEqual(near['nearMisses'], [m['id']])
        self.assertGreater(avoid.score([m], flight(0, 20))['nearest']['gapM'], 15)


if __name__ == '__main__': unittest.main()

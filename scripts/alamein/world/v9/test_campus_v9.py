import json, math, pathlib, unittest
D = json.loads((pathlib.Path(__file__).parent / 'campus_v9.json').read_text())

def area(p): return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(p, p[1:] + p[:1])) / 2
def inside(q, p):
    hit = False
    for a, b in zip(p, p[1:] + p[:1]):
        if (a[1] > q[1]) != (b[1] > q[1]) and q[0] < (b[0] - a[0]) * (q[1] - a[1]) / (b[1] - a[1]) + a[0]: hit = not hit
    return hit
def crosses(p):
    def side(a, b, c): return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    n = len(p)
    return [(i, j) for i in range(n) for j in range(i + 2, n) if (i, j) != (0, n - 1)
            and side(p[i], p[(i + 1) % n], p[j]) * side(p[i], p[(i + 1) % n], p[(j + 1) % n]) < 0 and side(p[j], p[(j + 1) % n], p[i]) * side(p[j], p[(j + 1) % n], p[(i + 1) % n]) < 0]

class CampusV9(unittest.TestCase):
    def test_says_it_is_an_estimate(self):
        self.assertIn('estimate', D['status'])
        for b in D['buildings']:
            self.assertIn(b['use_confidence'], ('high', 'likely', 'unknown'))
            self.assertTrue(b['height_basis'])

    def test_shapes_are_valid(self):
        self.assertEqual(len({b['id'] for b in D['buildings']}), len(D['buildings']))
        for b in D['buildings']:
            self.assertEqual(crosses(b['outline']), [], b['id'])
            self.assertGreater(abs(area(b['outline'])), 10, b['id'])
            self.assertGreater(b['top_m'], b['base_m'], b['id'])
            for h in b['holes']: self.assertTrue(all(inside(q, b['outline']) for q in h), b['id'])
        self.assertEqual(crosses(D['wall']['outline']), [])

    def test_buildings_stand_inside_the_wall(self):
        out = {b['id'] for b in D['buildings'] if not inside([sum(p[i] for p in b['outline']) / len(b['outline']) for i in (0, 1)], D['wall']['outline'])}
        self.assertLessEqual(out, {'G', 'G2', 'GN', 'O1', 'O2'})

    def test_site_area_is_close_to_the_published_one(self):
        # 62 feddans is about 260,000 m2. The planted strips outside the wall belong to it too.
        self.assertGreater(abs(area(D['wall']['outline'])), 200_000)
        self.assertLess(abs(area(D['wall']['outline'])), 280_000)

    def test_scale_in_metres(self):
        b = {x['id']: x for x in D['buildings']}
        x = [p[0] for p in b['AI-drum']['outline']]
        self.assertAlmostEqual(max(x) - min(x), 26.4, delta=.3)

if __name__ == '__main__': unittest.main()

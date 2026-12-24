import json, math, sys, unittest
from pathlib import Path
sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE))
import kit
ROOT = HERE.parents[4]


class Kit(unittest.TestCase):
    @classmethod
    def setUpClass(cls): cls.parts = kit.kit()

    def test_manifest_is_current(self):
        self.assertEqual(json.loads((HERE / 'kit.json').read_text()), json.loads(json.dumps(kit.manifest(self.parts))))

    def test_faces_are_real(self):
        for p in self.parts.values():
            for name, (_, _, m) in p.meshes.items():
                self.assertEqual(len(m.f), len(m.m)); self.assertTrue(m.f)
                for f in m.f:
                    v = [m.v[i] for i in f]; self.assertEqual(len(set(f)), len(f), p.name)
                    n = [sum((a[i] - b[i]) * (a[j] + b[j]) for a, b in zip(v, v[1:] + v[:1])) for i, j in ((1, 2), (2, 0), (0, 1))]
                    self.assertGreater(math.hypot(*n), 1e-9, f'{p.name} {name} has a face with no area')

    def test_budget(self):
        limit = dict(building=250, fence=150, pole=150, ground=60, furniture=300, vehicle=2200, person=1700, vegetation=2500)
        for p in self.parts.values(): self.assertLessEqual(p.tris, limit[p.label], p.name)

    def test_storey_and_widths_fit_together(self):
        for p in self.parts.values():
            if hasattr(p, 'width') and p.name not in ('parapet', 'frame_bay'):
                lo, hi = p.bounds(); self.assertAlmostEqual(hi[0] - lo[0], p.width, 6, p.name); self.assertAlmostEqual(hi[2], kit.STOREY, 6, p.name)

    def test_buses_match_the_moving_collision_box(self):
        traffic = json.loads((ROOT / 'src/domain/campus-traffic.json').read_text())['levels']['busy']; bus = next(m for m in traffic if m['type'] == 'box'); h = bus['halfExtents']
        for name in ('bus_academy', 'bus_white', 'bus_striped'):
            box = self.parts[name].collision[0]
            for i in range(3): self.assertAlmostEqual(box['size'][i], 2 * h[i], delta=.011)
            self.assertAlmostEqual(box['center'][2], bus['path'][0]['positionM'][2], delta=.011)
            # Mirrors and roof unit may stand out, the body may not.
            body = [v for v, *_ in [(v,) for v in self.parts[name].body.v]]; out = sum(abs(v[0]) > h[0] + .15 or abs(v[1]) > h[1] + .45 or v[2] > 3.41 for v in body); self.assertEqual(out, 0)

    def test_students_stand_on_the_ground_and_walk(self):
        for i in range(1, 9):
            p = self.parts[f'student_{i}']; lo, hi = p.bounds(); self.assertAlmostEqual(lo[2], 0, delta=.02); self.assertAlmostEqual(hi[2], 1.77, delta=.02)
            self.assertLess(max(math.hypot(x, y) for x, y, _ in p.points()), .32)
            self.assertEqual(set(kit.pose(.2)), {f'{a}_{b}' for a in ('thigh', 'shin', 'arm', 'fore') for b in 'LR'})
        a, b = kit.pose(.25), kit.pose(.75); self.assertAlmostEqual(a['thigh_L'], b['thigh_R']); self.assertLess(a['thigh_L'] * a['thigh_R'], 0)

    def test_unreal_package_matches_the_kit(self):
        import struct
        folder = ROOT / 'unreal-renderer/campus_v9'; doc = json.loads((folder / 'layout.json').read_text()); self.assertEqual({p.stem for p in (folder / 'meshes').glob('*.glb')}, set(doc['meshes']))
        for name, m in doc['meshes'].items():
            raw = (folder / 'meshes' / f'{name}.glb').read_bytes(); g = json.loads(raw[20:20 + struct.unpack('<I', raw[12:16])[0]]); self.assertEqual(len(g['meshes']), 1, name)
            box = [g['accessors'][p['attributes']['POSITION']] for p in g['meshes'][0]['primitives']]; lo, hi = [min(b['min'][i] for b in box) for i in range(3)], [max(b['max'][i] for b in box) for i in range(3)]
            for a, b in zip(lo + hi, (m['min'][0], m['min'][2], -m['max'][1], m['max'][0], m['max'][2], -m['min'][1])): self.assertAlmostEqual(a, b, delta=.001, msg=name)
            self.assertEqual(sum(g['accessors'][p['indices']]['count'] for p in g['meshes'][0]['primitives']) // 3, m['triangles'], name)
            self.assertLessEqual({x['name'] for x in g['materials']}, set(doc['materials']))
        # The export drops the duplicate back faces of leaves. Unreal draws leaves two-sided instead.
        for name, p in self.parts.items():
            if p.label == 'vegetation': self.assertLessEqual(doc['meshes'][name]['triangles'], p.tris, name)
            else: self.assertEqual(doc['meshes'][name]['triangles'], p.tris, name)


if __name__ == '__main__': unittest.main()

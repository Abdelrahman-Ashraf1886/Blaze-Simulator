"""T13.3–5 validation checks and a conditional full sidecar flight."""

import math
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import traverse_campus as tc


class TraversalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows, _ = tc.load_revision()

    def test_portal_uses_csv_or_reports_an_estimate(self):
        report, targets = tc.portal(self.rows)
        self.assertIn("estimated", report["source"])
        self.assertAlmostEqual(report["landingFloorM"], 0.98)
        self.assertEqual(targets[1][0], "Banner")
        with tempfile.TemporaryDirectory() as d:
            csv = Path(d) / "portal.csv"
            data = "point,east_m,north_m,floor_z_m,yaw_rad\n" + "".join(
                f"{name},{e},{n},0.98,0\n"
                for name, (e, n, _) in zip(report["waypoints"], [tc.pose((*p, 0.98)) for p in tc.ESTIMATE])
            )
            csv.write_text(data, encoding="utf-8")
            self.assertEqual(tc.portal(self.rows, csv)[0]["source"], "supplied CSV")
            for broken in (data.replace("Foyer", "Gallery"), data.replace("0.98", "1.07")):
                csv.write_text(broken, encoding="utf-8")
                with self.assertRaises(ValueError):
                    tc.portal(self.rows, csv)

    def test_hidden_wall_is_an_error(self):
        wall = dict(
            id="blocked", center=list(tc.pose((-40.11, 242.86, 2.5))), type="box", size=[1, 1, 3], yaw=0
        )
        with self.assertRaisesRegex(ValueError, "hits blocked"):
            tc.portal([*self.rows, wall])

    def test_box_and_post_distance_and_negative_cell_index(self):
        box = dict(id="test", center=[-3, -3, 2], type="box", size=[4, 1, 4], yaw=math.pi / 2)
        post = dict(id="post", center=[-3, -3, 2], type="cylinder", height=4, radius=1)
        a, b = tc.sweep_grid([box, post])[-1, -1]
        self.assertAlmostEqual(tc.clearance((-2, -3, 2), a), 0.5)
        self.assertAlmostEqual(tc.clearance((-1, -3, 5), b), 2**0.5)
        self.assertEqual(tc.clearance((-3, -3, 2), b), 0.0)

    def test_visual_sweep_catches_decorations_at_any_height(self):
        mesh = SimpleNamespace(points=[(-1, 0, 14), (0, 0, 14), (0, 1, 14)], faces=[(0, 1, 2)])
        with self.assertRaisesRegex(ValueError, "Planting"):
            tc.visual_check([((-0.3, 0.3), (-0.3, 0.3), (13.9, 14.1))], {"Planting": mesh})

    def test_sample_failures(self):
        p = [0, 0, 1]

        def sample(tick, shift=0):
            q = [shift, 0, p[2]]
            return dict(
                samples=dict(steps=[tick], rows=[[tick / 1000, tick, *q, 0, 0, 0, 0, 0, 0, 1]]),
                diagnostic=dict(state=dict(comM=q)),
            )

        initial = sample(0)
        initial["channels"] = ["time", "step"] + [
            "state." + field + "." + axis
            for field, axes in (("com", "xyz"), ("velocity", "xyz"), ("quaternion", "xyzw"))
            for axis in axes
        ]
        with self.assertRaisesRegex(ValueError, "clock"):
            tc.Trace([], initial).observe(sample(20), "test", 20)
        with self.assertRaisesRegex(ValueError, "jump"):
            tc.Trace([], initial).observe(sample(10, 0.05), "test", 10)

    @unittest.skipUnless(tc.DEFAULT_ENGINE.is_file(), "Build the desktop sidecar to fly T13.3–5")
    def test_complete_route_and_both_sides_of_every_panel(self):
        report = tc.run(tc.DEFAULT_ENGINE)
        self.assertEqual(report["obstacles"], 1240)
        self.assertGreater(report["flight"]["distanceM"], 1000)
        self.assertEqual(report["flight"]["obstacleContacts"], 0)
        self.assertGreater(report["flight"]["minSweptMarginM"], 0.0)
        self.assertEqual(len(report["fence"]), 12)
        self.assertEqual(
            {(panel, side) for panel, side, _, _ in report["fence"]},
            {(self.rows[i]["id"], side) for i in tc.FENCE for side in ("inside", "outside")},
        )
        for panel in report["net"].values():
            self.assertTrue(0.80 < panel["projectedOpenFraction"] < 0.99)


if __name__ == "__main__":
    unittest.main()

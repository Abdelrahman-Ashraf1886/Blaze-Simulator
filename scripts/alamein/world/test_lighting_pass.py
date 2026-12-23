"""Validate the camera path and bookkeeping of the paired Cycles receipt."""

import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))

from lighting_pass import HEIGHT, WIDTH, path

REPORT = Path(__file__).resolve().parents[3] / "documentation/alamein/evidence/lighting-pass.json"


class LightingChecks(unittest.TestCase):
    def test_continuous_pose_and_ramp(self):
        poses = list(path())
        self.assertLess(poses[0][0], -5.0)
        self.assertGreater(poses[-1][0], 1.0)
        self.assertGreater(poses[-1][1], 140.0)
        self.assertGreater(max(p[2] for p in poses), 24.0)
        for (y, a, b, e), (ny, na, nb, ne) in zip(poses, poses[1:]):
            self.assertTrue(0 <= ny - y <= 0.4001)
            self.assertTrue(0 <= na - a <= 8)
            self.assertLessEqual(abs(nb - b), 3)
            self.assertTrue(0 <= ne - e <= 0.051)

    def test_measured_exposure_pair(self):
        report = json.loads(REPORT.read_text(encoding="utf-8"))
        self.assertEqual(report["renderer"], "Blender Cycles")
        self.assertIs(report["unrealChecked"], False)
        self.assertIs(report["surveyChecked"], False)
        self.assertEqual(report["resolution"], [WIDTH, HEIGHT])
        total = report["frames"] * WIDTH * HEIGHT
        self.assertEqual(report["frames"], len(list(path())))
        self.assertGreater(report["minimumWallPixels"], 0)
        for phase in ("before", "after"):
            item = report[phase]
            rows = item["values"]
            self.assertEqual(len(rows), report["frames"])
            self.assertEqual(min(row[2] for row in rows), report["minimumWallPixels"])
            for sat, invalid, walls, count, tracked in rows:
                self.assertTrue(all(0 <= n <= WIDTH * HEIGHT for n in [sat, invalid, walls]))
                self.assertTrue(0 <= tracked <= count <= 120)
            self.assertAlmostEqual(item["saturatedFraction"], sum(r[0] for r in rows) / total)
            self.assertAlmostEqual(item["invalidDepthFraction"], sum(r[1] for r in rows) / total)
            self.assertEqual(item["attempted"], sum(r[3] for r in rows))
            self.assertEqual(item["tracked"], sum(r[4] for r in rows))
            self.assertAlmostEqual(item["retention"], item["tracked"] / item["attempted"], places=5)
        for pre, post in zip(report["before"]["values"], report["after"]["values"]):
            self.assertEqual(pre[1:3], post[1:3])


if __name__ == "__main__":
    unittest.main()

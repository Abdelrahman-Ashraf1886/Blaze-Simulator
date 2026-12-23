"""Audit a recorded probe run without claiming a new engine or renderer run."""

import json
import math
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from engineering_probes import LIMIT, compare, dimensions, direction, load_revision, rays
from campus_mesh import ROOT, ANGLE, geometry_hash


class ProbeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.report = json.loads((ROOT / "documentation/alamein/evidence/engineering-probes.json").read_text())
        cls.probes = rays(load_revision()[0])

    def test_scope_and_provenance(self):
        report = self.report
        self.assertEqual(report["scope"], "Blender FBX versus desktop sidecar")
        self.assertIs(report["unrealChecked"], False)
        self.assertIs(report["surveyChecked"], False)
        self.assertEqual(report["toleranceM"], 0.02)
        self.assertEqual(report["geometrySHA256"], geometry_hash())
        self.assertEqual(set(report["rays"]), set(self.probes))
        self.assertGreater(report["groups"], 0)

    def test_direction_is_in_local_frame(self):
        self.assertEqual(direction(None), (0, 0, -1))
        for azimuth in (60, 150, 240, 280):
            x, y, z = direction(azimuth)
            self.assertAlmostEqual(math.hypot(x, y, z), 1)
            self.assertAlmostEqual(x * math.cos(ANGLE) - y * math.sin(ANGLE), math.cos(math.radians(azimuth)))

    def test_threshold_mismatch_and_invalid_readings(self):
        self.assertEqual(compare(1.0, 1.0 + LIMIT)["status"], "within")
        self.assertEqual(compare(1.0, 1.0 + LIMIT + 1e-6)["status"], "outside")
        self.assertEqual(compare(0.5, None)["status"], "occupancy mismatch")
        self.assertEqual(compare(None, None)["status"], "open")
        for invalid in (-1, math.nan, math.inf):
            with self.assertRaises(ValueError):
                compare(None, invalid)

    def test_all_exceptions_are_visible(self):
        data = self.report["rays"]
        for k, row in data.items():
            origin, azimuth, length, target = self.probes[k]
            self.assertLess(math.dist(origin, row["originM"]), 1e-6)
            self.assertEqual(
                (row["azimuthDeg"], row["lengthM"], row["expectedRow"]), (azimuth, length, target)
            )
            self.assertEqual(row["physicalM"] is None, target is None)
            self.assertEqual(row["visualM"] is None, row["mesh"] is None)
            self.assertEqual(row["status"], compare(row["physicalM"], row["visualM"])["status"])
        sizes = dimensions(data)
        self.assertEqual(self.report["dimensions"], sizes)
        failed = [k for k, row in {**data, **sizes}.items() if row["status"] not in ("within", "open")]
        self.assertEqual(self.report["failedComparisons"], failed)
        self.assertEqual(failed, [])
        self.assertEqual(self.report["approachSpeedLimitMps"], 0.8)

    def test_faster_wing_approach_is_reported_separately(self):
        stress = self.report["wingStress"]
        self.assertEqual(stress["approachSpeedLimitMps"], 1.5)
        self.assertEqual(stress["edgeM"], self.report["rays"]["wingLeadingEdge"]["physicalM"])
        self.assertEqual(stress["wingTopM"], self.report["dimensions"]["wingUpperSurfaceHeight"]["physicalM"])
        self.assertEqual([t for t, _, _ in stress["traceMsProgressMHeightM"]], list(range(12050, 14300, 50)))
        z = stress["firstCrossingHeightM"]
        if z is not None:
            self.assertGreater(z, stress["wingTopM"])
        self.assertEqual(stress["stopConfirmed"], bool(stress["contactReports"] and z is None))

    def test_contact_ids_and_continued_observation(self):
        attempts = self.report["contacts"]
        self.assertEqual(
            set(attempts),
            {"doorCentre", "leftGlass", "frame", "entryPier", "hallGlass", "column", "wingLeadingEdge"},
        )
        for key, row in attempts.items():
            self.assertEqual(row["contactRow"], self.probes[key][3])
            if row["contactRow"] is None:
                self.assertGreater(row["arrivedByMs"], self.report["hoverMs"])
            else:
                self.assertGreaterEqual(row["checkedThroughMs"] - row["observedByMs"], 150)
                self.assertLessEqual(row["maxProgressM"], self.report["rays"][key]["physicalM"] + 0.002)


if __name__ == "__main__":
    unittest.main()

"""Cross-check the marked frames without requiring scipy or a Blender installation."""

import csv
import json
import math
from pathlib import Path
import statistics
import unittest

HERE = Path(__file__).resolve().parent
REPORT = HERE.parents[2] / "documentation/alamein/evidence/photo-check.json"


class PhotoEvidence(unittest.TestCase):
    def test_original_frame_distances_and_scope(self):
        report = json.loads(REPORT.read_text(encoding="utf-8"))
        with (HERE / "photo_marks.csv").open(encoding="utf-8", newline="") as f:
            observations = list(csv.DictReader(f))
        self.assertEqual(report["portraitPixels"], [480, 640])
        self.assertEqual(report["targetPct"], 3)
        self.assertEqual(set(report["views"]), {f"ENG{i}" for i in range(1, 8)})
        self.assertEqual(len(observations), sum(v["marks"] for v in report["views"].values()))
        for view, row in report["views"].items():
            self.assertIs(row["calibrated"], False)
            errors = {}
            for mark in observations:
                if mark["view"] == view:
                    photo = [float(mark["photo_" + axis]) for axis in "xy"]
                    render = [float(mark["render_" + axis]) for axis in "xy"]
                    errors[mark["landmark"]] = math.dist(photo, render) / 8
            self.assertGreaterEqual(len(errors), 5)
            self.assertEqual(len(errors), row["marks"])
            self.assertAlmostEqual(statistics.median(errors.values()), row["fixedMedianPct"], delta=0.00051)
            self.assertAlmostEqual(max(errors.values()), row["fixedWorstPct"], delta=0.00051)
            self.assertEqual(max(errors, key=errors.get), row["worstFixedLandmark"])
            self.assertEqual(len(row["rightDownForwardRotvecRad"]), 3)
            self.assertTrue(all(abs(a) <= 0.24 for a in row["rightDownForwardRotvecRad"]))
            self.assertLessEqual(abs(math.log(row["studyLensMm"] / row["originalLensMm"])), 0.240001)
            for key in ("fitMedianPct", "heldOutMedianPct"):
                self.assertTrue(0 <= row[key] < row["fixedMedianPct"])


if __name__ == "__main__":
    unittest.main()

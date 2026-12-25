"""Synthetic transformation tests. Nothing in this file is a field observation."""

import csv
import math
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from campus_survey import CONTROL, HELD, HEADER, audit, centres


class SurveyTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.file = Path(directory.name) / "survey.csv"
        self.rows = {
            name: [name, 5000 - y, 2000 + x, 0.1, "Test metric grid", "Synthetic"]
            for name, (x, y) in centres().items()
        }

    def score(self, extra=()):
        with self.file.open("w", encoding="utf-8", newline="") as f:
            csv.writer(f).writerows([HEADER, *self.rows.values(), *extra])
        return audit(self.file)

    def test_model_is_unscored_without_external_file(self):
        result = audit()
        self.assertEqual(result["status"], "model only")
        self.assertTrue(all(x["horizontalErrorM"] is None for x in result["points"].values()))
        self.assertEqual(len(result["distances"]), 6)
        self.assertAlmostEqual(result["distances"][0]["modelM"], 447.167567)
        self.assertEqual(CONTROL.keys() & HELD.keys(), set())

    def test_exact_transform_and_independent_failure(self):
        first = self.score()
        self.assertEqual(first["status"], "within")
        self.assertAlmostEqual(first["fit"]["yawRad"], math.pi / 2)
        self.assertTrue(all(abs(s["modelMinusReferenceM"]) < 1e-8 for s in first["distances"]))
        self.rows["mosque"][1] += 3
        second = self.score()
        self.assertEqual(first["fit"], second["fit"])
        self.assertEqual(second["status"], "outside")
        self.assertAlmostEqual(second["points"]["mosque"]["horizontalErrorM"], 3)

    def test_poor_reference_or_bad_registration_is_inconclusive(self):
        self.rows["pitch"][3] = 2
        result = self.score()
        self.assertEqual(result["status"], "estimated")
        self.assertEqual(result["points"]["mosque"]["status"], "within")
        self.rows["medical_column"][1] += 15
        result = self.score()
        self.assertFalse(result["registrationWithinLimit"])
        self.assertTrue(all(result["points"][k]["status"] == "estimated" for k in HELD))

    def test_reject_mixed_frames_missing_duplicated_and_invalid_values(self):
        with self.assertRaises(ValueError):
            self.score([self.rows["gate"]])
        for index, val in [(1, math.nan), (2, math.inf), (3, 0), (3, math.nan), (4, "other"), (5, "")]:
            saved = self.rows["gate"][index]
            self.rows["gate"][index] = val
            with self.assertRaises(ValueError):
                self.score()
            self.rows["gate"][index] = saved
        del self.rows["gate"]
        with self.assertRaises(ValueError):
            self.score()

    def test_reflected_axes(self):
        for row in self.rows.values():
            row[1] *= -1
        with self.assertRaisesRegex(ValueError, "reflected"):
            self.score()


if __name__ == "__main__":
    unittest.main()

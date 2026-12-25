"""Cross-check the stored measurements, plus a live refit when scipy is available."""

import csv
import importlib.util
import json
import math
from pathlib import Path
import statistics
import sys
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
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

    def test_original_comparison_and_all_holdouts(self):
        report = json.loads(REPORT.read_text(encoding="utf-8"))
        with (HERE / "photo_marks.csv").open(encoding="utf-8", newline="") as f:
            observations = list(csv.DictReader(f))
        self.assertEqual(len(observations), 58)
        settings = report["exhibitFit"]
        self.assertEqual(settings["pairedViews"], ["ENG2", "ENG4"])
        winner = min(settings["presetsMm"], key=lambda x: settings["jointTrainingCost"][str(x)])
        for key, previous in (("ENG2", 3.609), ("ENG4", 3.947)):
            row = report["views"][key]
            labels = {m["landmark"] for m in observations if m["view"] == key}
            folds = row["heldOutByLandmark"]
            self.assertEqual(len(labels), 8)
            self.assertEqual(labels, set(folds))
            self.assertEqual(row["independentLensFit"]["heldOutMedianPct"], previous)
            self.assertEqual(row["nominalLensMm"], winner)
            errors = [m["errorPct"] for m in folds.values()]
            self.assertAlmostEqual(statistics.median(errors), row["heldOutMedianPct"], delta=0.00051)
            self.assertAlmostEqual(max(errors), row["heldOutWorstPct"], delta=0.00051)
            self.assertLessEqual(statistics.median(errors), report["targetPct"])
            for spec in [row, *folds.values()]:
                self.assertIn(spec["nominalLensMm"], settings["presetsMm"])
                lens = row["originalLensMm"]
                bounded = min(lens * math.exp(.24), max(lens * math.exp(-.24), spec["nominalLensMm"]))
                self.assertAlmostEqual(spec["studyLensMm"], bounded, places=6)
                self.assertTrue(all(abs(a) <= .24 for a in spec["rightDownForwardRotvecRad"]))
            self.assertEqual(set(row["fixedPresetHeldOutMedianPct"]),
                             {str(n) for n in settings["presetsMm"] + settings["sensitivityOnlyMm"]})

    @unittest.skipUnless(importlib.util.find_spec("scipy"), "live fit requires scipy")
    def test_blind_to_the_withheld_reference_and_source(self):
        from photo_check import LENS, annotations, exhibit_view, preset_fits

        report = json.loads(REPORT.read_text(encoding="utf-8"))
        for key, other, name in (("ENG2", "ENG4", "propeller hub"), ("ENG4", "ENG2", "central blue column head")):
            # Change both the withheld target and the distribution of source
            # marks across the image centre. Only the measured error may change.
            marks = annotations()
            expected = report["views"][key]["heldOutByLandmark"][name]
            marks[key][name][:] = [[15, 35], [40, 60 if key == "ENG2" else 590]]
            result = exhibit_view(marks[key], LENS[key], preset_fits(marks[key], LENS[key]),
                                  preset_fits(marks[other], LENS[other]))
            fold = result["heldOutByLandmark"][name]
            self.assertEqual(fold["nominalLensMm"], expected["nominalLensMm"])
            self.assertAlmostEqual(fold["studyLensMm"], expected["studyLensMm"], places=6)
            self.assertLess(math.dist(fold["rightDownForwardRotvecRad"], expected["rightDownForwardRotvecRad"]), 1e-5)
            self.assertGreater(abs(fold["errorPct"] - expected["errorPct"]), 1)


if __name__ == "__main__":
    unittest.main()

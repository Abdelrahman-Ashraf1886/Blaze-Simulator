"""Static bench regression checks. No simulator or network connection required."""

import json
from pathlib import Path
import tempfile
import unittest

from p08_static import CATALOG, MOTOR_ID, PROP, ROOT, analyze


class StaticBench(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "catalog.json"
        data = json.loads((ROOT / CATALOG).read_bytes())
        self.motor, = (m for m in data["components"] if m["id"] == MOTOR_ID)
        self.table = self.motor["specs"]["thrustTable"]
        self.rows = self.table["value"]["rows"]

    def modified(self):
        self.path.write_text(json.dumps(dict(components=[self.motor])))
        return analyze(self.path)

    def test_sweeps_and_published_results(self):
        result = analyze()
        published = ROOT / "documentation/alamein/evidence/P08/static.json"
        self.assertEqual(result, json.loads(published.read_bytes()))
        self.assertEqual(result["status"], "diagnostic only")
        self.assertAlmostEqual(result["kT_N_s2"], 2.17185552394639e-5, places=16)
        self.assertEqual(result["fit"]["rpm_range"], [3600, 6100])
        test = result["transfer"]
        self.assertEqual(test["voltage_v"], 14.8)
        self.assertEqual([p["rpm_domain"] for p in test["points"]],
                         ["interpolation", "fit speed"] + ["extrapolation"] * 3)
        self.assertEqual(test["points"][0]["measured_n"], 420 * 0.00980665)
        self.assertEqual(test["max_abs_error_pct"], 33.22959)
        self.assertEqual(test["rmse_n"], 0.942695)

    def test_transfer_has_no_influence_on_fit(self):
        original = analyze()
        for row in self.rows:
            if row["voltage"] == 14.8 and row["prop"] == PROP:
                row["thrust"] *= 2
        altered = self.modified()
        self.assertEqual(altered["kT_N_s2"], original["kT_N_s2"])
        self.assertEqual(altered["fit"], original["fit"])
        self.assertNotEqual(altered["transfer"]["rmse_n"], original["transfer"]["rmse_n"])

    def test_reject_bad_measurements(self):
        row = next(r for r in self.rows if r["prop"] == PROP and r["voltage"] == 14.8)
        for field, bad in (("throttle", 65), ("rpm", float("inf")), ("thrust", 0), ("current", True)):
            value, row[field] = row[field], bad
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.modified()
            row[field] = value
        self.table["value"]["units"]["thrust"] = "N"
        with self.assertRaisesRegex(ValueError, "units"):
            self.modified()


if __name__ == "__main__":
    unittest.main()

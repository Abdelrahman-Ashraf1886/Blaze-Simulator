"""Pair scoring and rejection checks. Only generated signals are used here."""
import hashlib
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np

from phase8 import COLUMNS, check_plan, compare, score


class Pair(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.plan_file = root / "plan.json"
        self.ref, self.sim = root / "ref.csv", root / "sim.csv"
        self.out = root / "results"
        self.plan = dict(test="power", vehicle="fixture", firmware="test", conditions="calm",
                         uncertainty="synthetic", event="sync pulses A and B",
                         calibration_sessions=["day-a"], validation_session="day-b",
                         reference_frame="ENU/FLU", max_gap_s=.51, window_s=[0, 1],
                         clock_pairs_s=[[10, 0], [11.0001, 1]])
        self.ref.write_text("time_s,current_a,voltage_v\n10,2,10\n10.50005,2,10\n11.0001,2,10\n")
        self.sim.write_text("time_ms,current_a,voltage_v\n0,2,10\n250,4,9\n500,2,10\n1000,2,10\n")

    def evaluate(self):
        raw = json.dumps(self.plan).encode()
        self.plan_file.write_bytes(raw)
        return score(self.plan_file, hashlib.sha256(raw).hexdigest(), self.ref, self.sim, self.out)

    def test_clock_drift_and_pulse_between_samples(self):
        report = self.evaluate()
        self.assertAlmostEqual(report["timing"]["reference_drift_ppm"], 100.)
        self.assertAlmostEqual(report["result"]["simulation_charge_c"], 2.5)
        self.assertAlmostEqual(report["result"]["simulation_energy_j"], 24.)
        self.assertFalse(report["result"]["passed"])
        self.assertEqual(json.loads((self.out / "metrics.json").read_text()), report)
        self.assertIn("ref_voltage_v", (self.out / "aligned.csv").read_text())
        with self.assertRaises(FileExistsError):
            self.evaluate()

    def test_no_post_hoc_changes_or_leakage(self):
        self.plan_file.write_text("{}")
        with self.assertRaisesRegex(ValueError, "changed"):
            score(self.plan_file, "0" * 64, Path("missing"), Path("missing"), self.out)
        for overrides in (dict(validation_session="  DAY-A "), dict(clock_pairs_s=[[10, 0], [11, .9]]),
                          dict(max_gap_s=.1), dict(reference_frame="unknown")):
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                original = self.plan
                self.plan = dict(self.plan, **overrides)
                try:
                    self.evaluate()
                finally:
                    self.plan = original
        self.sim.write_bytes(self.ref.read_bytes())
        with self.assertRaisesRegex(ValueError, "Identical"):
            self.evaluate()

    def test_invalid_inputs(self):
        for rows in ("0,1,2\n0,1,2", "0,1,2\n1,nan,2", "0,1,2\n.5,1,2", "0,1\n1,2"):
            self.sim.write_text("time_s,current_a,voltage_v\n" + rows)
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                self.evaluate()
        self.assertFalse(self.out.exists())

    def test_enu_conversion_and_estimate_label(self):
        self.plan.update(test="trajectory", reference_frame="NED/FRD", reference_point="centre_of_mass",
                         position_source="ekf", position_limit_m=.2, matched_controls=True)
        header = "time_s," + ",".join(COLUMNS["trajectory"]) + "\n"
        self.ref.write_text(header + "".join(f"{t},2,1,-3,5,4,-6,0\n" for t in (10, 10.50005, 11.0001)))
        self.sim.write_text(header + "".join(f"{t},1,2,3,4,5,6,{math.pi/2}\n" for t in (0, .5, 1)))
        result = self.evaluate()["result"]
        self.assertEqual(result["position_rmse_m"], 0)
        self.assertEqual(result["heading_rmse_rad"], 0)
        self.assertEqual(result["velocity_rmse_mps"], 0)
        self.assertIsNone(result["passed"])
        self.plan.update(position_source="independent", accuracy_m=0)
        with self.assertRaisesRegex(ValueError, "accuracy"):
            check_plan(self.plan)
        self.plan.update(accuracy_m=.01, reference_point="antenna")
        with self.assertRaisesRegex(ValueError, "lever arm"):
            check_plan(self.plan)

    def test_frd_replay_in_flu(self):
        self.plan.update(test="replay", reference_frame="NED/FRD")
        header = "time_s," + ",".join(COLUMNS["replay"]) + "\n"
        self.ref.write_text(header + "".join(f"{t},1,2,3,4,5,-6,-7,8,9\n" for t in (10, 10.50005, 11.0001)))
        self.sim.write_text(header + "".join(f"{t},1,2,3,4,5,6,7,8,9\n" for t in (0, .5, 1)))
        self.assertEqual(set(self.evaluate()["result"]["rmse"].values()), {0})

    def test_matched_conditions_and_metrics(self):
        t = np.arange(101) * .01
        step = np.clip((t - .2) * 5, 0, 1)[:, None]
        for kind in ("hover", "motor", "rates", "trajectory"):
            plan = dict(self.plan, test=kind, position_source="independent", accuracy_m=.01,
                        position_limit_m=.1, reference_point="centre_of_mass", matched_controls=False)
            if kind != "motor":
                with self.assertRaisesRegex(ValueError, "controller"):
                    check_plan(plan)
            plan.update(matched_controls=True, matched_load_voltage=True)
            check_plan(plan)
            data = np.repeat(step, len(COLUMNS[kind]), axis=1)
            self.assertTrue(compare(plan, t, data, data)["passed"])


if __name__ == "__main__":
    unittest.main()

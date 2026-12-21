"""Offline P08 replay checks. Requires the locked engine crates in Cargo's cache."""
import copy
import json
from pathlib import Path
import tempfile
import unittest

from p08_replay import FIXTURE, RATES, build, commands_from, replay, run, sweep, synthetic


class Replay(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.binary = build()
        cls.load = json.loads(FIXTURE.read_text())["vehicleLoad"]

    def test_clock_range_and_order(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "commands.csv"
            header = "time_ms,m1,m2,m3,m4\n"
            start = "0,0.4,0.5,0.6,0.7\n"
            path.write_text(header + start)
            self.assertEqual(commands_from(path), [[.4, .5, .6, .7]])
            for data in (start, header, header + start * 2, header + start + "2,0,0,0,0",
                         header + "0,1,1,1", header + "0,0,0,1.01,0", header + "0,nan,1,1,1"):
                path.write_text(data)
                with self.assertRaises(ValueError):
                    commands_from(path)

    def test_import_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as folder:
            source, out = Path(folder) / "input.csv", Path(folder) / "output"
            source.write_text("time_ms,m1,m2,m3,m4\n0,0.1,0.5,0.5,0.5\n")
            run(out, source, FIXTURE)
            self.assertEqual(commands_from(source), commands_from(out / "commands.csv"))
            self.assertIn("rpm4", (out / "replay.csv").read_text())
            self.assertFalse((out / "sensitivity.json").exists())
            with self.assertRaises(FileExistsError):
                run(out, source, FIXTURE)

    def test_delay_and_motor_order(self):
        command = [[.4, 0., 0., 0.]] * 10
        a = replay(self.binary, self.load, command)
        self.assertEqual(a, replay(self.binary, self.load, command))
        self.assertEqual(a[0]["time_ms"], 1)
        self.assertEqual(a[-1]["time_ms"], 10)
        for sample in a[:3]:
            self.assertEqual(sample["rpm1"], sample["rpm2"])
        self.assertGreater(a[3]["rpm1"], a[3]["rpm2"])
        self.assertLess(a[-1]["roll_radps"], 0)  # front right thrust
        self.assertLess(a[-1]["pitch_radps"], 0)
        self.assertLess(a[-1]["yaw_radps"], 0)  # CCW reaction
        self.assertGreater(a[-1]["charge_c"], 0)
        self.assertAlmostEqual(a[-1]["voltage_v"], 10 - .01 * a[-1]["current_a"])

    def test_engine_rejects_invalid_vehicle_and_commands(self):
        vehicle = copy.deepcopy(self.load)
        vehicle["vehicle"]["missingMass"] = ["camera"]
        with self.assertRaisesRegex(ValueError, "complete mass"):
            replay(self.binary, vehicle, [[.5] * 4])
        with self.assertRaisesRegex(ValueError, "normalized"):
            replay(self.binary, self.load, [[-.1] * 4])

    def test_one_at_a_time(self):
        commands = synthetic()
        before = copy.deepcopy(self.load)
        trace = replay(self.binary, self.load, commands)
        for axis in RATES:
            self.assertGreater(max(abs(row[axis]) for row in trace), .01)
        report = sweep(self.binary, self.load, commands, trace)
        self.assertEqual(self.load, before)
        scores = {r["parameter"]: r for r in report["results"]}
        self.assertEqual(set(scores), {"mass_scale", "inertia_scale", "thrust_coefficient_scale", "esc_delay_ms"})
        self.assertEqual(report["top_three"], ["mass_scale", "thrust_coefficient_scale", "inertia_scale"])
        for name, result in scores.items():
            self.assertEqual(len(result["cases"]), 2)
            for case in result["cases"]:
                self.assertGreater(case["position_rmse_m"], 0)
                # Varying only mass does not change angular dynamics in free space.
                self.assertEqual(case["body_rate_rmse_radps"] == 0, name == "mass_scale")


if __name__ == "__main__":
    unittest.main()

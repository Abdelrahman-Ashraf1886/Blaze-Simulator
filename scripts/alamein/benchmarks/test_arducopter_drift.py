"""Regression checks for the P07 controlled SITL gyro experiment."""
import math
from types import SimpleNamespace as Msg
import unittest

from arducopter_drift import ORDER, contrast, ground_gyro, matched_settings
from arducopter_score import check_gyro_drift


def parameter(speed, stamp=2_000_000):
    return Msg(TimeUS=stamp, Name="SIM_DRIFT_SPEED", Value=speed)


class GyroControl(unittest.TestCase):
    def test_acceptance_rejects_control_and_later_edits(self):
        check_gyro_drift([parameter(.050000000745)], False)
        check_gyro_drift([parameter(0)], True)
        for values in ([], [parameter(0)], [parameter(.05), parameter(0, 55_000_000)]):
            with self.assertRaisesRegex(ValueError, "SIM_DRIFT_SPEED"):
                check_gyro_drift(values, False)
        with self.assertRaisesRegex(ValueError, "SIM_DRIFT_SPEED"):
            check_gyro_drift([parameter(.05)], True)

    def test_only_drift_may_differ_at_startup(self):
        pack = Msg(TimeUS=2_000_000, Name="BATT_CAPACITY", Value=5200)
        baseline, speed = matched_settings([pack, parameter(.05)], None)
        self.assertEqual(speed, .05)
        self.assertEqual(matched_settings([pack, parameter(0)], baseline), (baseline, 0))
        pack.Value = 3300
        with self.assertRaisesRegex(ValueError, "startup"):
            matched_settings([pack, parameter(0)], baseline)
        with self.assertRaisesRegex(ValueError, "Missing initial"):
            matched_settings([pack, parameter(0, 50_000_000)], baseline)

    def test_ramp_units_gaps_health_and_nonfinite_values(self):
        records = []
        for stamp in range(5_000_000, 40_000_000, 40_000):
            ramp = math.radians(.05 * stamp / 60_000_000)
            records.append(Msg(TimeUS=stamp, I=0, GH=1, AH=1, EG=0, EA=0,
                               GyrX=ramp+.01, GyrY=-ramp, GyrZ=0))
        self.assertEqual(ground_gyro(records)["groundGyroXYZDegPerSecPerMin"], [.05, -.05, 0])
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            ground_gyro(records[1:])
        records[5].EG = 1
        with self.assertRaisesRegex(ValueError, "Unhealthy"):
            ground_gyro(records)
        records[5].EG, records[5].GyrX = 0, math.nan
        with self.assertRaisesRegex(ValueError, "Invalid"):
            ground_gyro(records)

    def test_comparison_uses_both_pairs_and_reports_regressions(self):
        flights = {key: dict(touchdownOffsetM=x) for key, x in zip(ORDER, [8, 1, 3, 12], strict=True)}
        self.assertEqual(contrast(flights)["reductionPct"], 80)
        flights["zero-2"]["touchdownOffsetM"] = 21
        self.assertEqual(contrast(flights)["reductionPct"], -10)
        for case in ("default-1", "default-2"):
            flights[case]["touchdownOffsetM"] = 0
        with self.assertRaisesRegex(ValueError, "No baseline"):
            contrast(flights)


if __name__ == "__main__":
    unittest.main()

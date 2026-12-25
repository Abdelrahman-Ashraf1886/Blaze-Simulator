"""Regression checks for the isolated, calibrated P07 cold-start profile."""

from types import SimpleNamespace as Msg
import unittest

from arducopter_thermal import (
    ACC_COEFFS, ORDER, check_imu, check_outage, check_profile, contrast, fit, settings,
)


def records():
    for i in range(5700):
        t = 25.005 + 10.6 * i / 5699
        x = t - 35
        y = (3000 + 440*x + 18*x*x + .5*x*x*x) * 1e-6
        yield Msg(TimeUS=2_001_000 + i*40000, I=0, GH=1, AH=1, EG=0, EA=0,
                  T=t, GyrX=y, GyrY=-y, GyrZ=.5*y, AccX=0., AccY=0., AccZ=-9.81)


def params(items):
    return [Msg(TimeUS=2_015_000, Name=k, Value=v) for k, v in items.items()]


class Thermal(unittest.TestCase):
    def test_sensor_frame_sign_scaling_and_powers(self):
        profile, stats = fit(list(records()))
        self.assertEqual(stats["samples"], 5700)
        for order, k in enumerate((440, 18, .5), 1):
            for axis, expected in zip("XYZ", (k, -k, k/2)):
                self.assertEqual(profile[f"INS_TCAL1_GYR{order}_{axis}"], expected)
        self.assertNotIn("SIM_DRIFT_SPEED", profile)
        self.assertNotIn("EK3_MAG_CAL", profile)
        # Logging may continue for several seconds to flush DataFlash.
        self.assertEqual((profile, stats), fit([*records(), Msg(TimeUS=230000000, I=0)]))

    def test_motion_invalid_or_missing_imu_data(self):
        for field, value in (("GyrX", .2), ("GyrZ", float("nan")), ("GH", 0), ("AccX", .1),
                             ("TimeUS", 99), ("T", 40)):
            data = list(records())
            setattr(data[100], field, value)
            with self.subTest(field=field), self.assertRaises(ValueError):
                fit(data)
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            fit(list(records())[:-3])
        for data in ([], [Msg(I=0, T=36)]):
            with self.assertRaises(ValueError):
                check_imu(data)

    def test_baseline_and_estimator_changes_are_isolated(self):
        profile = dict(fit(list(records()))[0], EK3_MAG_CAL=2)
        base = dict(SIM_DRIFT_SPEED=.05, SIM_DRIFT_TIME=5, EK3_MAG_CAL=3, INS_TCAL1_ENABLE=0, FS_EKF_ACTION=1)
        self.assertIsNone(settings("baseline", profile))
        thermal = settings("thermal-only", profile)
        self.assertNotIn("EK3_MAG_CAL", thermal)
        self.assertEqual(settings("corrected-1", profile), settings("corrected-2", profile))
        actual = {**base, **ACC_COEFFS, **profile}
        check_profile(params(actual), base, profile)
        for name in ("SIM_DRIFT_SPEED", "EK3_MAG_CAL", "FS_EKF_ACTION", "INS_TCAL1_GYR1_X"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                check_profile(params({**actual, name: 0}), base, profile)
        late = Msg(TimeUS=5000000, Name="EK3_MAG_CAL", Value=3)
        with self.assertRaises(ValueError):
            check_profile([*params(actual), late], base, profile)

    def test_exact_18_seconds_and_90_unique_consecutive_samples(self):
        samples = [Msg(I=0, TimeUS=61285000+i*200000, Status=1 if i < 90 else 6) for i in range(91)]
        check_outage(samples)
        for invalid in (samples[:-1], samples[1:], samples[:4]+samples[5:],
                        [*samples[:-1], Msg(I=0, TimeUS=79485000, Status=6)]):
            with self.assertRaises(ValueError):
                check_outage(invalid)

    def test_each_corrected_flight_must_pass(self):
        cases = {k: dict(touchdownOffsetM=.13, traceSha256=k) for k in ORDER}
        cases["baseline"]["touchdownOffsetM"] = 10.
        self.assertTrue(contrast(cases)["underHalfMetreAndImproved"])
        cases["corrected-2"]["touchdownOffsetM"] = .51
        self.assertFalse(contrast(cases)["underHalfMetreAndImproved"])
        cases["corrected-2"] = cases["corrected-1"]
        with self.assertRaises(ValueError):
            contrast(cases)


if __name__ == "__main__":
    unittest.main()

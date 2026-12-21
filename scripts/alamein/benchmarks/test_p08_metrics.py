"""Synthetic arithmetic controls for the P08 scoring functions."""
import json
import math
import unittest

import numpy as np

from p08_metrics import hover, motor, power, rates, thrust, trajectory


class Metrics(unittest.TestCase):
    def test_hover_uses_elapsed_time_and_inclusive_limit(self):
        result = hover([4, 5, 8], [.4]*3, [.35, .43, .43])
        self.assertAlmostEqual(result["simulation_mean"], .42)
        self.assertTrue(result["passed"])
        self.assertFalse(hover([0, 1], [.4]*2, [.421]*2)["passed"])
        for bad in ([0, 0], [0, 1.01], [-.01, .4], [1e-11]*2):
            with self.assertRaises(ValueError):
                hover([0, 1], bad, [.4]*2)

    def test_static_points_keep_zero_and_signed_bias_magnitude(self):
        result = thrust([0, 2, 4], [.1, 1, 5])
        self.assertEqual(result["absolute_error_n"], [.1, 1., 1.])
        self.assertEqual(result["relative_error"], [None, .5, .25])
        self.assertNotIn("passed", result)
        with self.assertRaises(ValueError):
            thrust([1], [-1])

    def test_rise_interpolates_from_nonzero_idle_on_each_curve(self):
        t = np.arange(101) * .001
        def ramp(width):
            return 1000 + 4000 * np.clip((t - .021) / width, 0, 1)
        result = motor(t, ramp(.04), .8 * ramp(.044))
        self.assertAlmostEqual(result["reference_rise_s"], .032)
        self.assertAlmostEqual(result["simulation_rise_s"], .0352)
        self.assertTrue(result["passed"])
        self.assertFalse(motor(t, ramp(.04), ramp(.045))["passed"])
        for bad in (np.ones_like(t), ramp(.04)[::-1], t, -ramp(.04)):
            with self.assertRaises(ValueError):
                motor(t, bad, ramp(.04))

    def test_rates_per_axis_signed_step_last_entry_and_yaw_wrap(self):
        t = np.arange(11)
        ref = np.ones((11, 3)) * [1, -2, .1]
        ref[:2] = 0
        sim = ref.copy()
        sim[3, 1] = -2.2
        sim[6, 1] = -2.08
        sim[:, 0] += .1
        yaw = np.deg2rad([179] + [-179]*10)
        result = rates(t, ref, sim, np.zeros(len(t)), yaw)
        self.assertTrue(result["passed"])
        self.assertAlmostEqual(result["yaw_drift_rad"], math.radians(2))
        self.assertIsNone(result["axes"]["roll"]["step"]["simulation"]["settling_s"])
        step = result["axes"]["pitch"]["step"]["simulation"]
        self.assertAlmostEqual(step["settling_s"], 6.5)
        self.assertAlmostEqual(step["overshoot"], .10)
        self.assertAlmostEqual(result["axes"]["pitch"]["nrmse"], math.sqrt((.1**2 + .04**2)/11))
        json.dumps(result, allow_nan=False)
        sim[:, 2] += .011
        self.assertFalse(rates(t, ref, sim)["passed"])
        with self.assertRaises(ValueError):
            rates(t, ref, sim, yaw)
        ref[:, 1] = 0
        with self.assertRaisesRegex(ValueError, "pitch"):
            rates(t, ref, sim)

    def test_power_integrates_simultaneous_samples_and_signed_current(self):
        t = [0, 1, 3]
        result = power(t, [2, 4, -1], [2.2, 4.4, -1.1], [10, 9, 11], [10]*3)
        self.assertEqual(result["reference_charge_c"], 6)
        self.assertEqual(result["reference_energy_j"], 53)
        self.assertAlmostEqual(result["simulation_energy_j"], 66)
        self.assertAlmostEqual(result["voltage_rmse_v"], math.sqrt(2/3))
        self.assertTrue(result["passed"])
        self.assertFalse(power(t, [2]*3, [2.21]*3, [10]*3, [10]*3)["passed"])
        with self.assertRaises(ValueError):
            power(t, [0]*3, [1]*3, [10]*3, [10]*3)

    def test_trajectory_wraps_heading_and_preserves_clock_and_offsets(self):
        origin = np.zeros((2, 3))
        pos = [[1, 0, 0], [0, 3, 4]]
        vel = [[-2, 0, 0], [0, 0, 0]]
        result = trajectory([10, 12], origin, pos, origin, vel,
                            np.deg2rad([0, 179]), np.deg2rad([0, -179]))
        self.assertAlmostEqual(result["position_rmse_m"], math.sqrt(13))
        self.assertEqual(result["position_peak_m"], 5.)
        self.assertEqual(result["position_peak_time_s"], 12.)
        self.assertEqual(result["velocity_peak_time_s"], 10.)
        self.assertAlmostEqual(result["heading_peak_rad"], math.radians(2))
        self.assertNotIn("passed", result)
        json.dumps(result, allow_nan=False)

    def test_bad_clocks_shapes_and_nonfinite_rejected(self):
        for bad in ([], [0], [0, 0], [1, 0], [0, math.inf], [[0], [1]]):
            with self.assertRaises(ValueError):
                hover(bad, [.4]*2, [.4]*2)
        for bad in ([1], [math.nan, 1], [0, math.inf], [1e308]*2, ["0", "1"], [[0], [1]]):
            with self.assertRaises(ValueError):
                power([0, 1], [2]*2, bad, [10]*2, [10]*2)
        with self.assertRaises(ValueError):
            rates([0, 1], [[0]*3, [1]*3], [[0], [1]])


if __name__ == "__main__":
    unittest.main()

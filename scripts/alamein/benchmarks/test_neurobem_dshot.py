"""Synthetic regression checks for the separate DShot telemetry comparison."""

import math
import unittest
from unittest.mock import patch

import numpy as np

import neurobem_dshot as d


class Dshot(unittest.TestCase):
    def test_scale_and_armed_codes(self):
        self.assertAlmostEqual(700 * d.RAD_PER_COUNT, 10_000 * math.tau / 60)
        x = d.features(np.array([16.]), np.array([[157, 158, 1000, 2047]]))
        self.assertEqual(x.shape, (1, 4, 3))
        np.testing.assert_allclose(x[0, 3], [16, 16, 16])
        with self.assertRaisesRegex(ValueError, "armed"):
            d.features(np.asarray([16.]), np.asarray([[0, 0, 0, 0]]))

    def test_irregular_clock_and_no_future_commands(self):
        t = np.array([0., .001, .003, .004])
        targets = np.array([[1.], [2.], [3.], [4.]])
        y = d.lag(t, targets, 20)
        self.assertAlmostEqual(y[0, 0], 1)
        self.assertAlmostEqual(y[1, 0], 1)
        self.assertAlmostEqual(y[2, 0], 2 - math.exp(-.002/.020))
        targets[2:] = -4.
        np.testing.assert_allclose(d.lag(t, targets, 20)[:3], y[:3])
        with self.assertRaises(ValueError):
            d.lag(np.zeros_like(t), targets, 20)

    def test_recovers_known_time_constant_and_rejects_test_dates(self):
        t = np.arange(1000) * .001
        codes = np.random.default_rng(8).integers(158, 2048, size=(len(t), 4))
        volt = np.linspace(16., 14., len(t))
        weights = [0.2, 40., 150.]
        speed = d.lag(t, d.features(volt, codes) @ weights, 20)
        data = t, volt, codes, speed
        fit = d.calibrate([("2021-02-03", data)])
        self.assertEqual(fit["lag_ms"], 20)
        np.testing.assert_allclose(fit["candidates"][20]["weights"], weights, atol=1e-7)
        with self.assertRaisesRegex(ValueError, "calibration day"):
            d.calibrate([("2021-02-23", data)])

    def test_replay_payload_has_no_measured_speed(self):
        t = np.array([0., .001])
        v = np.array([16., 15.])
        codes = np.full((2, 4), 168.)
        with patch.object(d.subprocess, "check_output", return_value=codes.astype("<f8").tobytes()) as check:
            d.response("engine", t, v, codes)
            sent = np.frombuffer(check.call_args.kwargs["input"], dtype="<f8").reshape(2, -1)
            np.testing.assert_array_equal(sent, np.column_stack(([.001, .001], v, codes)))
            check.return_value = b""
            with self.assertRaisesRegex(ValueError, "Incomplete"):
                d.response("engine", t, v, codes)


if __name__ == "__main__":
    unittest.main()

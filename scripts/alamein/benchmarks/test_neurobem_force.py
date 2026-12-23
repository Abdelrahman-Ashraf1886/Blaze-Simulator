"""Offline checks for the calibrated rotor replay. No external dataset needed."""

import json
import unittest
from unittest.mock import patch

import numpy as np

import neurobem_force as nf


def trace(count=20):
    table = np.zeros((count, 11))
    table[:, 0] = np.arange(count) * nf.DT
    table[:, 1:5] = 1000 + np.arange(count)[:, None]
    return table


class Force(unittest.TestCase):
    def test_no_target_leakage(self):
        raw = np.zeros((20, 29))
        raw[:, [0, 20, 21, 22, 23, 14, 15, 16, 4, 5, 6]] = trace()
        reference = nf.inputs(raw)
        raw[:, [1, 2, 3, 7, 8, 9, 10, 11, 12, 13, 17, 18, 19, 24, 25, 26, 27, 28]] = 42
        np.testing.assert_array_equal(nf.inputs(raw), reference)
        with self.assertRaisesRegex(ValueError, "calibration day"):
            nf.calibrate(None, ["2021-02-18-16-53-35_seg_2"])

    def test_no_future_or_cross_segment_history(self):
        data = trace()
        features = nf.basis(data, True)
        np.testing.assert_array_equal(features[:12], nf.basis(data[:12], True))
        np.testing.assert_array_equal(nf.basis(data[12:], True)[0, len(nf.TERMS)-1:], 0)
        self.assertAlmostEqual(features[1, len(nf.TERMS)-1], .4)
        self.assertAlmostEqual(features[1, len(nf.TERMS)], .001)
        self.assertAlmostEqual(features[2, len(nf.TERMS)], .0016)

    def test_missing_nonfinite_or_negative_measurements(self):
        for index, value in [(0, 1.), (1, -2.), (5, np.nan), (7, np.inf)]:
            data = trace()
            data[3, index] = value
            with self.assertRaises(ValueError):
                nf.basis(data)
        with self.assertRaises(ValueError):
            nf.basis(trace()[:2])
        with self.assertRaises(ValueError):
            nf.solve(np.eye(3), -np.ones(3))

    def test_profile_verification_and_marginal_bounds(self):
        profile = json.loads(nf.PROFILE.read_text())
        nf.check_profile(profile, profile)
        with self.assertRaises(ValueError):
            nf.check_profile(profile, dict(profile, lower=[0.]*8))
        data = trace()
        data[-1, 1] = 100
        data[0, 9] = 16
        data[5, 1:5] += 100
        inside = nf.envelope(data, nf.basis(data), profile)
        self.assertEqual(np.where(~inside)[0].tolist(), [0, 5, 6, 19])

    def test_wrong_or_missing_rust_values_fail(self):
        data = trace()
        features = nf.basis(data)
        profile = json.loads(nf.PROFILE.read_text())
        with patch.object(nf.subprocess, "run") as run:
            for result in (np.zeros((19, 2)), np.ones((20, 2))):
                run.return_value.stdout = result.astype("<f8").tobytes()
                with self.assertRaisesRegex(ValueError, "Rust"):
                    nf.replay(nf.PROFILE, data, features, profile)

    def test_both_limits_apply_to_each_whole_flight(self):
        for prediction, valid in [([.2, -.2], True), ([1.1, -1.1], False), ([-.6, -.6], False)]:
            row = nf.measure("a", np.asarray(prediction), np.zeros(2))
            self.assertEqual(row["samples"], 2)
            self.assertEqual(row["within_diagnostic_limits"], valid)


if __name__ == "__main__":
    unittest.main()

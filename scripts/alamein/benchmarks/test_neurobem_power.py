"""Exercise the external power scorer with the stored evidence and small analytic traces."""

import hashlib
import json
from pathlib import Path
import unittest

import numpy as np

from neurobem_power import MANIFEST, calibration_blocks, score


class PowerReplay(unittest.TestCase):
    def test_charge_uses_full_clock_and_integrated_prediction(self):
        t = np.array([0.0, 0.1, 1.0])
        current = np.array([0.0, 2.0, 2.0])
        volts = np.array([12.0, 11.0, 11.0])
        result = score((t, volts, current, None), (volts, current, [0, 0.1, 2.09]))
        self.assertEqual(result["chargeC"], 1.9)
        self.assertAlmostEqual(result["signedErrorPct"], 10)
        self.assertTrue(result["within10pct"])
        self.assertAlmostEqual(result["measuredWh"], 20.9 / 3600, places=6)
        self.assertFalse(score((t, volts, current, None), (volts, current, [0, 0.1, 2.091]))["within10pct"])

    def test_partial_bins_do_not_enter_fit(self):
        t = np.array([0, 0.03, 0.1, 0.16, 0.2, 0.22])
        duty = np.zeros((len(t), 4))
        v = np.array([12, 10, 11, 9, 50, 50])
        result = calibration_blocks((t, v, v, duty))
        np.testing.assert_equal(result[:, 0], [11, 10])

    def test_stored_evaluation_includes_every_pinned_flight(self):
        file = Path(__file__).resolve().parents[3] / "documentation/alamein/evidence/P08/neurobem-power.json"
        report = json.loads(file.read_text())
        names = report["calibrationFlights"] + list(report["heldOut"])
        self.assertEqual((len(set(names)), len(report["heldOut"])), (50, 13))
        files = report["logSha256"]
        self.assertEqual(set(files), {f"raw_data/{n}.BFL" for n in names})
        digest = hashlib.sha256("".join(f"{n} {files[n]}\n" for n in sorted(files)).encode()).hexdigest()
        self.assertEqual(digest, MANIFEST)
        for flight in report["heldOut"].values():
            error = 100 * (flight["predictedC"] / flight["chargeC"] - 1)
            self.assertAlmostEqual(error, flight["signedErrorPct"], places=4)
            self.assertEqual(flight["within10pct"], abs(error) <= 10)
        self.assertEqual(
            report["flightsWithin10pct"], sum(x["within10pct"] for x in report["heldOut"].values())
        )


if __name__ == "__main__":
    unittest.main()

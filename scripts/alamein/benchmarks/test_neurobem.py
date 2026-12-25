"""Offline invariants. Run python3 -B scripts/alamein/benchmarks/test_neurobem.py."""

from io import BytesIO
import math
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from neurobem import kinematic_rmse, specific_force_check
from neurobem import G0, HEADER, PREFIX, bootstrap, evaluate, read_segment, score, split, verify

CAL = "2021-02-03-12-00-00_seg_1"
HOLD = "2021-02-23-12-00-00_seg_2"


def fixture(omega=1000.0, force_z=9.81):
    lines = [HEADER]
    for t in (0, 0.0025, 0.005):
        row = [0] * 29
        row[0], row[10], row[13] = t, 1, force_z
        row[20:24] = [omega] * 4
        lines.append(",".join(map(str, row)))
    return "\n".join(lines)


def archive(calibration, held_out):
    stream = BytesIO()
    with ZipFile(stream, "w") as z:
        z.writestr(PREFIX + CAL + ".csv", calibration)
        z.writestr(PREFIX + HOLD + ".csv", held_out)
        z.writestr(PREFIX + HOLD[:-1] + "1.csv", "sibling segment must never be read")
    return ZipFile(stream)


class NeuroBEM(unittest.TestCase):
    def test_motion_check_keeps_cross_term_and_does_not_gate_holdouts(self):
        with archive(fixture(), fixture(force_z=11.81)) as data:
            rows = [list(r) for r in read_segment(data, HOLD)]
            self.assertAlmostEqual(kinematic_rmse(rows), 2)
            with self.assertRaisesRegex(ValueError, "FLU"):
                specific_force_check(rows)
            rows[1][4], rows[1][15] = 0.5, 2
            rows[2][16] = 0.005
            self.assertAlmostEqual(kinematic_rmse(rows), 0)
            with self.assertRaisesRegex(ValueError, "three"):
                kinematic_rmse(rows[:2])

    def test_known_fit_without_holdout_leakage(self):
        for force, passes in [(9.81, True), (15.0, False)]:
            with archive(fixture(), fixture(force_z=force)) as data:
                result = evaluate(data, [HOLD])
            fit, check = result["calibration"], result["evaluation"]
            self.assertEqual(fit["samples"], 3)
            self.assertAlmostEqual(fit["kT_over_mass"], 9.81 / 4_000_000)
            self.assertEqual(fit["max_gap_ms"], 2.5)
            self.assertAlmostEqual(fit["rpm"][0], 1000 * 60 / math.tau)
            self.assertEqual(check["within_limits"], int(passes))
            self.assertAlmostEqual(check["bias_g"]["mean"], (9.81 - force) / G0)

    def test_missing_duplicate_and_same_day_fail(self):
        with archive(fixture(), fixture()) as data:
            for testset in ([], [CAL], [HOLD, HOLD], [HOLD, HOLD[:-1] + "1"], [HOLD + "9"]):
                with self.subTest(testset=testset), self.assertRaises(ValueError):
                    split(data.namelist(), testset)

    def test_invalid_sample_or_wrong_convention_fails(self):
        for text in [fixture(omega=-1), fixture(force_z=math.nan),
                     fixture().replace("mot 1", "rpm 1"), fixture().replace("0.005,", "0.0025,")]:
            with archive(text, fixture()) as data, self.assertRaises(ValueError):
                read_segment(data, CAL)
        for text in [fixture(omega=0), fixture(force_z=0)]:
            with archive(text, fixture()) as data, self.assertRaises(ValueError):
                evaluate(data, [HOLD])

    def test_changed_release_rejected(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "testset.txt"
            path.write_text(HOLD, encoding="ascii")
            with self.assertRaises(ValueError):
                verify(path, "0" * 64)

    def test_bias_and_rms_can_fail_separately(self):
        for residuals in ((0.06, 0.06), (0.11, -0.11)):
            stats = score(HOLD, [(G0, G0 * (1 - e)) for e in residuals], 1)
            self.assertFalse(stats["within_diagnostic_limits"])
            self.assertAlmostEqual(stats["rmse_g"], residuals[0])
            self.assertAlmostEqual(stats["bias_g"], sum(residuals) / 2)
        self.assertEqual(bootstrap([1, 3]), dict(mean=2, ci95=[1, 3]))


if __name__ == "__main__":
    unittest.main()

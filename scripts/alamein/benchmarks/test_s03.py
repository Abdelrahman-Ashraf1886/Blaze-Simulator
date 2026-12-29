"""S03 tests on generated measurements. No external archives or packages."""

import csv
import hashlib
import io
import math
from pathlib import Path
import sys
import tempfile
import unittest
from zipfile import ZipFile

import neurobem as nb
from s03_neurobem import run, variants
from s03_output import BINARY, ROOT
from s03_voltage import evaluate

sys.path.insert(0, str(ROOT / "scripts/validation"))
from s03_coefficients import check, verify

HISTORY = BINARY.with_name("p08_force" + BINARY.suffix)
KT = 9.81 / (4 * 500**2)
TRAIN = "2021-02-03-00-00-00_seg_1"
TEST = "2021-02-18-00-00-00_seg_1"
RADIUS = 0.127
RHO = 1.225
TEST_W = 600.0


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def trace(shaft, vz, az):
    stream = io.StringIO()
    output = csv.writer(stream)
    output.writerow(nb.HEADER.split(","))
    for i in range(4):
        row = [0.0] * 29
        row[0], row[10], row[13], row[16] = i / 400, 1.0, az, vz
        row[20:24] = [shaft] * 4
        output.writerow(row)
    return stream.getvalue()


class CoefficientsTest(unittest.TestCase):
    def test_register_matches_source(self):
        self.assertGreater(check(), 0)

    def test_stale_numeric_value_and_removed_symbol_fail(self):
        item = dict(file="source.rs", symbol="COEF", value=0.25, check="const")
        verify(item, lambda _: "const COEF: f64 = 0.25;")
        for text in ("const COEF: f64 = 0.2;", "// const COEF: f64 = 0.25;"):
            with self.subTest(text=text), self.assertRaises(ValueError):
                verify(item, lambda _: text)


class ReplayTest(unittest.TestCase):
    def setUp(self):
        work = self.enterContext(tempfile.TemporaryDirectory(dir=ROOT / "simulation-engine/target"))
        self.root = Path(work)
        self.archive = self.root / "synthetic.zip"
        self.testset = self.root / "testset.txt"
        self.testset.write_text(TEST + "\n", encoding="ascii")

    def fixture(self, vz, specific_force):
        with ZipFile(self.archive, "w") as data:
            data.writestr(nb.PREFIX + TRAIN + ".csv", trace(500, 0.0, 9.81))
            # A sibling and holdout have different speed/force from calibration.
            data.writestr(nb.PREFIX + TEST.replace("seg_1", "seg_2") + ".csv", trace(500, 0.0, 50))
            data.writestr(nb.PREFIX + TEST + ".csv", trace(TEST_W, vz, specific_force))

    def replay(self, config=None):
        return run(self.archive, self.testset, BINARY, HISTORY, self.root / "results", config,
                   synthetic_hashes=(digest(self.archive), digest(self.testset)))

    def test_archive_fit_predict_score_and_plot(self):
        expected = 4 * KT * TEST_W**2
        self.fixture(0.0, expected)
        result = self.replay()
        self.assertEqual(result["status"], "synthetic mechanics check")
        self.assertEqual(result["calibration"]["samples"], 4)
        self.assertAlmostEqual(result["calibration"]["kT_over_mass"], KT, places=15)
        plain, = (row for row in result["per_flight"] if row["model"] == "physical plain")
        self.assertAlmostEqual(plain["rmse_g"], 0.0, places=14)
        self.assertEqual(plain["outside_range_samples"], 4)
        self.assertIn("delta_rmse_g_history", plain)
        self.assertTrue((self.root / "results" / "neurobem.svg").is_file())

    def test_ablation_matches_descent_hand_calculation(self):
        thrust = KT * TEST_W**2
        area = math.pi * RADIUS**2
        vh = math.sqrt(thrust / (2 * RHO * area))
        slope = RHO * area * TEST_W * RADIUS * 0.125 * 5.73 / 4
        # At V = -0.5 s the fit gives v_i = 1.3933125 s, with s the hover inflow of
        # the thrust made: 2 rho A s^2 = thrust - slope (0.8933125 s - vh).
        a, b = 2 * RHO * area, slope * 0.8933125
        made = (-b + math.sqrt(b * b + 4 * a * (thrust + slope * vh))) / (2 * a)
        expected = 4 * a * made**2
        self.fixture(-0.5 * made, expected)
        result = self.replay(dict(source="flight/tests/rotor_aero.rs analytical fixture", mass_kg=1.0,
                                  air_density_kg_m3=RHO, hubs_body_m=[[0, 0, 0]] * 4,
                                  aero=dict(radiusM=RADIUS, descent=True,
                                            blade=dict(solidity=0.125, liftSlopePerRad=5.73))))
        matching, = (row for row in result["per_flight"] if row["model"] == "physical all configured")
        ablated, = (row for row in result["per_flight"] if row["model"] == "minus descent")
        self.assertAlmostEqual(matching["rmse_g"], 0.0, places=13)
        self.assertGreater(ablated["rmse_g"], matching["rmse_g"])
        self.assertLess(ablated["bias_g"], 0)

    def test_enabled_aerodynamics_require_positive_density(self):
        with self.assertRaisesRegex(ValueError, "positive sourced air density"):
            variants(dict(source="synthetic", air_density_kg_m3=0, aero={"descent": True}), KT)

    def test_bad_pin_refused_even_with_valid_zip(self):
        self.fixture(0.0, 9.81)
        with self.assertRaises(ValueError):
            run(self.archive, self.testset, BINARY, HISTORY, self.root / "results",
                synthetic_hashes=("0" * 64, digest(self.testset)))
        self.assertFalse((self.root / "results").exists())


class VoltageTest(unittest.TestCase):
    def test_published_measured_speed_baseline(self):
        result = evaluate(BINARY)
        self.assertAlmostEqual(result["measured_rpm_transfer_rmse_n"],
                               result["published_measured_rpm_baseline"]["rmse_n"], places=5)
        points = [r for r in result["points"] if r["case"] == "transfer 14.8 V"]
        self.assertEqual(len(points), 5)
        self.assertAlmostEqual(max(r["measured_rpm_error_pct"] for r in points), 33.23, places=2)


if __name__ == "__main__":
    unittest.main()

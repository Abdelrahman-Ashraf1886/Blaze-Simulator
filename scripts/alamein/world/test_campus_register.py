"""Unit tests for the Alamein V8 building register and collider coverage audit."""

import copy
import csv
import io
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

WORLD_DIR = Path(__file__).resolve().parent
if str(WORLD_DIR) not in sys.path:
    sys.path.insert(0, str(WORLD_DIR))

import campus_register

EXPECTED_IDS = [
    "B1", "LOG", "A1", "A2", "A4", "F", "AI", "M", "G",
    "W1", "W2", "D1", "D2", "D3", "D4", "H", "S1", "S2", "S3",
    "N1", "N2", "S4", "E1", "E2", "E3", "E4", "E5", "Y",
]


class CoverageTests(unittest.TestCase):
    def setUp(self):
        self.register = campus_register.load_register(campus_register.DEFAULT_REGISTER)
        self.colliders = campus_register.load_colliders(campus_register.DEFAULT_COLLIDERS)

    def test_real_register_and_colliders_pass(self):
        rows = campus_register.audit(self.register, self.colliders)
        self.assertEqual([b["id"] for b in self.register["buildings"]], EXPECTED_IDS)
        self.assertEqual([r["id"] for r in rows], EXPECTED_IDS)

        by_id = {r["id"]: r for r in rows}
        b1 = by_id["B1"]
        self.assertEqual(b1["collider_count"], 126)
        self.assertAlmostEqual(b1["top_m"], 25.86, delta=0.01)
        self.assertAlmostEqual(b1["bottom_m"], 0.0, delta=0.01)
        self.assertEqual(b1["distance_from_b1_m"], 0.0)

        for empty_id in ("S4", "Y"):
            row = by_id[empty_id]
            self.assertEqual(row["collider_count"], 0)
            self.assertEqual(row["zones"], [])
            self.assertIsNone(row["top_m"])
            self.assertIsNone(row["bottom_m"])
            self.assertIsNone(row["distance_from_b1_m"])

        for row in rows:
            if row["id"] not in ("S4", "Y"):
                self.assertGreater(row["collider_count"], 0)
                self.assertGreater(row["top_m"], row["bottom_m"])
                self.assertGreater(row["max_east_m"], row["min_east_m"])
                self.assertGreater(row["max_north_m"], row["min_north_m"])
                self.assertGreaterEqual(row["distance_from_b1_m"], 0.0)

    def test_confidence_policy_and_last_reviewed_null(self):
        for entry in self.register["buildings"]:
            with self.subTest(building=entry["id"]):
                self.assertIsNone(entry["last_reviewed"])
                if not entry["sources"]:
                    self.assertIn(entry["confidence"], ("v8-assumption", "user-described"))

    def test_yawed_box_footprint_and_cylinder(self):
        reg = copy.deepcopy(self.register)
        for entry in reg["buildings"]:
            entry["zones"] = []
        reg["buildings"][0]["zones"] = ["Z_BOX"]
        reg["buildings"][1]["zones"] = ["Z_CYL"]
        reg["areas"] = []

        # 3-4-5 triangle angle: cos(yaw) = 0.8, sin(yaw) = 0.6.
        # Box half-extents hx=5.0, hy=2.0, hz=3.0 around (10, 20, 5):
        # dx_max = 5*0.8 + 2*0.6 = 5.2 -> east [4.8, 15.2]
        # dy_max = 5*0.6 + 2*0.8 = 4.6 -> north [15.4, 24.6]
        colliders = [
            {
                "id": "box-0",
                "zone": "Z_BOX",
                "kind": "wall",
                "type": "box",
                "center": [10.0, 20.0, 5.0],
                "size": [10.0, 4.0, 6.0],
                "yaw": math.atan2(3.0, 4.0),
            },
            {
                "id": "cyl-0",
                "zone": "Z_CYL",
                "kind": "post",
                "type": "cylinder",
                "center": [13.0, 24.0, 3.0],
                "radius": 1.5,
                "height": 6.0,
            },
        ]
        rows = {r["id"]: r for r in campus_register.audit(reg, colliders)}
        b1 = rows["B1"]
        self.assertEqual(b1["collider_count"], 1)
        self.assertAlmostEqual(b1["min_east_m"], 4.8, delta=1e-12)
        self.assertAlmostEqual(b1["max_east_m"], 15.2, delta=1e-12)
        self.assertAlmostEqual(b1["min_north_m"], 15.4, delta=1e-12)
        self.assertAlmostEqual(b1["max_north_m"], 24.6, delta=1e-12)
        self.assertAlmostEqual(b1["center_east_m"], 10.0, delta=1e-12)
        self.assertAlmostEqual(b1["center_north_m"], 20.0, delta=1e-12)
        self.assertAlmostEqual(b1["bottom_m"], 2.0, delta=1e-12)
        self.assertAlmostEqual(b1["top_m"], 8.0, delta=1e-12)
        self.assertAlmostEqual(b1["distance_from_b1_m"], 0.0, delta=1e-12)

        log = rows["LOG"]
        self.assertAlmostEqual(log["min_east_m"], 11.5, delta=1e-12)
        self.assertAlmostEqual(log["max_east_m"], 14.5, delta=1e-12)
        self.assertAlmostEqual(log["min_north_m"], 22.5, delta=1e-12)
        self.assertAlmostEqual(log["max_north_m"], 25.5, delta=1e-12)
        self.assertAlmostEqual(log["bottom_m"], 0.0, delta=1e-12)
        self.assertAlmostEqual(log["top_m"], 6.0, delta=1e-12)
        self.assertAlmostEqual(log["distance_from_b1_m"], 5.0, delta=1e-12)

    def test_missing_and_unused_zones_rejected(self):
        missing_area = copy.deepcopy(self.register)
        missing_area["areas"] = [a for a in missing_area["areas"] if a["zone"] != "Site"]
        with self.assertRaises(ValueError):
            campus_register.audit(missing_area, self.colliders)

        unused_zone = copy.deepcopy(self.register)
        unused_zone["areas"].append({
            "zone": "Nonexistent_Zone",
            "kind": "site",
            "note": "No colliders exist for this zone.",
        })
        with self.assertRaises(ValueError):
            campus_register.audit(unused_zone, self.colliders)

    def test_invalid_registers_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "register.json"

            def load_obj(obj):
                path.write_text(json.dumps(obj), encoding="utf-8")
                return campus_register.load_register(path)

            dup_building_zone = copy.deepcopy(self.register)
            dup_building_zone["buildings"][0]["zones"].append("LOG")

            dup_area_zone = copy.deepcopy(self.register)
            dup_area_zone["buildings"][21]["zones"].append("Site")

            extra_root_key = copy.deepcopy(self.register)
            extra_root_key["extra"] = True

            extra_building_key = copy.deepcopy(self.register)
            extra_building_key["buildings"][0]["extra"] = 1

            extra_area_key = copy.deepcopy(self.register)
            extra_area_key["areas"][0]["extra"] = 1

            bad_interior = copy.deepcopy(self.register)
            bad_interior["buildings"][0]["interior"] = "full"

            bad_state = copy.deepcopy(self.register)
            bad_state["buildings"][0]["state"] = "planned"

            bad_confidence = copy.deepcopy(self.register)
            bad_confidence["buildings"][0]["confidence"] = "confirmed"

            bad_area_kind = copy.deepcopy(self.register)
            bad_area_kind["areas"][0]["kind"] = "unknown"

            extra_building = copy.deepcopy(self.register)
            extra_building["buildings"].append({
                "id": "X1",
                "use": None,
                "zones": [],
                "interior": "none",
                "state": "unconfirmed",
                "confidence": "v8-assumption",
                "sources": [],
                "last_reviewed": None,
                "note": "Unexpected 29th building entry.",
            })

            cases = (
                ("duplicate_building_zone", dup_building_zone),
                ("duplicate_area_zone", dup_area_zone),
                ("extra_root_key", extra_root_key),
                ("extra_building_key", extra_building_key),
                ("extra_area_key", extra_area_key),
                ("bad_interior", bad_interior),
                ("bad_state", bad_state),
                ("bad_confidence", bad_confidence),
                ("bad_area_kind", bad_area_kind),
                ("twenty_ninth_building", extra_building),
            )
            for label, bad in cases:
                with self.subTest(case=label), self.assertRaises(ValueError):
                    load_obj(bad)

    def test_cli_table_and_csv(self):
        table_res = subprocess.run(
            [sys.executable, "-B", campus_register.__file__],
            text=True, capture_output=True, timeout=15,
        )
        self.assertEqual(table_res.returncode, 0, table_res.stderr)
        lines = table_res.stdout.strip().splitlines()
        self.assertEqual(len(lines), 29)
        self.assertEqual([line.split()[0] for line in lines[1:]], EXPECTED_IDS)

        csv_res = subprocess.run(
            [sys.executable, "-B", campus_register.__file__, "--csv"],
            text=True, capture_output=True, timeout=15,
        )
        self.assertEqual(csv_res.returncode, 0, csv_res.stderr)
        parsed = list(csv.DictReader(io.StringIO(csv_res.stdout)))
        self.assertEqual([row["id"] for row in parsed], EXPECTED_IDS)
        self.assertAlmostEqual(float(parsed[0]["top_m"]), 25.86, delta=0.01)


if __name__ == "__main__":
    unittest.main()

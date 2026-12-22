"""Offline unit tests for the ideal rectified stereo rig model."""

import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

VISION_DIR = Path(__file__).resolve().parent
if str(VISION_DIR) not in sys.path:
    sys.path.insert(0, str(VISION_DIR))

import stereo

RIG_PATH = VISION_DIR / "rig-640.json"


def quat_to_matrix(xyzw):
    x, y, z, w = xyzw
    return (
        (1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)),
        (2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)),
        (2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)),
    )


def matvec(mat, vec):
    return tuple(sum(a * b for a, b in zip(row, vec)) for row in mat)


class StereoTests(unittest.TestCase):
    def setUp(self):
        self.rig = stereo.load_rig(RIG_PATH)
        self.info = stereo.camera_info(self.rig)

    def test_grid_reprojection_and_disparity_depth(self):
        w, h = self.rig["width"], self.rig["height"]
        f = w / (2.0 * math.tan(math.radians(self.rig["horizontal_fov_deg"]) / 2.0))
        cx, cy = (w - 1) / 2.0, (h - 1) / 2.0
        baseline = self.rig["baseline_m"]
        xs = [(col - 4.0) * 0.1 for col in range(9)]
        ys = [(row - 2.5) * 0.1 for row in range(6)]

        for z in (2.0, 5.0, 10.0):
            errors = []
            for x in xs:
                for y in ys:
                    ul, vl = stereo.project(self.info["left"], (x, y, z))
                    ur, vr = stereo.project(self.info["right"], (x, y, z))
                    ref_ul = f * (x / z) + cx
                    ref_vl = f * (y / z) + cy
                    ref_ur = f * ((x - baseline) / z) + cx
                    ref_vr = f * (y / z) + cy
                    errors.append(math.hypot(ul - ref_ul, vl - ref_vl))
                    errors.append(math.hypot(ur - ref_ur, vr - ref_vr))
                    self.assertAlmostEqual(vl, vr, delta=1e-12)
                    disp = stereo.disparity(ul, ur)
                    self.assertGreater(disp, 0.0)
                    depth = stereo.depth_from_disparity(self.info["right"], disp)
                    self.assertLessEqual(abs(depth - z) / z, 1e-9)
            self.assertLessEqual(sum(errors) / len(errors), 1e-9)

        self.assertIsNone(stereo.project(self.info["left"], (0.0, 0.0, 0.0)))
        self.assertIsNone(stereo.project(self.info["right"], (0.1, 0.2, -1.0)))

    def test_wall_axial_depth(self):
        w, h = self.rig["width"], self.rig["height"]
        f = w / (2.0 * math.tan(math.radians(self.rig["horizontal_fov_deg"]) / 2.0))
        cx, cy = (w - 1) / 2.0, (h - 1) / 2.0
        pixels = [
            ("centre", cx, cy),
            ("left_edge", 0.0, cy),
            ("right_edge", float(w - 1), cy),
            ("top_edge", cx, 0.0),
            ("bottom_edge", cx, float(h - 1)),
            ("top_left", 0.0, 0.0),
            ("top_right", float(w - 1), 0.0),
            ("bottom_left", 0.0, float(h - 1)),
            ("bottom_right", float(w - 1), float(h - 1)),
        ]
        for plane_z in (2.0, 5.0, 10.0):
            for label, u, v in pixels:
                x = plane_z * (u - cx) / f
                y = plane_z * (v - cy) / f
                ray_range = math.hypot(x, y, plane_z)
                if label != "centre":
                    self.assertGreater(ray_range, plane_z)
                with self.subTest(plane_z=plane_z, pixel=label):
                    got = stereo.axial_depth(ray_range, u, v, self.info["left"])
                    self.assertLessEqual(abs(got - plane_z), 1e-9)

    def test_swapping_left_right_gives_negative_disparity(self):
        point = (0.15, -0.05, 4.0)
        ul, _ = stereo.project(self.info["left"], point)
        ur, _ = stereo.project(self.info["right"], point)
        self.assertGreater(stereo.disparity(ul, ur), 0.0)
        swapped = stereo.disparity(ur, ul)
        self.assertLess(swapped, 0.0)
        with self.assertRaises(ValueError):
            stereo.depth_from_disparity(self.info["right"], swapped)
        with self.assertRaises(ValueError):
            stereo.depth_from_disparity(self.info["right"], 0.0)

    def test_check_pair(self):
        cid = stereo.calibration_id(self.rig)
        base = {"step": 10, "timeS": 0.01, "sessionId": "session-a", "calibrationId": cid}
        stereo.check_pair(base, dict(base))
        for key, bad in (
            ("step", 11),
            ("timeS", 0.02),
            ("sessionId", "session-b"),
            ("calibrationId", "0" * 64),
        ):
            with self.subTest(mismatch=key), self.assertRaises(ValueError):
                stereo.check_pair(base, {**base, key: bad})
        for key in ("step", "timeS", "sessionId", "calibrationId"):
            missing = {k: v for k, v in base.items() if k != key}
            with self.subTest(missing=key), self.assertRaises(ValueError):
                stereo.check_pair(base, missing)
            with self.subTest(missing_left=key), self.assertRaises(ValueError):
                stereo.check_pair(missing, base)

    def test_invalid_rigs_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "rig.json"

            def load_text(text):
                path.write_text(text, encoding="utf-8")
                return stereo.load_rig(path)

            nan_text = RIG_PATH.read_text(encoding="utf-8").replace("0.12", "NaN")
            with self.assertRaises(ValueError):
                load_text(nan_text)

            cases = [
                {**self.rig, "extra": 1},
                {k: v for k, v in self.rig.items() if k != "baseline_m"},
                {**self.rig, "distortion": [0.01, 0, 0, 0, 0]},
                {**self.rig, "distortion": [0, 0, 0, 0]},
                {**self.rig, "shutter": "rolling"},
                {**self.rig, "exposure_ms": 1.0},
                {**self.rig, "width": 0},
                {**self.rig, "height": 360.0},
                {**self.rig, "horizontal_fov_deg": 180},
                {**self.rig, "baseline_m": 0},
                {**self.rig, "left_mount": {**self.rig["left_mount"], "camera_to_flu_xyzw": [0, 0, 0, 1.001]}},
                {**self.rig, "left_mount": {**self.rig["left_mount"], "camera_to_flu_xyzw": [-0.5, 0.5, -0.5, 0.50001]}},
                {**self.rig, "left_mount": {**self.rig["left_mount"], "extra": 0}},
            ]
            for index, bad in enumerate(cases):
                with self.subTest(case=index), self.assertRaises(ValueError):
                    load_text(json.dumps(bad))

    def test_quaternion_axis_mapping(self):
        quat = self.rig["left_mount"]["camera_to_flu_xyzw"]
        self.assertAlmostEqual(math.hypot(*quat), 1.0, places=12)
        rot = quat_to_matrix(quat)
        mappings = (
            ((1.0, 0.0, 0.0), (0.0, -1.0, 0.0)),
            ((0.0, 1.0, 0.0), (0.0, 0.0, -1.0)),
            ((0.0, 0.0, 1.0), (1.0, 0.0, 0.0)),
        )
        for optical, expected_flu in mappings:
            for got in (matvec(rot, optical), stereo.rotate_xyzw(quat, optical)):
                for a, b in zip(got, expected_flu):
                    self.assertAlmostEqual(a, b, delta=1e-12)

    def test_calibration_id_changes_with_baseline_and_cli(self):
        cid = stereo.calibration_id(self.rig)
        expected = hashlib.sha256(
            json.dumps(self.rig, sort_keys=True, separators=(",", ":")).encode("ascii")
        ).hexdigest()
        self.assertEqual(cid, expected)
        altered = {**self.rig, "baseline_m": 0.24}
        self.assertNotEqual(cid, stereo.calibration_id(altered))

        result = subprocess.run(
            [sys.executable, "-B", stereo.__file__, str(RIG_PATH)],
            text=True, capture_output=True, timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["calibration_id"], cid)
        self.assertEqual(payload["camera_info"], self.info)


if __name__ == "__main__":
    unittest.main()

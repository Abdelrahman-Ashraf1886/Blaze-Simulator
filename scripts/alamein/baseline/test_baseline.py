"""Unit tests need only Python. Set BLAZE_ALAMEIN_KIT for the V8 integration test."""

import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest import mock

import baseline
import capture_pair


class TraceTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.left = self.root / "a.csv"
        self.right = self.root / "b.csv"
        self.left.write_text("tick,motor.0.throttle,z_m\n0,0,0\n10,0.4,1\n20,0.5,2\n",
                             encoding="utf-8")
        shutil.copyfile(self.left, self.right)

    def test_equal_samples(self):
        result = baseline.compare(self.left, self.right)
        self.assertIsNone(result["first_divergence"])
        self.assertEqual(result["matching_sample_prefix"], 3)

    def test_first_difference_and_absolute_tolerance(self):
        self.right.write_text("tick,motor.0.throttle,z_m\n0,0,0\n10,0.4,1.01\n20,0.4,2\n")
        d = baseline.compare(self.left, self.right)
        self.assertEqual(d["first_divergence"],
                         {"tick": 10, "channel": "z_m", "before": 1.0, "after": 1.01})
        d = baseline.compare(self.left, self.right, atol=.02)
        self.assertEqual(d["first_divergence"]["channel"], "motor.0.throttle")
        self.assertEqual(d["first_divergence"]["tick"], 20)

    def test_missing_tick_or_tail(self):
        for remaining in ("20,0.5,2\n", ""):
            self.right.write_text("tick,motor.0.throttle,z_m\n0,0,0\n" + remaining)
            d = baseline.compare(self.left, self.right)["first_divergence"]
            self.assertEqual((d["tick"], d["channel"]), (10, "tick"))

    def test_bad_traces_are_not_passes(self):
        for payload in ("tick,x\n", "tick,x,x\n1,2,3\n", "tick,x\n1,2\n1,3\n",
                        "tick,x\n1,3\n0,4\n", "tick,x\n0,inf\n", "tick,x\n0,nan\n",
                        "tick,x\n0,\n", "tick,x\n0,1,2\n"):
            self.right.write_text(payload)
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                baseline.trace(self.right)
        with self.assertRaisesRegex(ValueError, "distinct"):
            baseline.compare(self.left, self.left)

    def test_json_scenario_v2_and_null_values(self):
        doc = {"id": 3, "ok": True, "result": {
            "channels": ["motor.0.throttle", "z_m"],
            "samples": {"steps": [0, 10, 20], "rows": [[0, 0], [.4, 1], [.5, 2]]}}}
        received = self.root / "received.json"
        received.write_text(json.dumps(doc))
        self.assertIsNone(baseline.compare(self.left, received)["first_divergence"])
        doc["result"]["samples"]["rows"][0][1] = None
        received.write_text(json.dumps(doc))
        self.assertEqual(baseline.compare(self.left, received)["first_divergence"]["tick"], 0)

    def test_manifest_never_reports_an_undetected_tool_as_present(self):
        repo = Path(__file__).resolve().parents[3]
        with mock.patch.object(baseline, "probe", return_value=None):
            components = baseline.manifest(repo, {})["components"]
        for name in ("rustc", "node", "gpu", "ros2"):
            self.assertEqual(components[name]["status"], "absent", name)
        for name, (version, _, _) in baseline.PINS.items():
            self.assertEqual(components[name]["status"], "pinned-elsewhere", name)
            self.assertEqual(components[name]["pinned"], version)
            self.assertIsNone(components[name]["detected"])
        with tempfile.TemporaryDirectory() as empty, mock.patch.object(baseline, "probe", return_value=None):
            missing = baseline.manifest(Path(empty), {})["components"]
        self.assertEqual(missing["px4"]["status"], "absent")
        self.assertIsNone(missing["rapier"]["detected"])

    def test_command_sequence(self):
        fixture = {"vehicleLoad": {"type": "vehicle.load", "vehicle": {"motors": [{}] * 4}},
                   "scenario": {"requests": [{"type": "scenario.run", "config": {},
                                              "scenario": {"type": "builtin", "name": "balanced_hover"}}]}}
        reqs = [json.loads(x) for x in capture_pair.requests(fixture, 20).splitlines()]
        self.assertEqual([q["type"] for q in reqs], ["hello", "vehicle.load", "scenario.run", "shutdown"])
        self.assertEqual(reqs[2]["config"]["sampleEverySteps"], 20)
        self.assertNotIn("sampleEverySteps", fixture["scenario"]["requests"][0]["config"])
        with self.assertRaises(ValueError):
            capture_pair.requests(fixture, 0)


class AssetTests(unittest.TestCase):
    def test_malformed_colliders(self):
        base = {"id": "pillar", "center": [0, 0, 0], "type": "cylinder", "height": 2, "radius": .1}
        for delta in ({"radius": 0}, {"height": -1}, {"type": "other"}, {"center": [0, 0, float("nan")]}):
            with self.subTest(delta=delta), self.assertRaises(ValueError):
                baseline.check_shape({**base, **delta})

    def test_route_clearance(self):
        points = baseline.ROUTES["Engineering"][1].split()
        data = "point,east_m,north_m,floor_nominal_m,yaw_rad\n" + "".join(
            f"{point},{i},0,0,0\n" for i, point in enumerate(points))
        slab = baseline.check_shape({"id": "floor", "type": "box", "yaw": 0,
                                     "center": [3, 0, -.1], "size": [8, 2, .2]})
        post = baseline.check_shape({"id": "post", "type": "cylinder",
                                     "center": [3, .6, 1], "height": 2, "radius": .1})
        self.assertEqual(baseline.corridor("Engineering", data, [slab])["samples"], 126)
        with self.assertRaisesRegex(ValueError, "hits post"):
            baseline.corridor("Engineering", data, [slab, post])
        with self.assertRaisesRegex(ValueError, "missing floor"):
            baseline.corridor("Engineering", data, [])

    @unittest.skipUnless(os.environ.get("BLAZE_ALAMEIN_KIT"), "set BLAZE_ALAMEIN_KIT for T00.2")
    def test_t00_2_original_and_renamed_texture(self):
        original = Path(os.environ["BLAZE_ALAMEIN_KIT"]).resolve()
        result = baseline.preflight(original)
        self.assertEqual(result["routes"]["Engineering"]["samples"], 537)
        self.assertEqual(result["routes"]["Portal"]["samples"], 841)
        self.assertEqual(result["counts"]["colliders"], 1240)
        with tempfile.TemporaryDirectory() as tmp:
            clone = Path(tmp) / "copy"
            shutil.copytree(original, clone, symlinks=True)
            textures = clone / "Unreal/Textures"
            self.assertTrue(textures.resolve().is_relative_to(clone.resolve()))
            png = textures / "T_ALM_m106358.png"
            png.rename(textures / "hidden-for-test.png")
            with self.assertRaisesRegex(ValueError, r"T_ALM_m106358\.png"):
                baseline.preflight(clone)
            self.assertTrue((original / "Unreal/Textures" / png.name).is_file())
            broken = textures / "hidden-for-test.png"
            with self.assertRaisesRegex(ValueError, "dimensions"):
                baseline.check_png(broken, [0, 0])


if __name__ == "__main__":
    unittest.main()

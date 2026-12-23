"""Offline tests for the Alamein V8 collision preview. No editor or starter kit required."""

import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import world_manifest as wm

ROOT = wm.SOURCE.parents[2]
EXPORT = """
import { createServer } from 'vite'
const app = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true }, logLevel: 'error',
})
try {
  const { TWIN_WORLDS } = await app.ssrLoadModule('/src/domain/twin-worlds.ts')
  const { simEnvironment } = await app.ssrLoadModule('/src/domain/environment.ts')
  const result = simEnvironment(TWIN_WORLDS.alamein.environment)
  if (!result.ok) throw new Error(JSON.stringify(result.missing))
  process.stdout.write(JSON.stringify(result.environment))
} finally {
  await app.close()
}
"""


BOX = {"id": "alm-Test-0", "zone": "Test", "kind": "wall", "type": "box",
       "center": [2, 3, 1], "size": [4, 1, 2], "yaw": .5}
POST = {"id": "alm-Test-1", "zone": "Test", "kind": "post", "type": "cylinder",
        "center": [0, 1, 2], "radius": .3, "height": 4}


class WorldManifestTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node") and (ROOT / "node_modules/vite").is_dir(),
                         "Install the desktop dependencies to compare the TypeScript export")
    def test_real_desktop_export_and_displaced_roof(self):
        environment = json.loads(subprocess.check_output(
            ["node", "--input-type=module", "-e", EXPORT], cwd=ROOT, timeout=45))
        with tempfile.TemporaryDirectory() as temp:
            manifest = Path(temp) / "manifest.json"
            model = Path(temp) / "flight.json"
            _, doc = wm.registered()
            manifest.write_text(wm.canonical(doc))

            def check():
                model.write_text(json.dumps({"twinWorldId": "alamein", "flightStart": {"environment": environment}}))
                return subprocess.run([sys.executable, "-B", wm.__file__, "check", manifest, "--registered", "--flight-model", model],
                                      text=True, capture_output=True, timeout=15)

            success = check()
            self.assertEqual(success.returncode, 0, success.stderr)
            self.assertIn("Verified 1240 flight obstacles", success.stdout)
            roof_id = doc["legacy_to_entity"]["alm-B1_Interior-415"]
            roof = next(o for o in environment["obstacles"] if o["id"] == roof_id)
            roof["center"][2] += .03
            mismatch = check()
            self.assertNotEqual(mismatch.returncode, 0)
            self.assertIn("alm-B1_Interior-415 center mismatch", mismatch.stderr)

    def test_flight_matches_half_extents_and_xyzw_in_either_order(self):
        doc = wm.manifest([BOX, POST])
        box = {"type": "box", "id": BOX["id"], "center": BOX["center"], "halfExtents": [2, .5, 1],
               "quaternion": [0, 0, -math.sin(.25), -math.cos(.25)]}
        post = {"type": "cylinder", "id": POST["id"], "center": POST["center"], "height": 4,
                "radius": .3, "quaternion": [0, 0, 0, 1]}

        def check(items, world="alamein"):
            wm.verify_flight(doc, {"twinWorldId": world, "flightStart": {
                "environment": {"ground": {"friction": .65}, "obstacles": items}}})

        check([post, box])
        with self.assertRaisesRegex(ValueError, "world mismatch"):
            check([box, post], "warehouse")
        for changes in ({"id": POST["id"]}, {"id": "unknown"}, {"center": [2, 3.03, 1]},
                        {"quaternion": [0, 0, -math.sin(.25), math.cos(.25)]},
                        {"halfExtents": BOX["size"]}, {"type": "cylinder"}, {"center": [False, 3, 1]}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                check([{**box, **changes}, post])
        for delta in ({"height": 2}, {"radius": .31}, {"radius": [.3]}):
            with self.subTest(delta=delta), self.assertRaises(ValueError):
                check([box, {**post, **delta}])

    def test_flight_accepts_legacy_or_entity_ids_and_rejects_mixed_duplicates(self):
        doc = wm.manifest([BOX, POST])
        box_entity = doc["legacy_to_entity"][BOX["id"]]
        post_entity = doc["legacy_to_entity"][POST["id"]]
        box = {"type": "box", "id": BOX["id"], "center": BOX["center"], "halfExtents": [2, .5, 1],
               "quaternion": [0, 0, -math.sin(.25), -math.cos(.25)]}
        post = {"type": "cylinder", "id": POST["id"], "center": POST["center"], "height": 4,
                "radius": .3, "quaternion": [0, 0, 0, 1]}

        def check(items):
            wm.verify_flight(doc, {"twinWorldId": "alamein", "flightStart": {
                "environment": {"ground": {"friction": .65}, "obstacles": items}}})

        check([box, post])
        check([{**box, "id": box_entity}, {**post, "id": post_entity}])
        with self.assertRaisesRegex(ValueError, f"^{BOX['id']} center mismatch$"):
            check([{**box, "id": box_entity, "center": [2, 3.03, 1]}, {**post, "id": post_entity}])
        with self.assertRaisesRegex(ValueError, "unknown or repeated flight obstacle"):
            check([box, {**box, "id": box_entity}])
        with self.assertRaisesRegex(ValueError, "unknown or repeated flight obstacle"):
            check([{**box, "id": box_entity}, box])

    def test_order_and_generation_ids_do_not_identify_entities(self):
        before = wm.manifest([BOX, POST])
        after = wm.manifest([{**POST, "center": [-0.0, 1.0, 2]}, BOX])
        self.assertEqual(wm.canonical(before), wm.canonical(after))
        renumbered = wm.manifest([{**POST, "id": BOX["id"]}, {**BOX, "id": POST["id"]}])
        for key in ("colliders_hash", "world_hash", "entities"):
            self.assertEqual(before[key], renumbered[key])
        self.assertEqual(before["legacy_to_entity"][POST["id"]], renumbered["legacy_to_entity"][BOX["id"]])
        with self.assertRaisesRegex(ValueError, "legacy_to_entity"):
            wm.verify(before, renumbered)

    def test_placed_instances_share_only_local_shapes(self):
        other = {**BOX, "id": "second", "center": [2, 1, 3]}
        a, b = wm.manifest([BOX, other])["entities"]
        self.assertEqual(a["asset_id"], b["asset_id"])
        self.assertNotEqual(a["entity_id"], b["entity_id"])
        self.assertNotEqual(a["collider_id"], b["collider_id"])

    def test_different_revisions_and_stale_or_forged_fields_fail(self):
        original = wm.manifest([BOX, POST])
        for changes in ({"size": [4, 1, 3]}, {"yaw": -.5}, {"center": [2, 3, 1.01]}):
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, "colliders_hash"):
                wm.verify(original, wm.manifest([{**BOX, **changes}, POST]))
        different_class = wm.manifest([{**BOX, "kind": "vehicle"}, POST])
        self.assertEqual(original["colliders_hash"], different_class["colliders_hash"])
        self.assertNotEqual(original["world_hash"], different_class["world_hash"])
        for key, value in (("world_id", "other"), ("geometry_version", "V9"),
                           ("schema", "2"), ("assets_hash", "invented"), ("world_hash", "stale"),
                           ("entities", []), ("scale", [True, 1, 1]), ("legacy_to_entity", {})):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, key):
                wm.verify(original, {**original, key: value})

    def test_duplicate_names_and_duplicate_placements(self):
        with self.assertRaisesRegex(ValueError, "duplicate legacy ID"):
            wm.manifest([BOX, {**POST, "id": BOX["id"]}])
        with self.assertRaisesRegex(ValueError, "duplicate placed collider"):
            wm.manifest([BOX, {**BOX, "id": "other", "zone": "Second"}])
        with self.assertRaisesRegex(ValueError, "duplicate JSON key"):
            json.loads('{"yaw":1,"yaw":2}', object_pairs_hook=wm.unique_keys)

    def test_invalid_shapes_and_nonfinite_values(self):
        for rows in ([], {}, [None], [BOX] * 2049, [{"id": "missing fields"}]):
            with self.assertRaises(ValueError):
                wm.manifest(rows)
        for delta in ({"zone": ""}, {"id": False}, {"kind": 2}, {"center": [1, 2]},
                      {"type": "mesh"}, {"yaw": float("nan")}, {"yaw": True}, {"id": "a" * 65},
                      {"yaw": 7}, {"center": [-1001, 0, 0]}, {"size": [1, 2, 1001]},
                      {"center": [1, 2, float("inf")]}, {"size": [1, 2, -1]}, {"unexpected": "extra"}):
            with self.subTest(delta=delta), self.assertRaises(ValueError):
                wm.manifest([{**BOX, **delta}])
        for delta in ({"radius": 0}, {"height": "3"}, {"yaw": 1}):
            with self.subTest(delta=delta), self.assertRaises(ValueError):
                wm.manifest([{**POST, **delta}])

    def test_real_campus_including_the_engineering_roof(self):
        rows = wm.load(wm.SOURCE)
        doc = wm.manifest(rows)
        assets = doc["collision_assets"]
        entities = {entry["entity_id"]: entry for entry in doc["entities"]}
        self.assertEqual((len(entities), len(assets)), (1240, 307))
        self.assertEqual(doc["colliders_hash"], "3f7ab87f048ac81613b63c109b7d676cb1db639a3a623105a305bafef233773e")
        self.assertEqual(set(doc["legacy_to_entity"]), {row["id"] for row in rows})
        self.assertEqual(set(doc["legacy_to_entity"].values()), set(entities))
        for name in ("collider_id", "entity_id", "asset_id"):
            self.assertTrue(all(len(e[name]) == 64 for e in doc["entities"]))
        self.assertIsNone(doc["assets_hash"])
        self.assertIsNone(doc["material_version"])
        self.assertIsNone(doc["origin"]["altitude_amsl_m"])
        roof = entities[doc["legacy_to_entity"]["alm-B1_Interior-415"]]
        self.assertEqual(roof["zone"], "B1_Interior")
        self.assertEqual(assets[roof["asset_id"]]["size_m"], [9, 8.8, .64])
        xyz_cm = [v * scale for v, scale in zip(roof["pivot_m"], doc["unreal"]["axis_factors"])]
        for got, expected in zip(xyz_cm, [41684.8836, -11194.9938, 2487]):
            self.assertAlmostEqual(got, expected)
        self.assertEqual(roof["yaw_rad"] * doc["unreal"]["yaw_factor"], -1.029744259)

    def test_cli_rejects_partial_sources_overwrites_and_mismatched_revisions(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "preview.json"
            source = Path(folder) / "alternative.json"

            def invoke(action, *other):
                return subprocess.run([sys.executable, "-B", wm.__file__, action, target, *other],
                                      text=True, capture_output=True, timeout=15)

            self.assertEqual(invoke("create").returncode, 0)
            self.assertNotEqual(invoke("create").returncode, 0)
            self.assertEqual(invoke("check").returncode, 0)
            source.write_text(json.dumps([BOX]))
            partial = invoke("check", "--colliders", source)
            self.assertNotEqual(partial.returncode, 0)
            self.assertIn("V8 requires", partial.stderr)
            rows = wm.load(wm.SOURCE)
            rows[415]["center"][2] += .03
            source.write_text(json.dumps(rows))
            mismatch = invoke("check", "--colliders", source)
            self.assertNotEqual(mismatch.returncode, 0)
            self.assertIn(source.name, mismatch.stderr)
            self.assertIn("colliders_hash mismatch", mismatch.stderr)

    def test_cli_ids_writes_committed_entity_ids_in_source_order(self):
        rows = wm.load(wm.SOURCE)
        lookup = wm.manifest(rows)["legacy_to_entity"]
        expected = [lookup[row["id"]] for row in rows]
        committed = ROOT / "src/domain/alamein-entity-ids.json"
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "ids.json"
            result = subprocess.run([sys.executable, "-B", wm.__file__, "ids", target],
                                    text=True, capture_output=True, timeout=15)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(target.read_bytes(), (json.dumps(expected, indent=0) + "\n").encode("ascii"))
            self.assertEqual(json.loads(target.read_text(encoding="ascii")), expected)
            self.assertEqual(json.loads(target.read_text(encoding="ascii")), wm.load(committed))
            overwrite = subprocess.run([sys.executable, "-B", wm.__file__, "ids", target],
                                       text=True, capture_output=True, timeout=15)
            self.assertNotEqual(overwrite.returncode, 0)
            bad_flag = subprocess.run([sys.executable, "-B", wm.__file__, "ids", Path(folder) / "other.json",
                                       "--flight-model", target], text=True, capture_output=True, timeout=15)
            self.assertNotEqual(bad_flag.returncode, 0)


if __name__ == "__main__":
    unittest.main()

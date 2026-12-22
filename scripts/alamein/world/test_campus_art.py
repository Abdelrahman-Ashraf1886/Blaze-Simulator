"""Offline checks for UE content generation without an editor or GPU."""

import ast
import json
import math
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from campus_mesh import ANGLE, ROOT, ORIGIN, local, pose
from campus import create
from verify_campus import check_bounds, ue_location


class ArtTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.scene = create()

    def test_every_proxy_registered_once(self):
        scene = self.scene
        self.assertEqual(set(scene.anchors), set(range(1240)))
        self.assertEqual(len(set(scene.ids)), 1240)
        self.assertEqual(sum(name.startswith("B1_") for name in scene.anchors.values()), 126)
        self.assertTrue(all(key in scene.meshes for key in scene.anchors.values()))

    def test_no_missing_geometry_or_invalid_face(self):
        for name, mesh in self.scene.meshes.items():
            self.assertGreater(len(mesh.points), 0, name)
            self.assertTrue(all(math.isfinite(t) for v in mesh.points for t in v), name)
            self.assertEqual(len(mesh.faces), len(mesh.finishes), name)
            self.assertTrue(
                all(0 <= min(f) <= max(f) < len(mesh.points) and len(set(f)) == len(f) for f in mesh.faces),
                name,
            )

    def test_pose_and_reflection(self):
        self.assertEqual(pose((0, 0, 0)), ORIGIN)
        for row in self.scene.rows:
            p = row["center"]
            self.assertLess(math.dist(p, pose(local(p))), 1e-9)
        self.assertEqual(ue_location((2, 3, 4)), (200, -300, 400))
        self.assertAlmostEqual(math.degrees(ANGLE) + 90, 149, places=5)

    def test_five_levels_and_registered_tower(self):
        levels = [k for k in self.scene.meshes if k.startswith("B1_Level_")]
        self.assertEqual(len(levels), 5)
        self.assertEqual(
            [i for i, key in self.scene.anchors.items() if key == "B1_Roof"], list(range(409, 415))
        )
        envelope = self.scene.meshes["B1_Envelope"]
        self.assertAlmostEqual(max(p[2] for p in envelope.points), 25.86, places=3)
        for key in ("B1_Kart", "B1_Aircraft", "B1_Skylights", "B1_RibbedColumns", "B1_Reception", "B1_Mural"):
            self.assertIn(key, self.scene.meshes)

    def test_movable_actor_pivot_does_not_use_asymmetric_mesh_bounds(self):
        s = self.scene
        self.assertEqual([i for i, n in s.anchors.items() if n == "Coach1237"], [1237])
        self.assertEqual(sum(r["kind"] == "vehicle" for r in s.rows), 22)
        self.assertEqual(s.rows[1237]["yaw"], ANGLE)
        self.assertLess(math.dist(pose(s.pivot("Coach1237")), s.rows[1237]["center"]), 1e-9)

    def test_bounds_reject_mirror_double_scale_and_drift(self):
        record = dict(name="probe", bounds=[[0, 1], [-2, 1], [-3, 0]])
        check_bounds(record, [0, -100, -300], [100, 200, 0])
        for low, high in (
            ([0, -200, -300], [100, 100, 0]),
            ([0, -10000, -30000], [10000, 20000, 0]),
            ([0, -100, -300], [100, 200, 3]),
            ([0, math.nan, -300], [100, 200, 0]),
        ):
            with self.assertRaises(ValueError):
                check_bounds(record, low, high)

    def test_editor_and_cook_agree(self):
        ue = ROOT / "unreal-renderer"
        code = ast.parse((ue / "build_alamein.py").read_text(encoding="utf-8"))
        target = next(
            n.value.value
            for n in code.body
            if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name) and n.targets[0].id == "MAP"
        )
        self.assertEqual(target, "/Game/Blaze/Worlds/Alamein")
        self.assertIn('MapsToCook=(FilePath="' + target + '")', (ue / "Config/DefaultGame.ini").read_text())
        plugins = json.loads((ue / "BlazeUnreal.uproject").read_text())["Plugins"]
        self.assertTrue(any(p["Name"] == "PythonScriptPlugin" and p["Enabled"] for p in plugins))


if __name__ == "__main__":
    unittest.main()

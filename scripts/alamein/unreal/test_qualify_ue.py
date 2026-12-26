"""Offline tests of the P09 evidence gates. They do not execute Unreal."""

import base64
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import qualify_ue as ue


class Qualification(unittest.TestCase):
    def test_command_sequence_and_missing_tools(self):
        engine = Path("Program Files/Epic Games/UE_5.9/Engine")
        steps = ue.commands(engine, Path("release/attempt"), False)
        self.assertEqual(
            list(steps), ["export", "roundtrip", "editor", "import", "cook", "desktop", "cameras"]
        )
        self.assertIn("BlazeUnrealEditor", steps["editor"])
        self.assertIn(f"-script={ue.UE / 'build_alamein.py'}", steps["import"])
        self.assertIn(f"-map=/Engine/Maps/Entry+{ue.LEVEL}", steps["cook"])
        self.assertIn(ue.SPEC, steps["cameras"])
        with patch.object(ue.shutil, "which", return_value=None):
            with self.assertRaisesRegex(ValueError, "UnrealEditor-Cmd.exe"):
                ue.preflight(engine, steps)

    def test_unreal_version(self):
        with tempfile.TemporaryDirectory() as directory:
            engine = Path(directory)
            (engine / "Build").mkdir()
            (engine / "Build/Build.version").write_text('{"MajorVersion": 5, "MinorVersion": 5}')
            steps = ue.commands(engine, engine, True)
            with patch.object(ue.sys, "platform", "win32"), patch.object(
                ue.shutil, "which", return_value=True
            ):
                with self.assertRaisesRegex(ValueError, "5.9"):
                    ue.preflight(engine, steps)

    def test_mismatch_changes_one_roof_height_in_a_separate_copy(self):
        fixtures = ue.models()
        self.assertEqual(fixtures["legacy"]["twinWorldId"], "project")
        control = fixtures["campus"]
        obstacles = control["flightStart"]["environment"]["obstacles"]
        self.assertEqual(len(obstacles), 1240)
        self.assertNotEqual(control, fixtures["mismatch"])
        obstacles[415]["center"][2] += 0.03
        self.assertEqual(control, fixtures["mismatch"])

    def test_invalid_or_wrong_level_hello_fails(self):
        hello = dict(type="hello", protocolVersions=[2], capabilities=["alamein-v8"], token="test")
        status = dict(
            type="worldStatus",
            worldId="alamein",
            geometry="authored",
            accepted=True,
            level=ue.LEVEL,
            obstacleCount=1240,
            collidersDigest=ue.REVISION,
        )

        def stream(**changes):
            pipe = Mock()
            pipe.readline.side_effect = [
                (json.dumps(m) + "\n").encode() for m in (hello, dict(status, **changes))
            ]
            return pipe

        control = stream()
        self.assertEqual(ue.handshake(control, "test"), status)
        self.assertEqual(
            [json.loads(c.args[0])["type"] for c in control.write.call_args_list], ["ready", "worldManifest"]
        )
        for changes in [
            dict(level="Other"),
            dict(accepted=False),
            dict(obstacleCount=1239),
            dict(geometry="collision"),
            dict(collidersDigest="0" * 40),
        ]:
            with self.assertRaises(ValueError):
                ue.handshake(stream(**changes), "test")
        with self.assertRaises(ValueError):
            ue.handshake(stream(), "stale")
        with self.assertRaises(ValueError):
            ue.handshake(io.BytesIO(b"invalid"), "test")

    def test_restore_an_existing_archive_on_camera_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            previous, new = out / "existing", out / "run/Windows"
            previous.mkdir()
            new.mkdir(parents=True)
            (previous / "previous.txt").touch()
            (new / "new.txt").touch()
            with self.assertRaisesRegex(RuntimeError, "camera"):
                with ue.desktop_view(new, previous):
                    self.assertTrue((previous / "new.txt").exists())
                    self.assertFalse((previous / "previous.txt").exists())
                    raise RuntimeError("camera")
            self.assertTrue((previous / "previous.txt").exists())
            self.assertTrue((new / "new.txt").exists())

    def test_skipped_or_duplicate_frames_cannot_pass(self):
        result = {"status": "skipped", "attachments": []}
        suite = {"file": ue.SPEC, "specs": [{"tests": [{"results": [result]}]}]}
        report = {"errors": [], "suites": [suite]}
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            with self.assertRaisesRegex(ValueError, "skipped"):
                ue.camera_evidence(report, out)
            result["status"] = "passed"
            attachment = dict(
                contentType="image/png", body=base64.b64encode((ue.ROOT / "build/icon.png").read_bytes())
            )
            result["attachments"] = [dict(attachment, name=n) for n in ("Engineering entrance", "Onboard")]
            with self.assertRaisesRegex(ValueError, "different"):
                ue.camera_evidence(report, out)


if __name__ == "__main__":
    unittest.main()

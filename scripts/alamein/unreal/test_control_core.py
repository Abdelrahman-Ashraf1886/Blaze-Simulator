"""Compiles and runs the C++ tests of the viewer's control protocol. No Unreal Engine required."""

import hashlib
import json
import math
import os
from pathlib import Path
import random
import shutil
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
SOURCE = HERE / "control_core_test.cpp"
INCLUDE = ROOT / "unreal-renderer" / "Source" / "BlazeUnreal"
FIXTURE = ROOT / "tests" / "fixtures" / "renderer-digest.json"


def find_vcvars():
    base = os.environ.get("ProgramFiles(x86)")
    vswhere = Path(base or "") / "Microsoft Visual Studio" / "Installer" / "vswhere.exe"
    if os.name != "nt" or not base or not vswhere.is_file():
        return None
    found = subprocess.run(
        [str(vswhere), "-latest", "-products", "*", "-property", "installationPath",
         "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64"],
        capture_output=True, text=True, timeout=30).stdout.strip()
    script = Path(found) / "VC" / "Auxiliary" / "Build" / "vcvars64.bat"
    return script if found and script.is_file() else None


def build(folder):
    """Returns the compiled test program, or None when there is no compiler."""
    program = Path(folder) / "control_core_test.exe"
    vcvars = find_vcvars()
    if vcvars:
        script = Path(folder) / "build.cmd"
        script.write_text(
            "@echo off\n"
            f'call "{vcvars}" >nul || exit /b 1\n'
            f'cl /nologo /std:c++17 /permissive- /utf-8 /EHsc /W4 /WX /I "{INCLUDE}" "{SOURCE}" /Fe:"{program}"\n',
            encoding="mbcs")
        command = ["cmd", "/d", "/c", str(script)]
    else:
        compiler = next(filter(None, map(shutil.which, ("c++", "g++", "clang++"))), None)
        if not compiler:
            return None
        command = [compiler, "-std=c++17", "-Wall", "-Wextra", "-Wshadow", "-Werror",
                   "-I", str(INCLUDE), str(SOURCE), "-o", str(program)]
    result = subprocess.run(command, cwd=folder, capture_output=True, text=True, errors="replace", timeout=120)
    if result.returncode:
        raise AssertionError("control_core_test.cpp did not compile:\n" + result.stdout + result.stderr)
    return program


def encode(obstacle):
    """One line of the test program's input. repr keeps every bit of a double."""
    shape = obstacle.get("type", "box")
    values = [*obstacle["center"], *obstacle["quaternion"]]
    if shape == "box":
        values += obstacle["halfExtents"]
    elif shape == "cylinder":
        values += [obstacle["radius"], obstacle["height"]]
    else:
        values.append(len(obstacle["points"]))
        values += [value for point in obstacle["points"] for value in point]
    return " ".join([shape, *map(repr, values)])


class ControlCoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory(prefix="blaze-control-")
        cls.addClassCleanup(folder.cleanup)
        cls.program = build(folder.name)
        if cls.program is None:
            raise unittest.SkipTest("No C++ compiler found (MSVC, c++, g++ or clang++).")

    def digest_text(self, obstacles):
        result = subprocess.run([str(self.program), "digest"], input="\n".join(map(encode, obstacles)).encode(),
                                capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def test_protocol_core(self):
        result = subprocess.run([str(self.program)], capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, "\n" + result.stdout + result.stderr)
        self.assertEqual(result.stdout.count("ok "), 14, result.stdout)

    def test_shared_digest_vector(self):
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
        obstacles = fixture["obstacles"]
        for seed in range(3):
            random.Random(seed).shuffle(obstacles)
            text = self.digest_text(obstacles)
            self.assertEqual(text.decode("ascii").split("\n"), fixture["lines"])
            self.assertEqual(hashlib.sha1(text).hexdigest(), fixture["digest"])

    def test_empty_list_hashes_the_empty_string(self):
        self.assertEqual(self.digest_text([]), b"")

    def test_campus_source_tag_and_cook(self):
        source = ROOT / "src/domain/alamein-colliders.json"
        rows = json.loads(source.read_text(encoding="utf-8"))
        self.assertEqual(len(rows), 1240)
        for row in rows:
            yaw = row.get("yaw", 0)
            row["quaternion"] = [0, 0, math.sin(yaw / 2), math.cos(yaw / 2)]
            if row["type"] == "box":
                row["halfExtents"] = [v / 2 for v in row["size"]]
        digest = hashlib.sha1(self.digest_text(rows)).hexdigest()
        self.assertEqual(digest, "86f8e44877dce6b95539d81c4654383f62e06be6")
        # Preserve the original digest above, then verify the active exhibit registration.
        wing = json.loads((source.parent / "alamein-registration.json").read_text())
        item = rows[wing["row"]]
        self.assertEqual(item["id"], wing["name"])
        item.update(center=wing["center"], halfExtents=[x / 2 for x in wing["size"]])
        self.assertEqual(hashlib.sha1(self.digest_text(rows)).hexdigest(), wing["revision"])
        settings = (ROOT / "unreal-renderer/Config/DefaultGame.ini").read_text(encoding="utf-8")
        self.assertIn('+MapsToCook=(FilePath="/Game/Blaze/Worlds/Alamein")', settings.splitlines())


if __name__ == "__main__":
    unittest.main()

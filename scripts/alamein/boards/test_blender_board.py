"""Run with Python 3.12+, KiCad 10 CLI, Blender 4.3 and npm ci at repository root."""
import asyncio
import hashlib
from importlib.util import find_spec
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
CLI = HERE / "board_mcp.py"
BLENDER = os.environ.get("BLAZE_BLENDER") or "blender"
KICAD = os.environ.get("BLAZE_KICAD_CLI") or "kicad-cli"
KICAD_PYTHON = os.environ.get("BLAZE_KICAD_PYTHON", "/usr/bin/python3" if sys.platform == "linux" else sys.executable)
SDK = find_spec("mcp") is not None
INSPECT = """
import {createServer} from 'vite'
import {readFileSync} from 'node:fs'
const app = await createServer({configFile:false, server:{middlewareMode:true, watch:null, hmr:false},
                                optimizeDeps:{noDiscovery:true}, logLevel:'error'})
try {
  const {inspectGltfDocument} = await app.ssrLoadModule('/electron/main/assets/gltf.ts')
  const {facts,json} = inspectGltfDocument(readFileSync(process.argv[1]), 'board.glb')
  console.log(JSON.stringify({facts,labels:json.nodes.filter(n=>n.extras),meshes:json.meshes.map(m=>m.name)}))
} finally {await app.close()}
"""


@unittest.skipUnless(shutil.which(BLENDER) and shutil.which(KICAD),
                     "requires Blender and KiCad CLI")
class Board(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="board job ")
        self.addCleanup(temp.cleanup)
        self.project = Path(temp.name)
        self.work = self.project / "job"
        self.work.mkdir()
        self.meta = self.work / "board.json"

    def convert(self, path=HERE / "demo.kicad_pcb"):
        subprocess.run([KICAD_PYTHON, "-B", HERE / "import_board.py", path, self.work],
                       check=True, stdout=subprocess.PIPE)
        self.board = json.loads(self.meta.read_bytes())

    def test_headless_labels_and_editable_project(self):
        self.convert()
        # A footprint origin can lie outside the board on either side.
        for ref, sign, side in (("AUX1", 1, "top"), ("AUX2", -1, "bottom")):
            self.board["components"].append(dict(ref=ref, x=23 * sign, y=11 * sign, side=side, hasModel=False))
        self.meta.write_text(json.dumps(self.board))
        # -S omits the SDK installed in site-packages to exercise optional fallback.
        subprocess.run([sys.executable, "-BS", CLI, self.work, "--build"], check=True)
        self.assertEqual((self.work / "mode.txt").read_text(), "headless")
        data = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", INSPECT,
                                                   self.work / "board.glb"], cwd=HERE.parents[2]))
        for layer in ("_silkscreen", "_PCB", "_pad", "_copper"):
            self.assertTrue(any(name.endswith(layer) for name in data["meshes"]))
        bounds = data["facts"]["bounds"]
        for i, span in [(0, .04), (2, .02)]:
            self.assertAlmostEqual(bounds["max"][i] - bounds["min"][i], span)
        self.assertAlmostEqual(bounds["max"][1], .001585 + .000015)
        self.assertAlmostEqual(bounds["min"][1], -.000050 - .000015)
        extras = {o["name"]: o for o in data["labels"]}
        for ref, sign in (("AUX1", 1), ("AUX2", -1)):
            node = extras["Ref " + ref]
            self.assertTrue(node["extras"]["edgeCallout"])
            self.assertAlmostEqual(node["translation"][0], sign * .023)
            self.assertAlmostEqual(node["translation"][2], -sign * .011)
        hashes = [o["extras"]["blazeBoardSha256"] for o in extras.values() if "blazeBoardSha256" in o["extras"]]
        self.assertEqual(hashes, [hashlib.sha256(self.meta.read_bytes()).hexdigest()])
        for ref, expected in (("J1", -.015), ("J2", .015)):
            node = extras["Ref " + ref]
            self.assertIn("mesh", node)
            self.assertFalse(node["extras"]["hasModel"])
            x, y, z = node["translation"]
            self.assertAlmostEqual(x, expected)
            self.assertAlmostEqual(z, -.003)
            self.assertGreater(y, .0015)
        subprocess.run([BLENDER, "--background", "--factory-startup", "--disable-autoexec",
                        self.work / "board.blend", "--python-exit-code", "1", "--python-expr",
                        "import bpy; assert {o.data.body for o in bpy.context.scene.objects "
                        "if o.type=='FONT'} == {'J1','J2','AUX1','AUX2'}"], check=True, stdout=subprocess.PIPE)

    def test_reject_scale_mismatch(self):
        self.convert()
        for field in ("widthMm", "thicknessMm"):
            with self.subTest(field=field):
                self.meta.write_text(json.dumps({**self.board, field: self.board[field] * 10}))
                result = subprocess.run([sys.executable, "-BS", CLI, self.work, "--build"], capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(field.encode(), result.stderr)
                self.assertFalse((self.work / "board.glb").exists())
                self.assertFalse((self.work / "mode.txt").exists())

    def test_overhanging_daughterboards_on_both_faces(self):
        # Create a 14 x 3 mm STEP fixture locally. The front module extends
        # 2 mm beyond the host. Rotate the back module by 90 degrees.
        demo = (HERE / "demo.kicad_pcb").read_text()
        small = self.project / "module.kicad_pcb"
        small.write_text(demo.split("(net 0")[0] + '(gr_rect (start 0 0) (end 14 3) '
                         '(stroke (width 0.05) (type solid)) (fill none) (layer "Edge.Cuts")))')
        subprocess.run([KICAD, "pcb", "export", "step", "--board-only", "--user-origin", "7x1.5mm",
                        "-o", self.project / "module.step", small], check=True, stdout=subprocess.PIPE)
        host = self.project / "host.kicad_pcb"
        text = demo.replace('(attr through_hole)', '(attr through_hole) (model "${KIPRJMOD}/module.step" '
                            '(offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))')
        front, back = text.split('(layer "F.Cu") (at 135 87)')
        host.write_text(front + '(layer "B.Cu") (at 135 87 90)' + back.replace('(at 0 6)', '(at -6 0)'))
        self.convert(host)
        subprocess.run([sys.executable, "-B", CLI, self.work, "--build"], check=True)
        data = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", INSPECT,
                                                   self.work / "board.glb"], cwd=HERE.parents[2]))
        bounds = data["facts"]["bounds"]
        self.assertAlmostEqual(bounds["min"][0], -.022)
        self.assertAlmostEqual(bounds["max"][0], .020)
        self.assertAlmostEqual(bounds["min"][2], -.010)
        labels = {o["name"]: o for o in data["labels"]}
        top, bottom = labels["Ref J1"], labels["Ref J2"]
        self.assertTrue(top["extras"]["hasModel"] and bottom["extras"]["hasModel"])
        self.assertGreater(top["translation"][1], .003)
        self.assertLess(bottom["translation"][1], -.0015)
        self.assertAlmostEqual(abs(bottom["rotation"][0]), 1)
        # Check physical mesh bounds independently of the annotation geometry.
        inspect = """
import bpy
from mathutils import Vector
for ref, spans in [('J1', (14, 3)), ('J2', (3, 14))]:
    body, = [o for o in bpy.data.objects[ref].children_recursive if o.type == 'MESH']
    corners = [body.matrix_world @ Vector(v) for v in body.bound_box]
    for axis, expected in enumerate(spans):
        values = [v[axis] * 1000 for v in corners]
        assert abs(max(values) - min(values) - expected) < .001
    label = bpy.data.objects['Ref ' + ref]
    assert all((label.location.z - v.z) * (1 if ref == 'J1' else -1) > 0 for v in corners)
"""
        subprocess.run([BLENDER, "--background", "--factory-startup", "--disable-autoexec",
                        self.work / "board.blend", "--python-exit-code", "1", "--python-expr",
                        inspect], check=True, stdout=subprocess.PIPE)

    @unittest.skipUnless(SDK, "requires optional mcp SDK")
    def test_stdio_tool_is_bound_to_one_job(self):
        self.convert()
        from mcp import ClientSession, StdioServerParameters
        from mcp.client.stdio import stdio_client

        async def reject_arguments():
            params = StdioServerParameters(command=sys.executable, args=["-B", str(CLI), str(self.work)])
            async with stdio_client(params) as (r, w):
                async with ClientSession(r, w) as session:
                    await session.initialize()
                    tool, = (await session.list_tools()).tools
                    self.assertEqual(tool.name, "build_blender_board")
                    self.assertFalse(tool.inputSchema["additionalProperties"])
                    self.assertTrue((await session.call_tool(tool.name, {"path": "other"})).isError)
                    self.assertTrue((await session.call_tool("another_tool", {})).isError)

        asyncio.run(reject_arguments())
        self.assertFalse((self.work / "board.glb").exists())
        subprocess.run([sys.executable, "-B", CLI, self.work, "--build"], check=True)
        self.assertEqual((self.work / "mode.txt").read_text(), "mcp")
        self.assertTrue((self.work / "board.glb").is_file())


if __name__ == "__main__":
    unittest.main()

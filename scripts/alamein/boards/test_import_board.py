"""Run with the KiCad 10 pcbnew interpreter and kicad-cli on PATH."""

import hashlib
import json
from pathlib import Path
import struct
import tempfile
import unittest

import import_board as importer
from import_board import pcb

DEMO = Path(__file__).with_name("demo.kicad_pcb").resolve()
MULTILAYER = DEMO.with_name("multilayer.kicad_pcb")


class ImportBoard(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="PCB project ")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root / "unit.v1.kicad_pcb"
        self.source.write_bytes(DEMO.read_bytes())
        self.map = self.source.with_suffix(".models.json")
        self.job = self.root / "job"
        self.job.mkdir()

    def load(self):
        return pcb.LoadBoard(str(self.source))

    def convert(self):
        importer.convert(self.source, self.job)
        return json.loads((self.job / "board.json").read_bytes())

    def test_demo_copper_mirrored_y_and_silkscreen(self):
        board = self.convert()
        self.assertEqual(board["sourceSha256"], hashlib.sha256(DEMO.read_bytes()).hexdigest())
        self.assertEqual([board[k] for k in ("widthMm", "heightMm", "thicknessMm")], [40, 20, 1.6])
        self.assertEqual(board["unsupportedNets"], [])
        self.assertEqual({p["id"]: (p["net"], p["x"], p["y"]) for p in board["pads"]}, {
            "J1.1": ("VBAT", -15, 3), "J1.2": ("GND", -15, -3),
            "J2.1": ("VBAT", 15, 3), "J2.2": ("GND", 15, -3)})
        self.assertEqual([(t["lengthMm"], t["widthMm"]) for t in board["tracks"]], [(30, 2), (30, 2)])
        self.assertIn({"text": "BLAZE   +VBAT", "side": "top", "x": 0, "y": 7, "rotationDeg": 0},
                      board["silkscreen"])
        self.assertEqual({c["ref"] for c in board["components"] if not c["hasModel"]}, {"J1", "J2"})
        with self.assertRaisesRegex(ValueError, "empty"):
            self.convert()

    def test_unrouted_net_disables_dc_after_drc(self):
        self.source.write_text(DEMO.read_text().replace("(end 135 87)", "(end 125 87)"))
        self.assertEqual(self.convert()["unsupportedNets"], ["*"])
        report = json.loads((self.job / "report.json").read_bytes())
        self.assertGreater(report["drc"]["unconnected"], 0)

    def test_stack_depths_vias_and_saved_thermal_reliefs(self):
        self.source.write_bytes(MULTILAYER.read_bytes())
        board = self.convert()
        self.assertEqual(board["unsupportedNets"], [])
        self.assertEqual([(l["name"], l["zMm"], l["copperUm"]) for l in board["layers"]],
                         [("F.Cu", .0175, 35), ("B.Cu", 1.5825, 35)])
        self.assertEqual(sorted(v["x"] for v in board["vias"]), [-4, 4])
        for v in board["vias"]:
            self.assertEqual((v["net"], v["drillMm"], v["diameterMm"], v["layers"]),
                             ("VBAT", .4, 1.4, ["F.Cu", "B.Cu"]))
        self.assertEqual({(p["contactMm"], p["drillMm"]) for p in board["pads"]}, {(2, 0)})
        pour, = board["pours"]
        self.assertEqual((pour["net"], pour["layer"]), ("GND", "F.Cu"))
        self.assertGreater(len(pour["outer"]), 4)
        self.assertEqual(len(pour["holes"]), 7)
        # KiCad can insert an extra collinear vertex when linking hole contours.
        corners = {(-1, -2), (-1, -4), (1, -2), (1, -4)}
        self.assertTrue(any(corners <= set(map(tuple, ring)) for ring in pour["holes"]))

    def test_unfilled_outline_never_becomes_a_plane(self):
        self.source.write_text(MULTILAYER.read_text().split("(filled_polygon")[0] + "))")
        board = self.extract_normalized()
        self.assertEqual(board["pours"], [])
        self.assertEqual(board["unsupportedNets"], ["GND"])

    def extract_normalized(self):
        path = self.root / "normalized.kicad_pcb"
        raw = self.load()
        self.assertTrue(pcb.SaveBoard(str(path), raw, True))
        return importer.extract(raw, "test", path)[0]

    def test_subtracts_same_net_barrel_from_saved_plane(self):
        self.source.write_text(MULTILAYER.read_text().rstrip()[:-1] +
                               '(via (at 106 90) (size 1) (drill 0.5) (layers "F.Cu" "B.Cu") (net 2)))')
        board = self.extract_normalized()
        # A bore must be cut even if it was absent in the saved GND fill.
        self.assertTrue(any(all(abs(x + 4) <= .26 and abs(y + 3) <= .26 for x, y in h)
                            for h in board["pours"][0]["holes"]))

    def test_off_junction_via_excludes_only_affected_net(self):
        self.source.write_text(DEMO.read_text().rstrip()[:-1] +
                               '(via (at 115 87) (size 1) (drill 0.5) (layers "F.Cu" "B.Cu") (net 1)))')
        board, _, _ = importer.extract(self.load(), "test")
        self.assertEqual(board["unsupportedNets"], ["VBAT"])

    def test_pad_body_can_bridge_nonincident_tracks(self):
        self.source.write_text(DEMO.read_text().replace(
            '(attr through_hole)', '(attr through_hole)\n'
            '(pad "3" smd rect (at 15 2) (size 3 3) (layers "F.Cu") (net 1 "VBAT"))', 1))
        board, _, _ = importer.extract(self.load(), "test")
        self.assertEqual(board["unsupportedNets"], ["VBAT"])

    def test_blank_references_get_unique_visible_ids(self):
        self.source.write_text(DEMO.read_text().replace('"J1"', '""').replace('"J2"', '""'))
        board, _, _ = importer.extract(self.load(), "test")
        self.assertEqual({c["ref"] for c in board["components"]}, {"<unlabeled 1>", "<unlabeled 2>"})
        self.assertEqual(len({p["id"] for p in board["pads"]}), 4)
        self.assertIn("blank references", board["warnings"][0])

    def test_reject_external_resources(self):
        for path in ("../bad.step", "https://source/body.step", "${HOME}/body.step", "/external/test.step"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                importer.local_step(path, self.root)
        self.source = self.source.with_suffix(".brd")
        self.source.write_text('<!DOCTYPE eagle SYSTEM "other.dtd"><eagle/>')
        with self.assertRaisesRegex(ValueError, "XML dependencies"):
            self.convert()
        self.assertFalse(list(self.job.iterdir()))

    def test_step_map_rejects_external_model_dependencies(self):
        self.map.write_text('{"J1":{"file":"body.step"}}')
        (self.root / "body.step").write_bytes(b"ISO-10303-21; EXTERNAL_SOURCE('part.stp');")
        with self.assertRaisesRegex(ValueError, "standalone STEP"):
            self.convert()
        self.assertFalse(list(self.job.iterdir()))

    def test_reject_bad_mappings(self):
        board = self.load()
        for value in ([], {"Unknown": {"file": "x.step"}}, {"J1": {"file": "x.wrl"}},
                      {"J1": {"file": "x.step", "offsetMm": [0, 1]}},
                      {"J1": {"file": "x.step", "offsetMm": [0, True, 1]}},
                      {"J1": {"file": "x.step", "rotationDeg": [0, 0, float("nan")]}},
                      {"J1": {"file": "x.step", "scale": 10}}, {"J1": {"file": "../x.step"}}):
            self.map.write_text(json.dumps(value))
            with self.subTest(value=value), self.assertRaises(ValueError):
                importer.stage_models(board, self.source, self.job)
        self.map.write_text('{"J1":{}, "J1":{"file":"x.step"}}')
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            importer.model_map(board, self.source)

    def test_dnp_and_native_models_are_not_overridden(self):
        self.map.write_text('{"J1":{"file":"x.step"}}')
        (self.root / "x.step").write_bytes(b"ISO-10303-21;")
        board = self.load()
        fp = next(fp for fp in board.GetFootprints() if fp.GetReference() == "J1")
        fp.SetDNP(True)
        with self.assertRaisesRegex(ValueError, "do-not-populate"):
            importer.stage_models(board, self.source, self.job)
        fp.SetDNP(False)
        model = pcb.FP_3DMODEL()
        model.m_Filename = "x.step"
        fp.Models().append(model)
        with self.assertRaisesRegex(ValueError, "already specifies"):
            importer.stage_models(board, self.source, self.job)

    def test_step_map_is_applied_in_footprint_axes(self):
        # Use KiCad itself to generate an independent solid, no vendor CAD required.
        importer.run_cli(self.root, "export", "step", "--board-only", "--user-origin", "120x90mm",
                         "-o", "body.step", self.source.name)
        self.map.write_text('{"J1":{"file":"body.step","offsetMm":[1,2,3],"rotationDeg":[0,0,90]}}')
        board = self.convert()
        self.assertEqual([c["ref"] for c in board["components"] if c["hasModel"]], ["J1"])
        raw = (self.job / "cad.glb").read_bytes()
        size, = struct.unpack_from("<I", raw, 12)
        nodes = json.loads(raw[20:20+size])["nodes"]
        part = next(n for n in nodes if n.get("name") == "J1")
        x, y, z = part["translation"]
        self.assertAlmostEqual(x, -.014)
        self.assertAlmostEqual(y, .0046, delta=.00005)
        self.assertAlmostEqual(z, -.005)
        self.assertAlmostEqual(part["rotation"][1], -(0.5 ** .5))


if __name__ == "__main__":
    unittest.main()

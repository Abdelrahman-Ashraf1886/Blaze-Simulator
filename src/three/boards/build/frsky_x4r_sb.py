"""Builds frsky-x4r-sb.glb and its pictures from frsky-x4r-sb.json.

blender --background --python src/three/boards/build/frsky_x4r_sb.py [-- --no-render | -- top angle]

Outline, pins and labels follow the drawing and photo in FrSky's manual. The logo is left out.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from common import Artwork, Part, contacts_of, finish, load, material, rect, reset, standard_materials  # noqa: E402

NAME = "frsky-x4r-sb"

reset()
board = load(NAME)
mats = standard_materials()
root = bpy.data.objects.new(NAME, None)
bpy.context.scene.collection.objects.link(root)
sockets = {c["id"]: c for c in board["connectors"]}
CASE, INK = "#19191b", "#eceeef"
LEFT, EDGE, TOP, BOTTOM = -20.0, 10.0, 3.0, -3.0      # case and circuit board edge
HY = board["size"]["mm"][1] / 2
CASE_X = 8.8
outline = [(LEFT, -HY), (2.4, -HY), (2.4, -7.0), (3.0, -6.4), (CASE_X, -6.4), (CASE_X, HY), (LEFT, HY)]

art = Artwork("x4r-top", LEFT, CASE_X, -HY, HY, CASE, px_per_mm=26)
art.text("X4R-SB", -8.0, 4.6, 4.4, INK, bold=0.05)
art.box(-16.0, 0.5, 1.45, 1.6, INK)
art.text("3/16CH TELEMETRY", -7.8, 0.0, 1.75, INK, bold=0.01)
art.text("2.4GHz ACCST", -7.8, -3.0, 1.6, INK, bold=0.01)
art.text("F/S", -17.4, -9.3, 1.2, INK)
art.text("LED", -0.4, -9.3, 1.2, INK)
art.frame(3.2, 8.0, -5.6, 10.8, 0.12, INK)
for c in board["contacts"]:
    if c["connector"] != "SPORT":
        art.text(c["printedLabel"], 4.3 if c["connector"] in ("CH1", "CH2") else 6.8, c["position"][1], 1.45, INK, -90, bold=0.02)
mats["pcb"] = material("pcb", "#1f5b3a", 0.1, 0.5)
mats["case"] = material("label", CASE, 0, 0.5)
mats["caseTop"] = material("labelPrinted", "#ffffff", 0, 0.5, art.image())
mats["lead"] = material("antennaLead", "#4b4c4f", 0, 0.5)

body = Part("board", mats)
body.prism(outline, BOTTOM, TOP, "case", top_mat="caseTop", uv=art.uv)
body.box(LEFT + 0.03, EDGE, -HY + 0.03, HY - 0.03, -0.5, 0.5, "pcb")
body.build(root)

parts = Part("components", mats)
# Button and light, seen through two windows in the label.
for x, mat in ((-13.6, "white"), (-6.6, "ledGreen")):
    parts.cbox(x, -HY + 1.9, TOP - 0.6, 2.6, 2.6, 0.61, mat)
for y in (5.3, -5.5):
    parts.wire([(LEFT + 1, y, 1.2), (LEFT - 5, y, 1.2), (board["bounds"]["min"][0], y, 1.2)], 0.7, "lead", smooth=2)
    parts.wire([(LEFT + 1, y, 1.2), (LEFT - 1.5, y, 1.2), (LEFT - 4, y, 1.2)], 1.1, "black", smooth=1)

for conn in board["connectors"]:
    (x0, y0, z0), (x1, y1, z1) = conn["bounds"]["min"], conn["bounds"]["max"]
    part, pins = Part("connector:" + conn["id"], mats), contacts_of(board, conn["id"])
    if conn["id"] == "SPORT":
        # Prism axis y maps (u, v) to (z, x).
        part.prism(rect(z0, z1, x0, x1), y0, y0 + 3.0, "white", holes=[rect(z0 + 0.5, z1 - 0.5, x0 + 0.7, x1 - 0.7)], axis="y")
        part.box(x0, x1, y0 + 3.0, y1, z0, z1, "white")
        for c in pins:
            x, _, z = c["position"]
            part.box(x - 0.2, x + 0.2, y0 + 0.5, y0 + 3.0, z - 0.2, z + 0.2, "tin")
    else:
        part.box(x0, x0 + 2.5, y0, y1, z0, z1, "black")
        for c in pins:
            _, y, z = c["position"]
            part.prism(rect(y - 0.32, y + 0.32, z - 0.32, z + 0.32), x0 + 2.5, x1, "gold", axis="x", inset=0.2)
            parts.box(x0 - 1.0, x0, y - 0.32, y + 0.32, z - 0.32, z + 0.32, "gold")
    part.build(root)
parts.build(root)

finish(board, NAME, root, views={"top": ((0, 0, 1), True), "angle": ((0.8, -0.9, 0.9), False), "pins": ((1, 0, 0), True)})

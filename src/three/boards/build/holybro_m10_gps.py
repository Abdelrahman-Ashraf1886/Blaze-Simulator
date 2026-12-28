"""Builds holybro-m10-gps.glb and its pictures from holybro-m10-gps.json.

blender --background --python src/three/boards/build/holybro_m10_gps.py [-- --no-render | -- top angle]

The housing is the catalog model `m10gps`, unchanged. The cable is drawn short; the plug follows the
JST GHR-10V drawing.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from common import Part, contacts_of, finish, import_catalog, load, material, rect, reset, standard_materials  # noqa: E402

NAME = "holybro-m10-gps"

reset()
board = load(NAME)
mats = standard_materials()
root = bpy.data.objects.new(NAME, None)
bpy.context.scene.collection.objects.link(root)
sockets = {c["id"]: c for c in board["connectors"]}
mats["white"] = material("plugWhite", "#cfcdc6", 0, 0.55)
mats["sheath"] = material("cableSheath", "#1b1c1e", 0, 0.6)
mats["wireRed"] = material("wireRed", "#b3231f", 0, 0.45)
mats["wireBlack"] = material("wireBlack", "#202124", 0, 0.45)

import_catalog("m10gps", root)

plug = sockets["PLUG"]
pins = contacts_of(board, "PLUG")
(x0, y0, z0), (x1, y1, z1) = plug["bounds"]["min"], plug["bounds"]["max"]
z = pins[0]["position"][2]

# Cable: sheath from inside the housing, then one wire for each contact in use.
cable = Part("components", mats)
end = x1 + 9.5
cable.cyl(0, z, end, -17.0, board["cable"]["diameter"] / 2, "sheath", axis="x")
cable.cyl(0, z, end - 1.0, end, 1.75, "dark", axis="x")
used = [c for c in pins if c["direction"] != "none"]
for i, c in enumerate(used):
    y = c["position"][1]
    start = (i - (len(used) - 1) / 2) * 0.5
    cable.wire([(end, start, z), (end - 2.5, start, z), (x1 + 2.5, y, z), (x1 - 1.5, y, z)], 0.45, "wireRed" if c["wireColour"] == "red" else "wireBlack", n=8)
cable.build(root)

# Plug: mating nose with ten openings, wider body behind it, latch on the upper side.
part = Part("connector:PLUG", mats)
nose = (z - 1.325, z + 1.325)
openings = [rect(c["position"][1] - 0.32, c["position"][1] + 0.32, z - 0.45, z + 0.45) for c in pins]
part.prism(rect(y0, y1, *nose), x0, x0 + 1.2, "white", holes=openings, axis="x")
part.box(x0 + 1.2, x0 + 2.7, y0, y1, *nose, "white")
part.box(x0 + 2.7, x1 - 0.95, y0, y1, nose[0] - 0.2, nose[1] + 0.3, "white")
part.box(x1 - 0.95, x1, y0, y1, z0, z1 - 0.2, "white")
part.box(x0 + 0.25, x1, y0 + 3.0, y1 - 3.0, nose[1], nose[1] + 0.5, "white")
part.box(x1 - 0.8, x1, y0 + 3.0, y1 - 3.0, nose[1] + 0.5, z1, "white")
for c in pins:
    if c["direction"] != "none":
        part.cbox(x0 + 0.65, c["position"][1], z - 0.3, 0.7, 0.4, 0.12, "tin")
part.build(root)

finish(board, NAME, root, views={"top": ((0, 0, 1), True), "angle": ((-0.9, -0.75, 0.8), False), "plug": ((-1, 0, 0), True)})

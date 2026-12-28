"""Builds tmotor-mn3110-kv470.glb and its pictures from tmotor-mn3110-kv470.json.

blender --background --python src/three/boards/build/tmotor_mn3110_kv470.py [-- --no-render | -- top angle]

The body is the catalog model `mn3110`, unchanged. This adds the shaft ends from the T-Motor drawing
and the three wires, drawn short.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from common import Part, contacts_of, finish, import_catalog, load, material, reset, standard_materials  # noqa: E402

NAME = "tmotor-mn3110-kv470"

reset()
board = load(NAME)
mats = standard_materials()
root = bpy.data.objects.new(NAME, None)
bpy.context.scene.collection.objects.link(root)
sockets = {c["id"]: c for c in board["connectors"]}
mats["wireBlack"] = material("wireBlack", "#1d1e20", 0, 0.5)

import_catalog("mn3110", root)
half = board["size"]["mm"][2] / 2
low, high = board["bounds"]["min"][2], board["bounds"]["max"][2]

shaft = Part("components", mats)
shaft.cyl(0, 0, half - 0.5, high, 2.0, "steel", inset=0.3)
shaft.prism([(x, -y) for x, y in [(2, 0), (1.414, 1.414), (0, 2), (-1.414, 1.414), (-2, 0), (-1.414, -1.414), (0, -2), (1.414, -1.414)]], low, 0.5 - half, "steel")

U = 2 ** -0.5
r = board["cable"]["diameter"] / 2


def at(along, across, z):
    return (along * U - across * U, along * U + across * U, z)


wires = Part("connector:PHASE_WIRES", mats)
for c, start in zip(contacts_of(board, "PHASE_WIRES"), (2.45, 0.0, -2.45)):
    x, y, z = c["position"]
    along, across = (x + y) * U, (y - x) * U
    shaft.wire([at(15.0, start, z), at(20.0, start, z), at(27.0, start, z), at(along - 13.0, across, z), at(along - 8.0, across, z)], r, "wireBlack")
    wires.wire([at(along - 8.0, across, z), at(along - 6.0, across, z), at(along - 4.0, across, z)], r, "wireBlack", smooth=2)
    wires.wire([at(along - 4.0, across, z), at(along - 2.0, across, z), at(along, across, z)], 0.6, "tin", smooth=1)
# Heat shrink over the exit.
for s in (-2.45, 0.0, 2.45):
    shaft.wire([at(16.0, s, -10.0), at(20.0, s, -10.0), at(24.0, s, -10.0)], r + 0.25, "black", smooth=1)
shaft.build(root)
wires.build(root)

finish(board, NAME, root)

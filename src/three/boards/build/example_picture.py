"""Renders every part of example-pixhawk-quad together, all at the same scale.

blender --background --python src/three/boards/build/example_picture.py

The parts are only laid out side by side. It is not a frame design: no wires, frame or propellers.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import common  # noqa: E402
from common import BOARDS, MM, label_font, material, render, reset  # noqa: E402

NAME = "example-pixhawk-quad"
# Where each part lies: x and y in mm, turn in degrees.
PLACES = {
    "fc": (0, 0, 0), "gps": (105, 0, 0), "pdb": (-95, 0, 0), "power": (-190, 9, 0), "battery": (-375, 0, 180),
    "radio": (0, 85, 0), "receiver": (0, -85, 180),
    "esc1": (70, -105, -45), "esc2": (-70, 105, 135), "esc3": (70, 105, 45), "esc4": (-70, -105, -135),
    "motor1": (135, -165, 90), "motor2": (-135, 165, -90), "motor3": (135, 165, 180), "motor4": (-135, -165, 0),
}
reset()
example = json.load(open(os.path.join(BOARDS, f"{NAME}.connections.json"), encoding="utf8"))
assert {p["id"] for p in example["parts"]} == set(PLACES), "every part needs a place"
ink = material("ink", "#22262b", 0, 0.8)
for part in example["parts"]:
    doc = common.load(part["model"])
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(BOARDS, f"{part['model']}.glb"))
    new = [o for o in bpy.data.objects if o not in before]
    x, y, turn = PLACES[part["id"]]
    holder = bpy.data.objects.new(part["id"], None)
    bpy.context.scene.collection.objects.link(holder)
    holder.location = (x * MM, y * MM, -doc["bounds"]["min"][2] * MM)
    holder.rotation_euler = (0, 0, turn * 3.14159265 / 180)
    for o in new:
        if o.parent is None:
            o.parent = holder
    curve = bpy.data.curves.new("label", "FONT")
    curve.body, curve.size, curve.align_x, curve.font = part["name"].split(",")[0], 0.0085, "CENTER", label_font()
    text = bpy.data.objects.new("label", curve)
    text.location = (x * MM, (y - doc["size"]["mm"][1] / 2 - 21) * MM, 0.0005)
    text.data.materials.append(ink)
    bpy.context.scene.collection.objects.link(text)
floor = bpy.data.meshes.new("floor")
floor.from_pydata([(-2, -2, 0), (2, -2, 0), (2, 2, 0), (-2, 2, 0)], [], [(0, 1, 2, 3)])
floor.materials.append(material("floor", "#c9ccd1", 0, 0.9))
bpy.context.scene.collection.objects.link(bpy.data.objects.new("floor", floor))
# The bounds only frame the camera.
render({"bounds": {"min": [-460, -215, 0], "max": [190, 205, 30]}}, NAME, {"parts": ((0, 0, 1), True), "parts-angle": ((-0.25, -0.75, 0.9), False)}, width=1800)

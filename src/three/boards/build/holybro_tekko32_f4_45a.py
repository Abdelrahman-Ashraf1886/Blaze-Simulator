"""Builds holybro-tekko32-f4-45a.glb and its pictures from holybro-tekko32-f4-45a.json.

blender --background --python src/three/boards/build/holybro_tekko32_f4_45a.py [-- --no-render | -- top angle]

Outline, pads, labels and large parts are placed from the photo with dimensions in Holybro's
specification. Heights are estimates inside the stated 4.5 mm. No logo is drawn.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from common import Artwork, Part, circle, contacts_of, finish, load, material, rect, reset, standard_materials  # noqa: E402

NAME = "holybro-tekko32-f4-45a"

reset()
board = load(NAME)
mats = standard_materials()
root = bpy.data.objects.new(NAME, None)
bpy.context.scene.collection.objects.link(root)
sockets = {c["id"]: c for c in board["connectors"]}
T, B = 1.15, -0.45                  # circuit board faces
HX, HY = board["size"]["mm"][0] / 2, board["size"]["mm"][1] / 2
LOW, HIGH = board["bounds"]["min"][2], board["bounds"]["max"][2]
BODY = -HX + 2.3                    # the signal tab sticks out past this edge
at = {c["id"]: c["position"] for c in board["contacts"]}
MASK, INK = "#17181b", "#e6e8ea"

tab = sockets["SIGNAL"]["bounds"]
t0, t1 = tab["min"][1], tab["max"][1]
notches = [at[f"PHASE_{i}"][1] for i in (3, 2, 1)]
R = 1.25


def outline():
    """Board edge, with a half-round notch at each motor pad."""
    pts = [(BODY, -HY), (HX, -HY)]
    for y in notches:
        pts += [(HX - R * s, y - R * c) for s, c in ((0, 1), (0.5, 0.866), (0.866, 0.5), (1, 0), (0.866, -0.5), (0.5, -0.866), (0, -1))]
    return pts + [(HX, HY), (BODY, HY), (BODY, t1 + 0.6), (BODY - 0.6, t1), (-HX, t1), (-HX, t0), (BODY - 0.6, t0), (BODY, t0 - 0.6)]


holes = [circle(at[k][0], at[k][1], 0.5, 12) for k in ("PWM", "TX", "GND")]

art = Artwork("tekko-top", -HX, HX, -HY, HY, MASK, px_per_mm=30)
for k, label in (("PWM", "PWM"), ("TX", "TX"), ("GND", "GND")):
    art.text(label, -13.9, at[k][1], 1.35, INK, -90, "CENTER", 0.015, 0.85)
art.text("+", -13.6, 4.25, 2.0, INK, bold=0.03)
art.text("-", -13.6, -4.15, 2.0, INK, bold=0.03)
art.text("TEKKO32", 12.9, -1.2, 1.15, "#c9a84f", 90, "CENTER", 0.01, 0.85)
# Transistor centre and size; the one nearest the shunt is turned sideways.
fets = [(-6.0, 5.1, 5.6, 5.9), (1.2, 5.1, 5.6, 5.9), (9.0, 5.1, 5.6, 5.9), (-5.7, -1.7, 5.9, 5.0), (1.2, -1.9, 5.6, 5.9), (9.0, -1.9, 5.6, 5.9)]
for x, y, a, b in fets:
    art.frame(x - a / 2 - 0.15, x + a / 2 + 0.15, y - b / 2 - 0.15, y + b / 2 + 0.15, 0.12, INK)
mats["pcb"] = material("solderMaskBlack", MASK, 0.1, 0.45)
mats["pcbTop"] = material("solderMaskPrinted", "#ffffff", 0.1, 0.45, art.image())
mats["capacitor"] = material("capacitor", "#c08a45", 0, 0.55)
mats["resistor"] = material("shunt", "#5b4a45", 0.2, 0.5)

pcb = Part("board", mats)
pcb.prism(outline(), B, T, "pcb", holes=holes, top_mat="pcbTop", uv=art.uv)
pcb.build(root)

# Pads: thin plates on both faces.
G = 0.02
battery = Part("connector:BATTERY", mats)
for s in (1, -1):
    ys = sorted((s * 4.8, s * HY))
    battery.box(BODY, -11.6, *ys, T, T + G, "gold")
    battery.box(BODY, -11.6, *ys, B - G, B, "gold")
battery.build(root)

signal = Part("connector:SIGNAL", mats)
edges = [t0, (at["GND"][1] + at["TX"][1]) / 2, (at["TX"][1] + at["PWM"][1]) / 2, t1]
for i, k in enumerate(("GND", "TX", "PWM")):
    x, y = at[k][:2]
    a, b = edges[i] + (0.25 if i else 0), edges[i + 1] - (0.25 if i < 2 else 0)
    for z in ((T, T + G), (B - G, B)):
        signal.prism(rect(-HX, -HX + 2.05, a, b), *z, "gold", holes=[circle(x, y, 0.5, 12)])
    signal.prism(circle(x, y, 0.5, 12), B, T, "gold", holes=[circle(x, y, 0.42, 12)])
signal.build(root)

phases = Part("connector:PHASES", mats)
spans = [(-HY, -4.2), (-1.6, 2.1), (4.0, HY)]
for (a, b), y in zip(spans, notches):
    arc = [(HX - R * s, y - R * c) for s, c in ((0, 1), (0.5, 0.866), (0.866, 0.5), (1, 0), (0.866, -0.5), (0.5, -0.866), (0, -1))]
    plate = [(14.85, a), (HX, a), *arc, (HX, b), (14.85, b)]
    phases.prism(plate, T, T + G, "gold")
    phases.prism(plate, B - G, B, "gold")
phases.build(root)

parts = Part("components", mats)
for x, y, a, b in fets:
    turned = a > b
    parts.cbox(x, y, T, a - (0.6 if turned else 0.0), b - (0.0 if turned else 0.6), HIGH - T, "chip", 0.12)
    for i in range(4):
        k = -1.9 + 1.27 * i
        if turned:
            parts.cbox(x + a / 2 - 0.2, y + k, T, 0.35, 0.45, 0.3, "tin")
        else:
            parts.cbox(x + k, y + (b / 2 - 0.2) * (1 if y > 0 else -1), T, 0.45, 0.35, 0.3, "tin")
parts.smd(-7.2, -6.5, T, 7.6, 3.2, 0.9, "resistor")
parts.box(-2.5, 12.5, -8.15, -6.1, T, HIGH, "gold", 0.2)
for x in (-10.7, -12.4):
    parts.cbox(x, 0.5, T, 1.2, 1.8, 0.6, "white")
for x, y in ((-2.4, 2.9), (5.0, 2.9), (5.0, -4.6), (-10.4, 3.0)):
    parts.smd(x, y, T, 0.9, 0.5, 0.35, "chip", "y")
# Other face: capacitors along both long edges, controller, gate driver, regulators.
for i in range(11):
    for y in (7.0, -7.0):
        if not (y > 0 and i > 8):
            parts.box(12.9 - 2.0 * i - 0.8, 12.9 - 2.0 * i + 0.8, y - 1.35, y + 1.35, LOW, B, "capacitor")
for x, y, a, b, h in ((2.0, 0.0, 5.0, 5.0, 0.8), (9.6, 0.2, 4.0, 4.0, 0.8), (-7.0, 2.8, 3.0, 2.4, 1.0), (-7.0, -1.6, 2.6, 2.2, 1.0), (-11.0, 0.4, 2.0, 1.6, 0.8)):
    parts.box(x - a / 2, x + a / 2, y - b / 2, y + b / 2, B - h, B, "chip")
parts.build(root)

finish(board, NAME, root, views={"top": ((0, 0, 1), True), "angle": ((-0.75, -0.8, 1.0), False), "bottom": ((0, 0, -1), True)})

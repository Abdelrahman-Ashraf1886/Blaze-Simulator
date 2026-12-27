"""Builds esp32-devkitc-v4.glb and its pictures from esp32-devkitc-v4.json.

blender --background --python src/three/boards/build/esp32_devkitc_v4.py [-- --no-render | -- top angle]

Part positions were read off Espressif's dimensions drawing (about 0.1 mm); heights are estimated
from the user guide's photo, except the module (ESP32-WROOM-32E datasheet).
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from common import Artwork, Part, circle, contacts_of, finish, load, material, rect, reset, rounded, standard_materials  # noqa: E402

NAME = "esp32-devkitc-v4"
BLACK, INK, PAD = "#15181c", "#eef1f2", "#c9a24a"

reset()
board = load(NAME)
mats = standard_materials()
length, width, thick = board["size"]["mm"]
HX, HY, TOP = length / 2, width / 2, thick / 2

art = Artwork("esp32-top", -HX, HX, -HY, HY, BLACK, px_per_mm=26)
# Pin labels come straight from the JSON, printed inside each row as on the real board.
for c in board["contacts"]:
    if c["connector"] in ("J2", "J3"):
        x, y, _ = c["position"]
        left = y > 0
        art.disc(x, y, 0.85, "#c8cccf")
        art.text(c["printedLabel"], x, y + (-1.72 if left else 1.72), 1.3, INK, 180 if left else 0, "CENTER", 0.012, 0.88)
art.text("EN", -15.75, 7.95, 1.3, INK, -90)
art.text("Boot", -15.75, -7.95, 1.3, INK, -90)
# Printed module frame and the unused longer pad rows.
art.frame(-1.0, 23.6, -9.95, 9.95, 0.15, INK)
for i in range(4):
    for s in (-1, 1):
        art.box(-0.72 + 1.27 * i, 0.18 + 1.27 * i, s * 8.5 - 1.0, s * 8.5 + 1.0, PAD)
for x0, x1, y0, y1 in ((-8.4, -1.6, -4.5, 4.3), (-13.0, -9.6, 7.0, 8.6), (-6.9, -3.1, -9.4, -5.8), (-14.7, -10.9, -9.4, -5.8)):
    art.frame(x0, x1, y0, y1, 0.13, INK)

root = bpy.data.objects.new(NAME, None)
bpy.context.scene.collection.objects.link(root)
mats["pcb"] = material("pcbBlack", BLACK, 0, 0.4)
mats["pcbTop"] = material("pcbBlackPrinted", "#ffffff", 0, 0.4, art.image())
mats["shield"] = material("shield", "#bdbab2", 0.9, 0.38)

pcb = Part("board", mats)
pcb.prism(rounded(-HX, HX, -HY, HY, 1.0), -TOP, TOP, "pcb", top_mat="pcbTop", uv=art.uv)
for c in board["contacts"]:
    if c["connector"] in ("J2", "J3"):
        x, y, _ = c["position"]
        # Solder joint with the cut pin end showing on top.
        pcb.cyl(x, y, TOP, TOP + 0.55, 0.8, "tin", n=12, inset=0.3)
        pcb.cbox(x, y, TOP + 0.55, 0.5, 0.5, 0.35, "gold")
pcb.build(root)

for conn in board["connectors"]:
    part = Part("connector:" + conn["id"], mats)
    lo, hi = conn["bounds"]["min"], conn["bounds"]["max"]
    pins = contacts_of(board, conn["id"])
    if conn["id"] in ("J2", "J3"):
        for c in pins:
            x, y, z = c["position"]
            k, o = 0.4, 1.27
            part.prism([(x - o + k, y - o), (x + o - k, y - o), (x + o, y - o + k), (x + o, y + o - k),
                        (x + o - k, y + o), (x - o + k, y + o), (x - o, y + o - k), (x - o, y - o + k)], hi[2] - 2.54, hi[2], "black")
            part.pin_down(x, y, z, hi[2] - 2.54, 0.64, "gold")
    else:
        # Micro-USB: metal shell with the narrow trapezium mouth, a tongue and five contacts.
        z0, z1 = lo[2], hi[2]
        outer = [(-2.9, z0), (2.9, z0), (3.75, z0 + 1.0), (3.75, z1), (-3.75, z1), (-3.75, z0 + 1.0)]
        inner = [(-2.6, z0 + .3), (2.6, z0 + .3), (3.45, z0 + 1.15), (3.45, z1 - .3), (-3.45, z1 - .3), (-3.45, z0 + 1.15)]
        part.prism(outer, lo[0], lo[0] + 5.0, "steel", holes=[inner], axis="x")
        part.prism(outer, lo[0] + 5.0, hi[0], "steel", axis="x")
        part.box(lo[0] + 0.8, lo[0] + 5.0, -1.85, 1.85, z0 + 1.45, z0 + 1.95, "black")
        for c in pins:
            y = c["position"][1]
            part.box(lo[0] + 1.0, lo[0] + 5.0, y - 0.15, y + 0.15, z0 + 1.35, z0 + 1.45, "gold")
    part.build(root)

# One printed texture covers the module: antenna track on its end, name on the metal lid.
mx1 = HX + 6.04
mx0 = mx1 - 25.5
mod = Artwork("esp32-module", mx0, mx1, -9.0, 9.0, BLACK, px_per_mm=18)
mod.box(mx0 + 1.0, mx0 + 18.7, -7.95, 7.95, "#c4c1b8")
mod.text("ESP32-WROOM-32E", mx0 + 14.6, 0, 1.75, "#4a4946", -90, "CENTER", 0.01)
ax = mx0 + 20.1
path = [(ax, 6.9), (mx1 - 0.6, 6.9), (mx1 - 0.6, 4.2), (ax + 0.9, 4.2), (ax + 0.9, 1.7), (mx1 - 0.6, 1.7), (mx1 - 0.6, -0.8),
        (ax + 0.9, -0.8), (ax + 0.9, -3.3), (mx1 - 0.6, -3.3), (mx1 - 0.6, -6.9), (ax - 1.0, -6.9), (mx1 - 0.6, -4.7), (ax - 1.0, -4.7)]
for i, ((x0, y0), (x1, y1)) in enumerate(zip(path, path[1:])):
    if i != 11:
        mod.box(min(x0, x1) - 0.25, max(x0, x1) + 0.25, min(y0, y1) - 0.25, max(y0, y1) + 0.25, "#4a5058")
module_image = mod.image()
mats["module"] = material("modulePrinted", "#ffffff", 0, 0.45, module_image)
mats["lid"] = material("lidPrinted", "#ffffff", 0.75, 0.42, module_image)

chips = Part("components", mats)
# ESP32-WROOM-32E: 18 x 25.5 x 3.1 mm, 0.8 mm board, 15.8 x 17.6 mm metal lid.
chips.prism(rect(mx0, mx1, -9.0, 9.0), TOP, TOP + 0.8, "pcb", top_mat="module", uv=mod.uv)
chips.prism(rect(mx0 + 1.05, mx0 + 18.65, -7.9, 7.9), TOP + 0.8, TOP + 3.1, "shield", top_mat="lid", uv=mod.uv, inset=0.2)
for i in range(14):
    x = mx0 + 1.5 + 1.27 * i
    for s in (-1, 1):
        chips.cbox(x, s * 8.62, TOP, 0.9, 0.85, 0.83, "gold")
        chips.cbox(x, s * 9.2, TOP, 0.9, 0.5, 0.3, "tin")
for i in range(10):
    y = -5.715 + 1.27 * i
    chips.cbox(mx0 + 0.38, y, TOP, 0.85, 0.9, 0.83, "gold")
    chips.cbox(mx0 - 0.25, y, TOP, 0.5, 0.9, 0.3, "tin")
# 3.3 V regulator (SOT-223) with its tab towards header J3.
chips.cbox(-5.0, 0.35, TOP + 0.05, 6.5, 3.5, 1.6, "chip", 0.12)
chips.cbox(-5.0, -2.9, TOP, 3.1, 2.0, 0.35, "tin")
for dx in (-2.3, 0, 2.3):
    chips.cbox(-5.0 + dx, 2.95, TOP, 0.75, 1.9, 0.35, "tin")
# CP2102N USB to serial chip, 5 x 5 mm.
chips.cbox(-11.9, 0.0, TOP, 5.0, 5.0, 0.8, "chip", 0.05)
for i in range(7):
    o = -1.5 + 0.5 * i
    for dx, dy, sx, sy in ((o, 2.6, .25, .5), (o, -2.6, .25, .5), (2.6, o, .5, .25), (-2.6, o, .5, .25)):
        chips.cbox(-11.9 + dx, dy, TOP, sx, sy, 0.1, "tin")
# EN and Boot buttons.
for y in (7.95, -7.95):
    chips.cbox(-20.3, y, TOP, 4.0, 3.0, 1.5, "steel", 0.1)
    chips.prism([(-20.3 + a * 1.1, y + b * 0.75) for a, b in circle(0, 0, 1, 20)], TOP + 1.5, TOP + 2.0, "black", inset=0.1)
    for s in (-1, 1):
        chips.cbox(-20.3 + s * 2.5, y, TOP, 1.0, 1.4, 0.3, "tin")
# Two transistors, the power light, and small capacitors and resistors.
for x, flip in ((-4.75, 1), (-12.6, -1)):
    chips.cbox(x, -7.6, TOP + 0.05, 1.3, 2.9, 1.0, "chip", 0.05)
    chips.cbox(x + flip * 1.1, -7.6, TOP, 0.8, 0.45, 0.15, "tin")
    for dy in (-0.95, 0.95):
        chips.cbox(x - flip * 1.1, -7.6 + dy, TOP, 0.8, 0.45, 0.15, "tin")
chips.smd(-11.1, 7.75, TOP, 1.7, 0.9, 0.7, "ledRed")
for x, y in ((-3.2, 7.75), (-3.2, 5.6), (-6.75, 5.6)):
    chips.smd(x, y, TOP, 2.0, 1.25, 0.9, "ceramic")
for x in (-5.65, -6.65, -7.65):
    chips.smd(x, 7.6, TOP, 1.0, 0.5, 0.4, "chip", "y")
for i in range(4):
    chips.smd(-9.4 - 0.98 * i, 4.85, TOP, 1.0, 0.5, 0.4, "chip", "y")
for x, y in ((-13.9, 5.35), (-13.9, 4.35), (-13.9, 7.75), (-17.8, 5.35), (-9.8, -4.05), (-9.8, -4.95), (-14.2, -4.05), (-14.2, -4.95), (-17.8, -5.3)):
    chips.smd(x, y, TOP, 1.0, 0.5, 0.45, "ceramic")
for y in (1.5, 0.1, -1.25):
    chips.smd(-16.3, y, TOP, 1.6, 0.8, 0.6, "chip")
chips.smd(-15.8, 4.85, TOP, 2.6, 1.3, 1.0, "chip", "y")
chips.build(root)

finish(board, NAME, root)

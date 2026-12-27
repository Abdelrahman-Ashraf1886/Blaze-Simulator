"""Builds arduino-uno-r3.glb and its pictures from arduino-uno-r3.json.

blender --background --python src/three/boards/build/arduino_uno_r3.py [-- --no-render | -- top angle]

Part positions come from Arduino's CC BY-SA 4.0 CAD file (UNO-TH_Rev3e.brd), read as numbers.
Part heights, and the printed artwork, are estimated from the product photos.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from common import (Artwork, Part, circle, contacts_of, female_header, finish, load, male_header,  # noqa: E402
                    material, rect, reset, standard_materials)

NAME = "arduino-uno-r3"
TEAL, INK, PAD = "#0b7f83", "#f1f6f5", "#cfd3d2"

reset()
board = load(NAME)
mats = standard_materials()
length, width, thick = board["size"]["mm"]
TOP = thick / 2
OX, OY = length / 2, width / 2


def cad(x, y):
    return x - OX, y - OY


# Board outline from the CAD dimension layer: 1 mm corner arcs on the left and bottom right.
def arc(cx, cy, a0, n=5):
    import math
    return [(cx + math.cos(math.radians(a0 + 90 * i / n)), cy + math.sin(math.radians(a0 + 90 * i / n))) for i in range(n + 1)]


outline = [cad(*p) for p in [*arc(1, 1, 180), *arc(65.04, 1, 270), (66.04, 2.54), (68.58, 5.08), (68.58, 37.846),
                             (66.04, 40.386), (66.04, 51.816), (64.516, 53.34), *arc(1, 52.34, 90)]]

# ---- Printed top face ----
art = Artwork("uno-top", -OX, OX, -OY, OY, TEAL, px_per_mm=22)


def label(s, x, y, size, rot=0, colour=INK, bold=0.012, align="CENTER"):
    art.text(s, *cad(x, y), size, colour, rot, align, bold)


def band(x0, x1, y0, y1, colour=INK):
    a, b = cad(x0, y0), cad(x1, y1)
    art.box(a[0], b[0], a[1], b[1], colour)


# Pin labels come straight from the JSON, beside their own contact.
band(25.45, 27.4, 45.35, 49.4)
band(39.55, 44.35, 3.95, 7.75)
for c in board["contacts"]:
    x, y, _ = c["position"]
    text = c["printedLabel"]
    if not text or c["id"] in ("SDA", "SCL", "GND_1", "GND_2"):
        continue
    if c["connector"] in ("DIGITAL_LOW", "DIGITAL_HIGH"):
        art.text(text, x, y - 1.75, 1.75, TEAL if text == "GND" else INK, 90, "RIGHT", 0.012)
    elif c["connector"] in ("POWER", "ANALOG"):
        art.text(text, x, y + 1.75, 1.75, INK, 90, "LEFT", 0.012)
label("GND", 41.95, 5.85, 1.75, colour=TEAL)
# Section names, as on the production board.
band(29.0, 48.6, 43.55, 45.0)
label("DIGITAL - PWM~", 38.8, 44.27, 1.55, colour=TEAL)
band(48.6, 63.9, 43.55, 43.75)
band(41.0, 47.2, 8.35, 9.9)
label("POWER", 44.1, 9.12, 1.6, colour=TEAL)
band(49.6, 60.0, 8.35, 9.9)
label("ANALOG IN", 54.8, 9.12, 1.6, colour=TEAL)
label("TX>", 60.2, 44.95, 1.3, 90)
label("RX<", 63.1, 44.95, 1.3, 90)
label("ARDUINO", 38.9, 34.0, 2.9, bold=0.02)
band(32.2, 40.2, 26.6, 30.1)
label("UNO", 36.2, 28.35, 2.9, colour=TEAL, bold=0.02)
a, b = cad(32.2, 26.6), cad(45.9, 30.1)
art.frame(a[0], b[0], a[1], b[1], 0.2, INK)
label("R3", 43.0, 28.35, 2.9, bold=0.01)
label("ON", 61.4, 36.6, 1.4)
label("L", 25.4, 42.1, 1.4)
label("TX", 25.1, 36.6, 1.4)
label("RX", 25.1, 34.3, 1.4)
label("ICSP", 64.9, 32.6, 1.3)
label("RESET", 0.95, 49.4, 1.3, 90)
label("JP2", 16.1, 41.1, 1.2, 90)
label("RST EN", 25.0, 27.3, 1.0, 90)
for x0, x1, y0, y1 in ((17.0, 22.1, 38.6, 43.7), (26.3, 29.6, 26.3, 28.3)):
    a, b = cad(x0, y0), cad(x1, y1)
    art.frame(a[0], b[0], a[1], b[1], 0.15, INK)
for x in (27.5, 28.4):
    band(x - 0.35, x + 0.35, 26.7, 27.9, PAD)

root = bpy.data.objects.new(NAME, None)
bpy.context.scene.collection.objects.link(root)

mats["pcb"] = material("pcbTeal", TEAL, 0.0, 0.45)
mats["pcbTop"] = material("pcbTealPrinted", "#ffffff", 0.0, 0.45, art.image())

pcb = Part("board", mats)
holes = [circle(*h["position"], h["diameter"] / 2, 24) for h in board["mountingHoles"]]
pcb.prism(outline, -TOP, TOP, "pcb", holes=holes, top_mat="pcbTop", uv=art.uv)
# Solder tails under the board.
for c in board["contacts"]:
    if c["connector"] not in ("USB", "POWER_JACK", "JP2"):
        x, y, _ = c["position"]
        pcb.prism(circle(x, y, 0.85, 8), -TOP - 0.05, -TOP, "tin")
        pcb.cyl(x, y, -TOP - 1.4, -TOP - 0.05, 0.32, "tin", n=6)
pcb.build(root)

# ---- Pin headers ----
for conn in board["connectors"]:
    cid, part = conn["id"], Part("connector:" + conn["id"], mats)
    lo, hi = conn["bounds"]["min"], conn["bounds"]["max"]
    pins = contacts_of(board, cid)
    if conn["type"].startswith("Female pin socket"):
        female_header(part, conn, pins)
    elif conn["type"].startswith("Male pin header"):
        male_header(part, conn, pins)
    elif cid == "JP2":
        for c in pins:
            part.tube(c["position"][0], c["position"][1], lo[2], hi[2], 0.95, 0.475, "tin", n=20)
        # Thin printed corner marks give the pad group its CAD outline.
        for x in (lo[0], hi[0] - 0.12):
            for y in (lo[1], hi[1] - 0.12):
                part.box(x, x + 0.12, y, y + 0.12, lo[2], hi[2], "white")
    elif cid == "USB":
        # Metal shell with a square opening, white tongue and four contacts.
        cy, w = (lo[1] + hi[1]) / 2, hi[1] - lo[1]
        z0, z1 = lo[2], hi[2]
        k = 1.7
        mouth = [(cy - 4.2, z0 + 1.6), (cy + 4.2, z0 + 1.6), (cy + 4.2, z0 + 7.7), (cy + 4.2 - k, z0 + 9.4), (cy - 4.2 + k, z0 + 9.4), (cy - 4.2, z0 + 7.7)]
        shell = rect(lo[1], hi[1], z0, z1)
        part.prism(shell, lo[0], lo[0] + 9, "steel", holes=[mouth], axis="x")
        part.prism(shell, lo[0] + 9, hi[0], "steel", axis="x")
        part.box(lo[0] + 0.9, lo[0] + 9, cy - 2.8, cy + 2.8, z0 + 4.05, z0 + 7.25, "white", 0.2)
        for c in pins:
            _, y, z = c["position"]
            upper = z > z0 + 5.5
            zc = z0 + 7.25 if upper else z0 + 3.93
            part.box(lo[0] + 1.6, lo[0] + 9, y - 0.5, y + 0.5, zc, zc + 0.12, "gold")
    elif cid == "POWER_JACK":
        jack, cz = pins[0]["position"], pins[0]["position"][2]
        cy = jack[1]
        n = 28
        bore = [(cy + x, cz + y) for x, y in circle(0, 0, 3.15, n)]
        part.prism(rect(lo[1], hi[1], lo[2], hi[2]), lo[0], lo[0] + 3.6, "black", holes=[bore], axis="x")
        body = [(cy - 4.0, lo[2]), (cy + 4.0, lo[2])] + [(cy + x, cz + y) for x, y in circle(0, 0, 4.0, n)[:n // 2 + 1]]
        part.prism(body, lo[0] + 3.6, lo[0] + 9.6, "black", holes=[bore], axis="x")
        part.prism(body, lo[0] + 9.6, hi[0] - 0.4, "black", axis="x")
        part.cyl(cy, cz, lo[0] + 1.2, lo[0] + 9.6, 1.0, "steel", axis="x", n=16)
        part.box(hi[0] - 0.4, hi[0], cy - 1.6, cy + 1.6, lo[2], lo[2] + 6.5, "tin")
        part.box(lo[0] + 6.0, lo[0] + 10.5, lo[1] + 0.05, lo[1] + 0.35, lo[2], lo[2] + 5.0, "tin")
    part.build(root)

# ---- Chips and other large parts ----
chips = Part("components", mats)
# ATmega328P in a 28-pin socket. CAD: centre (46.355, 16.383), pins 2.54 mm apart, rows 7.62 mm apart.
x, y = cad(46.355, 16.383)
chips.box(x - 17.9, x + 17.9, y - 5.0, y + 5.0, TOP + 0.4, TOP + 4.2, "black", 0.15)
notch = [(x + 17.45, y + 1.3)] + [(x + 17.45 - v, y + u) for u, v in ((1.2, .6), (.7, 1.1), (0, 1.3), (-.7, 1.1), (-1.2, .6))] + [(x + 17.45, y - 1.3)]
body = [(x - 17.45, y - 3.2), (x + 17.45, y - 3.2), *notch[::-1], (x + 17.45, y + 3.2), (x - 17.45, y + 3.2)]
chips.prism(body, TOP + 4.6, TOP + 8.0, "chip")
for dx in (-9.2, 9.2):
    chips.cyl(x + dx, y, TOP + 8.0, TOP + 8.01, 1.3, "black", n=24)
for i in range(14):
    px = x - 16.51 + 2.54 * i
    for s in (-1, 1):
        chips.box(px - 0.7, px + 0.7, y + s * 3.95 - 0.15, y + s * 3.95 + 0.15, TOP + 4.2, TOP + 6.7, "tin")
        chips.box(px - 0.7, px + 0.7, min(y + s * 3.2, y + s * 4.1), max(y + s * 3.2, y + s * 4.1), TOP + 6.5, TOP + 6.75, "tin")
# ATmega16U2, 5 x 5 mm leadless package.
x, y = cad(19.939, 34.671)
chips.cbox(x, y, TOP, 5.0, 5.0, 0.9, "chip", 0.05)
for i in range(8):
    o = -1.75 + 0.5 * i
    for dx, dy, sx, sy in ((o, 2.55, .25, .35), (o, -2.55, .25, .35), (2.55, o, .35, .25), (-2.55, o, .35, .25)):
        chips.cbox(x + dx, y + dy, TOP, sx, sy, 0.12, "tin")
# 16 MHz crystal can.
x, y = cad(18.923, 26.162)
can = [(x + 3.3 + 2.2 * u, y + 2.2 * v) for u, v in circle(0, 0, 1, 24)[18:] + circle(0, 0, 1, 24)[:7]]
can += [(2 * x - a, 2 * y - b) for a, b in can]
chips.prism(can, TOP, TOP + 3.5, "steel", inset=0.45)
# Two 47 uF capacitors on square plastic bases.
for cx in (18.415, 25.527):
    x, y = cad(cx, 9.144)
    chips.cbox(x, y, TOP, 6.6, 6.6, 0.9, "black")
    chips.cyl(x, y, TOP + 0.9, TOP + 5.8, 3.15, "steel", n=32, inset=0.3)
    chips.prism([(x + a, y + b) for a, b in [p for p in circle(0, 0, 2.7, 32) if p[0] < -1.2]], TOP + 5.8, TOP + 5.82, "chip")
# 5 V regulator (SOT-223), CAD centre (7.747, 17.399), tab towards the board edge.
x, y = cad(7.747, 17.399)
chips.cbox(x, y, TOP + 0.05, 3.6, 6.5, 1.6, "chip", 0.12)
chips.cbox(x - 2.7, y, TOP, 1.9, 3.1, 0.35, "tin")
for dy in (-2.3, 0, 2.3):
    chips.cbox(x + 2.7, y + dy, TOP, 1.9, 0.75, 0.35, "tin")
# Reset button.
x, y = cad(6.35, 49.403)
chips.cbox(x, y, TOP, 5.95, 4.4, 2.0, "steel", 0.1)
chips.cyl(x, y, TOP + 2.0, TOP + 2.9, 1.25, "white", n=20, inset=0.15)
for dx in (-3.3, 3.3):
    for dy in (-1.85, 0, 1.85):
        chips.cbox(x + dx, y + dy, TOP, 0.75, 0.8, 0.3, "tin")
# Protection diode, fuse, op-amp, 3.3 V regulator, MOSFET and signal diodes.
chips.smd(*cad(21.59, 2.794), TOP, 5.2, 3.5, 2.2, "chip")
chips.smd(*cad(4.064, 26.543), TOP, 4.6, 3.2, 0.7, "chip", "y", "gold")
x, y = cad(19.05, 20.32)
chips.cbox(x, y, TOP + 0.05, 3.0, 3.0, 0.9, "chip", 0.05)
for i in range(4):
    for s in (-1, 1):
        chips.cbox(x - 0.975 + 0.65 * i, y + s * 2.0, TOP, 0.3, 1.0, 0.2, "tin")
x, y = cad(21.971, 15.24)
chips.cbox(x, y, TOP + 0.05, 1.6, 2.9, 1.1, "chip", 0.05)
for dx, dy in ((-1.2, -.95), (-1.2, 0), (-1.2, .95), (1.2, -.95), (1.2, .95)):
    chips.cbox(x + dx, y + dy, TOP, 0.7, 0.4, 0.2, "tin")
x, y = cad(8.128, 26.543)
chips.cbox(x, y, TOP + 0.05, 1.4, 2.9, 1.0, "chip", 0.05)
for dx, dy in ((-1.1, 0), (1.1, -.95), (1.1, .95)):
    chips.cbox(x + dx, y + dy, TOP, 0.7, 0.45, 0.2, "tin")
for p in ((59.436, 27.94), (13.081, 46.228)):
    chips.smd(*cad(*p), TOP, 3.6, 1.5, 1.4, "chip", "y")
# Resonator and small capacitors and resistors.
chips.smd(*cad(41.275, 24.892), TOP, 3.2, 1.3, 0.9, "black")
for *p, along in ((12.065, 29.845, "x"), (27.94, 44.45, "x"), (27.94, 31.496, "x"), (18.415, 15.367, "y"), (27.94, 29.845, "x"),
                  (12.7, 39.37, "x"), (12.7, 33.655, "x"), (45.72, 22.86, "x"), (12.7, 41.91, "x"), (25.527, 15.367, "y"),
                  (16.002, 29.591, "x"), (22.225, 29.591, "x"), (44.323, 10.541, "x")):
    chips.smd(*cad(*p), TOP, 1.6, 0.85, 0.8, "ceramic", along)
for *p, along in ((41.275, 22.733, "x"), (19.05, 29.591, "x")):
    chips.smd(*cad(*p), TOP, 1.6, 0.85, 0.45, "chip", along)
chips.smd(*cad(39.116, 8.128), TOP, 2.0, 1.25, 1.0, "ceramic")
chips.smd(*cad(7.62, 45.085), TOP, 2.0, 1.25, 0.9, "chip")
# Four-way resistor arrays: 3.2 x 1.6 mm.
for cx, cy in ((27.94, 39.37), (27.94, 23.876), (58.42, 33.782), (12.827, 36.83)):
    x, y = cad(cx, cy)
    chips.cbox(x, y, TOP, 1.2, 3.2, 0.5, "chip")
    for i in range(4):
        for s in (-1, 1):
            chips.cbox(x + s * 0.7, y - 1.2 + 0.8 * i, TOP, 0.35, 0.45, 0.48, "tin")
for *p, colour, along in ((58.42, 36.576, "ledGreen", "x"), (27.94, 34.29, "ledYellow", "x"), (27.94, 36.576, "ledYellow", "x"), (27.94, 42.164, "ledYellow", "x")):
    chips.smd(*cad(*p), TOP, 2.0, 1.25, 0.8, colour, along)
chips.build(root)

finish(board, NAME, root)

"""Builds holybro-pixhawk-6c.glb and its pictures from holybro-pixhawk-6c.json.

blender --background --python src/three/boards/build/holybro_pixhawk_6c.py [-- --no-render | -- top angle]

The case follows Holybro's dimensions drawing. Socket positions come from the JSON, which holds
numbers measured in Holybro's CAD; the CAD file itself is not used here. The inside is simplified.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from common import Artwork, Part, circle, contacts_of, finish, load, material, offset, rect, reset, rounded, standard_materials  # noqa: E402

NAME = "holybro-pixhawk-6c"
CASE, INK = "#1c1e21", "#e4e6e8"

reset()
board = load(NAME)
mats = standard_materials()
length, width, height = board["size"]["mm"]
HX, HY = length / 2, width / 2
BOTTOM, FRONT, REAR = -height / 2, height / 2, height / 2 - 2.0
PART = BOTTOM + 5.1                 # parting line, from the drawing
S0, S1 = 5.5, 11.5                  # the slope between the rear and front roofs
CH = 2.0                            # chamfer
WALL = 1.5
LOW = -4.5                          # lower edge of the side openings
sockets = {c["id"]: c for c in board["connectors"]}
top_sockets = [c for c in board["connectors"] if c["wireDirection"] == [0, 0, 1]]
screws = [h["position"] for h in board["mountingHoles"]]

# ---- Printed roof ----
art = Artwork("pixhawk-top", -HX, HX, -HY, HY, CASE, px_per_mm=22)
for c in top_sockets:
    lo, hi = c["bounds"]["min"], c["bounds"]["max"]
    x = (lo[0] + hi[0]) / 2 + 3.72
    art.text(c["printedLabel"], x, (lo[1] + hi[1]) / 2, 1.6, INK, -90, "CENTER", 0.008, 0.86)
art.poly([(37.7, 0), (28.7, 2.2), (29.7, 0.9), (29.9, 0), (29.7, -0.9), (28.7, -2.2)], INK)
art.text("pixhawk 6C", 17.0, 0, 3.9, INK, -90, "CENTER", 0.02)
for side, name in ((1, "I/O"), (-1, "FMU")):
    for x, text in ((27.75, "PWR"), (23.75, "B/E"), (19.75, "ACT")):
        art.text(text, x, side * 16, 1.3, INK, -90)
    for x0, x1, y0, y1 in ((16.8, 26.9, 18.55, 18.7), (26.75, 26.9, 17.4, 18.7), (16.8, 16.95, 17.4, 18.7)):
        art.box(x0, x1, min(side * y0, side * y1), max(side * y0, side * y1), INK)
    art.box(20.0, 23.8, side * 18.6 - 0.4, side * 18.6 + 0.4, CASE)
    art.text(name, 21.9, side * 18.62, 1.3, INK, 180 if side > 0 else 0)

root = bpy.data.objects.new(NAME, None)
bpy.context.scene.collection.objects.link(root)
mats["case"] = material("caseBlack", CASE, 0.35, 0.5)
mats["caseTop"] = material("caseBlackPrinted", "#ffffff", 0.35, 0.5, art.image())
mats["pcb"] = material("pcbBlack", "#15171a", 0, 0.6)

case = Part("board", mats)
plan = [(HX, HY - CH), (HX - CH, HY), (S1, HY), (S0, HY), (-HX + CH, HY), (-HX, HY - CH),
        (-HX, -HY + CH), (-HX + CH, -HY), (S0, -HY), (S1, -HY), (HX - CH, -HY), (HX, -HY + CH)]


def roof(x):
    return FRONT if x >= S1 else REAR


# Upper half: walls, a 2 mm chamfer and the slope, as one skin.
k = CH * (2 ** 0.5 - 1)
inner = [(HX - CH, HY - CH - k), (HX - CH - k, HY - CH), (S1, HY - CH), (S0, HY - CH), (-HX + CH + k, HY - CH), (-HX + CH, HY - CH - k)]
inner += [(x, -y) for x, y in inner[::-1]]
n = len(plan)
v = [(x, y, PART + 0.1) for x, y in plan] + [(x, y, roof(x) - CH) for x, y in plan] + [(x, y, roof(x)) for x, y in inner]
f = [(a + r, (a + 1) % n + r, (a + 1) % n + r + n, a + r + n) for r in (0, n) for a in range(n)]
i3, i2, i9, i8 = 2 * n + 3, 2 * n + 2, 2 * n + 9, 2 * n + 8
f.append((i3, i8, i9, i2))
case._add(v, f, "case")
bores = [circle(x, y, 2.1, 24) for x, y in screws]
front = [inner[0], inner[1], inner[2], inner[9], inner[10], inner[11]]
rear = [inner[3], inner[4], inner[5], inner[6], inner[7], inner[8]]
case.prism(front, FRONT - 1.2, FRONT, "case", holes=[b for b, s in zip(bores, screws) if s[0] > 0], top_mat="caseTop", uv=art.uv)
openings = []
for c in top_sockets:
    lo, hi = c["bounds"]["min"], c["bounds"]["max"]
    x, g = (lo[0] + hi[0]) / 2, 0.3
    openings.append(rounded(x - 2.425, x + 2.425, lo[1] - g, hi[1] + g, 0.5, 3))
case.prism(rear, REAR - 1.2, REAR, "case", holes=openings + [b for b, s in zip(bores, screws) if s[0] < 0], top_mat="caseTop", uv=art.uv)
# Screws, and the six light windows.
for x, y in screws:
    z = roof(x)
    case.prism(circle(x, y, 2.05, 24), z - 1.3, z - 0.2, "chip", holes=[circle(x, y, 0.8, 6)], top_mat="chip")
    case.cyl(x, y, z - 1.35, z - 1.0, 2.05, "dark")
for x in (25.9, 21.9, 17.9):
    for y in (16, -16):
        case.cyl(x, y, FRONT, FRONT + 0.005, 0.6, "white", n=16)
# Dark line at the parting line, then the lower half. The side openings reach up to that line,
# so the wall there is simply left out.
case.prism(offset(plan, 0.2), PART - 0.1, PART + 0.1, "dark")
case.prism(plan, BOTTOM, LOW, "case", holes=[circle(x, y, 1.0, 16) for x, y in screws])
a, b = HX - CH, HX - WALL
q = HY - WALL
usb, card = (-3.7, 5.7), (-5.8, 6.1)
Z1 = PART - 0.1
for segment in (
    [(29.6, -HY), (a, -HY), (HX, -HY + CH), (HX, HY - CH), (a, HY), (29.6, HY), (29.6, q), (a - 0.6, q), (b, HY - CH - 0.6), (b, -HY + CH + 0.6), (a - 0.6, -q), (29.6, -q)],
    [(-HX, card[0]), (-HX, -HY + CH), (-a, -HY), (usb[0], -HY), (usb[0], -q), (-a + 0.6, -q), (-b, -HY + CH + 0.6), (-b, card[0])],
    [(15.4, HY), (-a, HY), (-HX, HY - CH), (-HX, card[1]), (-b, card[1]), (-b, HY - CH - 0.6), (-a + 0.6, q), (15.4, q)],
):
    case.prism(segment, LOW, Z1, "case")
case.box(usb[1], 15.4, -HY, -q, LOW, Z1, "case")
case.box(-HX, -b, *card, LOW, -3.4, "case")
for x, s in ((usb[0], 1), (usb[1], -1)):
    case.prism([(LOW, x), (LOW + 1.2, x), (LOW, x + s * 1.2)], -HY, -q, "case", axis="y")
# Circuit board and memory card socket.
case.box(-40.4, 40.4, -20, 20, -1.3, -0.3, "pcb")
case.box(-26.0, 39.0, -14.5, 16.3, LOW, -1.3, "dark")
case.box(-40.6, -27.0, card[0] + 0.3, card[1] - 0.3, -3.2, -1.3, "steel")
case.box(-40.75, -40.6, card[0] + 0.8, card[1] - 0.8, -2.8, -1.7, "dark")

# Side labels.
for side, text in ((1, "FMU Debug"), (-1, "I/O Debug")):
    decal = Artwork("side" + str(side), 0, 14, 0, 2.6, CASE, px_per_mm=16)
    decal.text(text, 7, 1.3, 1.9, INK)
    mats["side" + str(side)] = material("sideLabel" + ("Left" if side > 0 else "Right"), "#ffffff", 0.35, 0.5, decal.image())
    y = side * (HY + 0.005)
    left, right = 22.5 + side * 7, 22.5 - side * 7
    case.quad([(left, y, 0.0), (right, y, 0.0), (right, y, 2.6), (left, y, 2.6)], "side" + str(side), [(0, 0), (1, 0), (1, 1), (0, 1)])
case.build(root)

# ---- Sockets ----
for conn in board["connectors"]:
    cid, part = conn["id"], Part("connector:" + conn["id"], mats)
    (x0, y0, z0), (x1, y1, z1) = conn["bounds"]["min"], conn["bounds"]["max"]
    pins = contacts_of(board, cid)
    if conn["type"].startswith("JST GH"):
        # Plug space at the front, latch window behind it, two small slots beside the window.
        w = y1 - y0
        cy = (y0 + y1) / 2
        plug = [(x1 - 2.9, cy - w / 2 + 1.0), (x1 - 0.45, cy - w / 2 + 1.0), (x1 - 0.45, cy + w / 2 - 1.0), (x1 - 2.9, cy + w / 2 - 1.0),
                (x1 - 2.9, cy + w / 2 - 1.45), (x1 - 2.1, cy + w / 2 - 1.45), (x1 - 2.1, cy - w / 2 + 1.45), (x1 - 2.9, cy - w / 2 + 1.45)]
        latch = rect(x0 + 0.4, x0 + 1.75, cy - w / 2 + 1.85, cy + w / 2 - 1.85)
        slots = [rect(x0 + 0.4, x0 + 0.9, *sorted((cy + s * (w / 2 - 0.5), cy + s * (w / 2 - 1.5)))) for s in (-1, 1)]
        part.box(x0, x1, y0, y1, z0, z0 + 0.9, "ivory")
        part.prism(rect(x0, x1, y0, y1), z0 + 0.9, z1, "ivory", holes=[plug, latch, *slots])
        for c in pins:
            x, y, _ = c["position"]
            part.pin(x, y, z0 + 0.9, z1 - 0.7, 0.22, "tin")
            part.cbox(x1 - 0.55, y, z0 + 0.9, 0.2, 0.22, z1 - z0 - 1.6, "tin")
    elif conn["type"].startswith("JST ZH"):
        part.box(x0, x1, y0, y1, z0, z0 + 1.0, "ivory")
        part.prism(rect(x0, x1, y0, y1), z0 + 1.0, z1, "ivory", holes=[rect(x0 + 0.5, x1 - 0.6, y0 + 1.2, y1 - 1.2)])
        for c in pins:
            x, y, _ = c["position"]
            part.pin(x, y, z0 + 1.0, z1 - 0.6, 0.45, "tin")
    elif conn["type"].startswith("JST SH"):
        side = conn["wireDirection"][1]
        back, mouth = (y0, y1) if side > 0 else (y1, y0)
        lo, hi = sorted((mouth, mouth - side * 3.0))
        opening = [(-3.87, x0 + 0.9), (-3.87, x1 - 0.9), (-1.76, x1 - 0.9), (-1.76, x0 + 0.9)]
        part.prism([(z0, x0), (z0, x1), (z1, x1), (z1, x0)], lo, hi, "ivory", holes=[opening], axis="y")
        part.box(x0, x1, *sorted((back, mouth - side * 3.0)), z0, z1, "ivory")
        for c in pins:
            x, _, z = c["position"]
            part.box(x - 0.13, x + 0.13, *sorted((mouth - side * 3.0, mouth - side * 0.6)), z - 0.13, z + 0.13, "tin")
    else:
        cx, cz, _ = (x0 + x1) / 2, (z0 + z1) / 2, 0
        shell, mouth = rounded(z0, z1, x0, x1, 1.55, 6), rounded(z0 + 0.3, z1 - 0.3, x0 + 0.3, x1 - 0.3, 1.25, 6)
        part.prism(shell, y0, y0 + 6.0, "steel", holes=[mouth], axis="y")
        part.prism(shell, y0 + 6.0, y1, "steel", axis="y")
        part.box(cx - 3.2, cx + 3.2, y0 + 0.8, y0 + 6.0, cz - 0.35, cz + 0.35, "black")
    part.build(root)

finish(board, NAME, root, views={"top": ((0, 0, 1), True), "angle": ((-0.75, -1.0, 1.1), False), "left": ((0, 1, 0), True)})

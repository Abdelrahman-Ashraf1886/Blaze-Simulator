"""Campus visual layers. Only positions read from V8 are collision authority."""

import math
import engineering
from campus_mesh import Scene, local


def coach(q):
    # Blue rear, white luggage panels, dark window band and tall windscreen
    # visible in the Academy tour. Origin is the V8 bounding-box centre.
    q.box("paint", 0, 0, 0, 11.94, 2.48, 2.9)
    q.box("keel", -5.13, 0, 0.02, 1.63, 2.5, 2.88)
    q.box("shade", 5.978, 0, 0.54, 0.018, 2.42, 1.73)
    q.box("slate", 5.984, 0, -0.58, 0.03, 1.78, 0.35)
    for side in (-1, 1):
        q.box("shade", 0, 1.251 * side, 0.59, 11.92, 0.022, 1.38)
        q.box("blue", -4.57, 1.269 * side, -0.78, 2.69, 0.019, 1.31)
        q.box("shade", 4.46, 1.267 * side, -0.57, 1.05, 0.021, 1.67)
        q.box("paint", 5.99, side * 0.87, -0.88, 0.022, 0.47, 0.18)
        q.box("red", -5.986, side * 1.01, -0.52, 0.036, 0.24, 0.65)
        for j in range(10):
            q.box("frame", -5.35 + 1.13 * j, side * 1.27, 0.58, 0.038, 0.035, 1.4)
        for j in range(4):
            q.box("plinth", -2.2 + 1.38 * j, side * 1.26, -0.77, 0.017, 0.02, 1.19)
        for x in (-3.65, 3.68):
            q.rod("rubber", (x, 0.89 * side, -1.24), (x, 1.284 * side, -1.24), 0.532, 28)
            q.rod("steel", (x, 1.285 * side, -1.24), (x, 1.306 * side, -1.24), 0.31, 24)
            q.rod("slate", (x, 1.306 * side, -1.24), (x, 1.31 * side, -1.24), 0.151, 16)


def frontage(q, w, height, medical):
    # Keep plain punched bays between vertical glazed strips at the clinics.
    stories = max(1, round(height / 4))
    step = height / stories
    bays = max(2, int(w / (4.8 if medical else 5.5)))
    span = w / bays
    for b in range(bays):
        x = (b + 0.5) * span - w / 2
        strip = medical and b % 4 in (1, 2)
        if strip:
            q.box("stone", x, -0.026, 0, span * 0.91, 0.052, height - 0.22)
        for j in range(stories):
            z = -height / 2 + (j + 0.54) * step
            if medical and not strip:
                for k in (-1, 1):
                    q.box("shade", x + k * span * 0.14, -0.036, z, span * 0.199, 0.065, step * 0.4)
            else:
                q.box("window" if (j + b) % 4 else "shade", x, -0.061, z, span * 0.82, 0.064, step * 0.75)
                q.box("frame", x, -0.104, z, 0.067, 0.035, step * 0.75)
                q.box("plinth", x, -0.095, z - step * 0.38, span * 0.86, 0.18, 0.095)
    q.box("chalk", 0, -0.046, height / 2 - 0.11, w, 0.109, 0.225)


def field(scene, i):
    row = scene.rows[i]
    if i in (1193, 1194, 1195, 1196, 1197, 1199):
        q = scene.anchor(i, "F_Netting")
        a, b, h = row["size"]
        if a < b:
            q = q.at(0, 0, 0, math.pi / 2)
        w = max(a, b)
        for k in range(int(w / 0.235) + 1):
            x = -w / 2 + k * w / int(w / 0.235)
            q.box("frame", x, 0, 0, 0.055 if k % 13 == 0 else 0.007, 0.009, h)
        for k in range(28):
            q.box("frame", 0, 0, h * (k / 27 - 0.5), w, 0.009, 0.009)
    else:
        scene.anchor(i, "F_Pitch", "chalk" if i < 1193 else "steel")


def terrain(scene):
    q = scene.part("Ground")
    q.box("sand", -220, 130, -0.18, 2300, 2300, 0.32)
    q.box("pavers", -243, 130, -0.029, 613, 363, 0.043)
    q = scene.part("Landscaping")
    for x, y, w, d in (
        (-20, -9, 22, 12),
        (22, -7, 22, 12),
        (33, 84, 12, 141),
        (-27, 291, 53, 33),
        (-280, 296, 41, 23),
        (-369, 296, 40, 23),
        (-179, 208, 21, 55),
        (-16, 90, 41, 13),
        (-124, 141, 71, 29),
        (-465, 56, 51, 75),
        (-75, 0, 69, 15),
    ):
        q.box("lawn", x, y, -0.006, w, d, 0.014)
    q = scene.part("F_Pitch").at(-26.99, 294.19)
    for j in range(12):
        q.box("turf" if j % 2 else "grass", (j - 5.5) * 3.61, 0, 0.036, 3.61, 24.1, 0.071)
    q.ring("chalk", 0, 0, 0.075, 3, 0.04, 48)
    q.box("chalk", 0, 0, 0.076, 0.095, 21.9, 0.008)
    for sign in (-1, 1):
        q.box("chalk", 0, sign * 10.95, 0.076, 38.4, 0.095, 0.008)
        q.box("chalk", sign * 19.2, 0, 0.076, 0.095, 21.91, 0.008)
        q.box("chalk", sign * 14.2, 0, 0.076, 0.095, 10.4, 0.008)
        for k in (-1, 1):
            q.box("chalk", sign * 16.7, k * 5.2, 0.076, 5, 0.095, 0.008)
    q = scene.part("Promenades")
    for x, y, w, d in ((-76, 160, 176, 11), (-61, 261, 177, 12), (-200, 165, 50, 8), (-23, 22, 11, 45)):
        q.box("brick", x, y, -0.005, w, d, 0.011)
    # Gate canopy with pale trim, shadow reveals and a central geometric
    # crest. Sign wording and flag colours are unverified and omitted.
    gate = scene.part("G")
    gate.box("stone", -313.71, 317.30, 6.42, 64.05, 0.12, 0.76)
    gate.box("slate", -313.71, 317.38, 6.42, 36, 0.041, 0.37)
    for k in range(8):
        a = k * math.pi / 4
        b = a + math.pi / 4
        gate.rod(
            "bronze",
            (-313.71 + 0.34 * math.sin(a), 317.44, 6.42 + 0.34 * math.cos(a)),
            (-313.71 + 0.34 * math.sin(b), 317.44, 6.42 + 0.34 * math.cos(b)),
            0.04,
            8,
        )
    for x in (-297, -313):
        gate.box("blacktop", x, 365, -0.012, 13, 70, 0.03)
        for i in range(14):
            gate.box("chalk", x, 332 + 5 * i, 0.005, 0.12, 2.8, 0.005)
    # Construction pads and workshop aprons are estimates at grade.
    x, y, _ = local(scene.rows[449]["center"])
    scene.part("Works").box("sand", x, y, -0.022, 94, 103, 0.049)
    for x, y, w, d in (
        (-229, 34, 144, 74),
        (-411, 9, 115, 67),
        (-390, 122, 14, 169),
        (-371, 182, 10, 74),
        (-187, 131, 16, 56),
        (-470, 241, 9, 68),
        (-29, 132, 14, 31),
    ):
        scene.part("Works").box("sand" if y <= 40 else "grass", x, y, -0.004, w, d, 0.018)
    # Deliberately separate inferred at-grade surfaces from physics proxies.
    for j, (x, y, w, d) in enumerate(
        (
            (-25, -34, 172, 25),
            (49, 116, 24, 277),
            (-297, 286, 13, 88),
            (-313, 288, 13, 84),
            (-63, 262, 168, 15),
        )
    ):
        q = scene.part("Roads").at(x, y, 0.002 + j * 0.001)
        if d > w:
            q = q.at(0, 0, 0, math.pi / 2)
            d, w = w, d
        q.box("blacktop", 0, 0, -0.009, w, d, 0.018)
        for k in range(int(w / 5)):
            q.box("chalk", -w / 2 + 2.5 + k * 5, 0, 0.001, 2, 0.119, 0.002)
        for sign in (-1, 1):
            for k in range(int(w / 2)):
                q.box(
                    "gold" if k % 2 else "slate",
                    -w / 2 + 1 + k * 2,
                    sign * (d / 2 - 0.12),
                    0.013,
                    2,
                    0.235,
                    0.026,
                )
    q = scene.part("B1_Apron")
    q.box("blacktop", 0, -16, -0.002, 74, 8, 0.009)
    for i in range(-36, 37):
        q.box("plinth", i, -8, -0.002, 0.012, 7.95, 0.012)
        if i % 3 == 0:
            q.box("gold", i, -12.57, 0.004, 1.15, 0.097, 0.003)
    for y in range(16):
        q.box("plinth", 0, -11.94 + y * 0.5, -0.002, 73, 0.012, 0.012)
    for k in range(38):
        q.box("plinth" if k % 2 else "stone", k - 18.5, -11.91, 0.039, 0.993, 0.14, 0.075)
    for side in (-1, 1):
        x = side * 7
        q.box("plinth", x, -14.13, 0.015, 1.1, 1.76, 0.027)
        for i in range(12):
            q.box("frame", x - 0.46 + 0.084 * i, -14.13, 0.032, 0.044, 1.56, 0.01)
        q.box("lawn", side * 19.3, -7.73, 0.007, 16.6, 7.9, 0.016)
    for x in (-6.6, -5.6, 5.6, 6.6):
        q.rod("steel", (x, -3.18, 1.72), (x, -6.44, 0.92), 0.028)
        for y, z in ((-3.18, 1.72), (-6.44, 0.92)):
            q.post("steel", x, y, z - 0.44, 0.021, 0.88)
    # Palm crowns are visual estimates on existing tall site-post anchors.
    q = scene.part("Planting")
    for i in range(111, 198):
        row = scene.rows[i]
        if row["type"] != "cylinder" or row["height"] < 4:
            continue
        x, y, z = local(row["center"])
        palm = q.at(x, y, z * 2)
        for k in range(12):
            p = palm.at(0, 0, 0, k * 2.4)
            h = 0.8 + 0.5 * math.cos(k * 2.4)
            p.rod("leaf", (0, 0, -0.26), (1.2, 0, h), 0.069, 6, 0.025)
            p.rod("leaf", (1.2, 0, h), (2.57, 0, h - 0.94), 0.086, 6, 0.024)
            for j in range(8):
                for side in (-1, 1):
                    p.rod(
                        "leaf" if j % 2 else "grass",
                        (1.12 + j * 0.165, 0, h - 0.118 * j),
                        (1.5 + j * 0.158, side * 0.47, h - 0.52 - 0.118 * j),
                        0.066,
                        4,
                        0.008,
                    )


def create():
    scene = Scene()
    engineering.build(scene)
    terrain(scene)
    for i, row in enumerate(scene.rows):
        if i in scene.anchors:
            continue
        zone = row["zone"].replace(" ", "_")
        if row["kind"] == "vehicle":
            coach(scene.anchor(i, "Coach1237" if i == 1237 else zone + "_Buses"))
            continue
        if zone == "F":
            field(scene, i)
            continue
        if row["type"] == "cylinder":
            palm = 111 <= i < 198 and row["height"] >= 4
            q = scene.anchor(i, zone, "oakDark" if palm else "limestone" if row["radius"] > 1 else "steel")
            if i == 974:
                for z in (-2.35, -1.98, 1.55):
                    q.post("bronze", 0, 0, z, 2.17, 0.095, 48)
                for j in range(16):
                    p = q.at(0, 0, 0, j * math.tau / 16)
                    p.box("slate", 2.115, 0, -0.26, 0.067, 0.46, 2.4)
                q.post("limestone", 0, 0, 2.15, 2.14, 0.5, 48, 1.76)
            continue
        w, d, h = row["size"]
        if zone in ("N1", "N2", "E1", "E2", "E3", "E4", "E5"):
            scene.anchor(i, zone, "concrete")
            continue
        medical = zone.startswith("A") and zone != "AI"
        q = scene.anchor(
            i,
            zone,
            (
                "concrete"
                if zone.startswith("Site")
                else "stone" if h < 1 else "chalk" if medical else "limestone"
            ),
        )
        if i == 968:
            for s in (-1, 1):
                q.box("slate", 0, d * s / 2, 0, w * 0.68, 0.10, h * 0.74)
                q.box("limestone", 0, (d / 2 + 0.08) * s, -0.77, w * 0.49, 0.16, h * 0.49)
                q.box("shade", 0, (d / 2 + 0.19) * s, -2.61, 3, 0.08, 5.2)
            continue
        if i == 978:
            q.box("frame", 0, 0, 0.21, w + 0.15, d + 0.15, 0.24)
        if min(w, d) > 6 and h > 3.5:
            for s in (-1, 1):
                frontage(q.at(0, -s * d / 2, 0, 0 if s == 1 else math.pi), w, h, medical)
                frontage(q.at(s * w / 2, 0, 0, s * math.pi / 2), d, h, medical)
            q.box("plinth", 0, 0, h / 2 - 0.02, w + 0.16, d + 0.16, 0.12)
        if zone.startswith("Medical_") and h > 3 and max(w, d) > 8 and min(w, d) < 0.2:
            # Recessed dark glazing above the central doorway, seen at 0:46.
            panel = q.at(0, 0, 0, math.pi / 2)
            panel.box("shade", 0, 0.096, 0, d - 0.18, 0.05, h - 0.22)
            for j in range(7):
                panel.box("steel", j * d / 6 - d / 2, 0.13, 0, 0.045, 0.05, h - 0.23)
            panel.box("frame", 0, 0.13, 0.64, d, 0.08, 0.064)
        if zone.startswith("Medical_") and h >= 18 and max(w, d) > 7:
            p = q if w > d else q.at(0, 0, 0, math.pi / 2)
            for s in (-1, 1):
                frontage(p.at(0, -s * min(w, d) / 2, 0, 0 if s == 1 else math.pi), max(w, d), h, True)
    return scene

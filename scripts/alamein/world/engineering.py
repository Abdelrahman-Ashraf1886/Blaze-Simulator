"""B1. Photo-guided fabric and exhibits, registered to V8, not surveyed."""

import math
import random
from campus_mesh import local


def facade(p, width, count):
    # Five storeys of steel-framed ribbon windows. Three lights between
    # structural piers, inset shadow boxes, operable vents and guard rails.
    bay = width / count
    for j in range(5):
        base = 4.85 + 3.9 * j
        p.box("frame", 0, -0.012, base + 1.8, width, 0.024, 3.65)
        for i in range(count):
            x = (i + 0.5 - count / 2) * bay
            q = p.at(x, 0, base)
            for k in (-1, 0, 1):
                q.box(
                    "shade" if (i + 2 * j + k) % 7 == 0 else "window",
                    k * bay / 3,
                    -0.034,
                    1.78,
                    bay / 3 - 0.045,
                    0.028,
                    3.43,
                )
            for k in (-1, 1):
                q.box("steel", k * bay / 6, -0.064, 1.79, 0.042, 0.048, 3.44)
            q.box("stone", -bay / 2, -0.105, 1.79, 0.15, 0.21, 3.58)
            q.post("steel", -bay / 2 + 0.33, -0.085, 1.78, 0.12, 3.55)
            for h in (0.23, 0.38, 0.53, 0.68, 0.83):
                q.rod("steel", (-bay / 2, -0.28, h), (bay / 2, -0.28, h), 0.017, 8)
            for k in (-0.47, 0, 0.47):
                q.box("steel", k * bay, -0.28, 0.45, 0.034, 0.034, 0.9)
        for h in (2.22, 2.92):
            p.box("frame", 0, -0.105, base + h, width + 0.08, 0.19, 0.09)
        p.box("plinth", 0, -0.122, base, width + 0.18, 0.27, 0.34)
        p.box("steel", 0, -0.153, base + 0.175, width + 0.19, 0.31, 0.032)
    p.box("stone", 0, -0.155, 24.19, width + 0.27, 0.34, 0.31)


def shell(scene):
    for i in range(319, 350):
        mat = "limestone"
        if i <= 325 or 346 <= i <= 348 or i == 330:
            mat = "stone"
        if i in (329, 334):
            mat = "clear"
        if i == 344:
            mat = "slate"
        scene.anchor(i, "B1_Entrance" if i < 335 else "B1_Envelope", mat)
    front = scene.part("B1_CurtainWall")
    facade(front.at(0, -4.3), 14.5, 5)
    facade(front.at(15.97, 18.65, 0, math.pi / 2), 22.1, 8)
    for x in (-2.96, -1.0325, 1.0325, 2.96):
        front.box("frame", x, -0.091, 2.62, 0.085, 0.085, 3.65)
    front.box("frame", 0, -0.135, 3.4, 6, 0.10, 0.11)
    front.box("clear", 0, -0.12, 3.93, 2, 0.04, 0.94)
    for x in (-1.033, 1.033):
        front.box("steel", x, -0.139, 1.9, 0.032, 0.026, 0.66)
    for x in (-4.2, 0, 4.2):
        front.post("lamp", x, -2, 4.634, 0.115, 0.024)
    for x in (-6.8, 6.8):
        front.box("slate", x, -0.157, 2.34, 1.04, 0.04, 1.39)
    for x in (-8.55, 8.55):
        front.box("plinth", x, -4.215, 0.54, 0.91, 0.04, 1.09)
    front.box("slate", 12.22, 2.8, 13.48, 0.78, 3.98, 24.6)
    for j in range(6):
        for k in range(9):
            front.box("frame", 16.036, 32.8, 2 + j * 3.9 + k * 0.18, 0.2, 2, 0.06)
    # Stone plinth around the side wing and entrance piers.
    front.box("plinth", 15.986, 22, 0.44, 0.035, 34.68, 0.88)
    front.box("plinth", 14.1, 5.042, 0.44, 3.57, 0.045, 0.88)
    front.post("plinth", 10.77, 0.6, 0.48, 1.728, 0.96, 54)
    front.box("plinth", 12.495, 2.8, 0.48, 0.045, 4.4, 0.96)
    for x in (-5.71, 5.71):
        front.box("plinth", x, -3.54, 1.1, 0.696, 0.869, 0.62)
    for j in range(7):
        front.box("plinth", 15.977, 22, 1.16 + j * 0.44, 0.013, 31, 0.014)


def railing(q, length):
    count = math.ceil(length / 1.35)
    for j in range(count):
        q.box("rail", (j + 0.5) * length / count, 0, 0.48, length / count - 0.02, 0.022, 0.94)
        q.box("frame", j * length / count, 0, 0.48, 0.025, 0.035, 0.96)
    q.box("frame", length / 2, 0, 0.05, length, 0.05, 0.1)
    q.rod("steel", (0, 0, 1), (length, 0, 1), 0.035)


def galleries(scene):
    for i in range(354, 433):
        if i in (415, 416, 417):
            scene.anchor(i, "B1_Skylights" if i < 417 else "B1_HallGlass", "clear")
        elif 422 <= i <= 427:
            col = scene.anchor(i, "B1_RibbedColumns", "blue")
            for n in range(48):
                a = n * math.tau / 48
                col.post("keel", 0.481 * math.cos(a), 0.481 * math.sin(a), 0, 0.018, 23.74, 6)
        elif i in (429, 430, 431, 432):
            scene.anchor(i, "B1_Reception", {429: "stone", 430: "oak", 431: "oakLight", 432: "stone"}[i])
        elif 409 <= i <= 414:
            scene.anchor(i, "B1_Roof", "chalk")
        elif i < 409:
            floor, part = divmod(i - 354, 11)
            scene.anchor(i, f"B1_Level_{floor+1}", "chalk" if part < 6 else "stone")
        else:
            scene.anchor(i, "B1_Hall", "chalk")
    for j in range(5):
        q = scene.part(f"B1_Level_{j+1}").at(0, 0, 5.39 + j * 3.9)
        for x, y, n, direction in (
            (-5, 5.54, 8, 0),
            (-5, 14.26, 8, 0),
            (-4.96, 5.5, 8.8, 1),
            (2.96, 5.5, 8.8, 1),
            (-15.1, 21.34, 16.7, 0),
            (1.61, 21.34, 13.8, 1),
            (-15.1, 35.1, 16.7, 0),
        ):
            railing(q.at(x, y, 0, direction * math.pi / 2), n)
        for x in (-3, 0, 3):
            for y in (16, 19.6):
                q.post("lamp", x, y, -0.75, 0.113, 0.024)
        for x in (-12, -8, -4, 0):
            q.post("lamp", x, 19.95, -0.755, 0.10, 0.04)
        for y in (23, 26, 29, 32, 34):
            q.post("lamp", 3.46, y, -0.755, 0.10, 0.04)
        for y in (6.5, 9, 11.5, 13.6):
            for x in (-6, 4):
                q.post("lamp", x, y, -0.755, 0.089, 0.04)
        if j < 2:
            for x in (-10, -4):
                q.ring("lamp", x, 19.6, 2.57, 0.78, 0.026)
                q.rod("steel", (x + 0.76, 19.6, 2.57), (x + 0.76, 19.6, 3.16), 0.012, 6)
    glass = scene.part("B1_HallGlass")
    for k in range(13):
        glass.box("frame", -15.56, 21.22 + 1.46 * k, 12.93, 0.12, 0.062, 24.33)
    for j in range(11):
        glass.box("frame", -15.56, 29.92, 1.05 + 2.28 * j, 0.14, 17.71, 0.07)
    for z in (4.9, 12.7, 20.5):
        glass.box("frame", -15.26, 29.94, z, 0.10, 17.73, 0.08)
        for j in range(24):
            glass.rod("frame", (-15.55, 21.2 + 0.73 * j, z), (-15.26, 21.93 + 0.73 * j, z), 0.026, 6)
    sky = scene.part("B1_Skylights")
    for i in (415, 416):
        row = scene.rows[i]
        x, y, _ = local(row["center"])
        w, d, _ = row["size"]
        for k in range(11):
            sky.box("stone", x - w / 2 + w * k / 10, y, 24.45, 0.09, d, 0.18)
        for k in range(13):
            sky.box("oakLight", x + 0.2 * w, y - d / 2 + d * k / 12, 24.5, w * 0.59, 0.21, 0.085)
        for sign in (-1, 1):
            sky.box("lamp", x + sign * w * 0.495, y, 24.35, 0.045, d, 0.045)


def furnishings(scene):
    q = scene.part("B1_Reception")
    for k in range(61):
        q.box(["oak", "oakLight", "oak", "oakDark"][k % 4], -2.34 + k * 0.173, 14.15, 2.67, 0.172, 0.06, 3.72)
    q.box("slate", 6.8, 11.306, 1.515, 2.75, 0.051, 0.76)
    q.box("oakDark", 6.8, 11.85, 1.957, 5.23, 1.08, 0.026)
    for x in (-1.4, 1.1):
        q.box("frame", x, 14.08, 2.25, 2.22, 0.07, 2.9)
        for j in (-1, 1):
            q.box("steel", x + j * 0.45, 14.03, 2.14, 0.884, 0.045, 2.68)
        q.box("lamp", x + 0.56, 14.002, 3.5, 0.091, 0.01, 0.025)
    # A decorative medallion without inventing academy seal text.
    for k in range(32):
        a, b = k * math.tau / 32, (k + 1) * math.tau / 32
        q.rod(
            "bronze",
            (3 + 0.65 * math.cos(a), 14.076, 2.99 + 0.65 * math.sin(a)),
            (3 + 0.65 * math.cos(b), 14.076, 2.99 + 0.65 * math.sin(b)),
            0.032,
            8,
        )
    for x in (-7, -4, 0, 4, 7):
        q.box("lamp", x, 3, 4.64, 0.053, 4.15, 0.018)
    for x in (-7, 8.8):
        q.box("lamp", x, 9.9, 4.64, 0.044, 8.42, 0.018)
    for y in (15.5, 20):
        q.box("lamp", -3, y, 4.64, 21, 0.055, 0.018)
    for i in range(433, 443):
        p = scene.anchor(i, "B1_Details", "red" if i < 435 else "steel" if i == 435 else "clay")
        if i < 435:
            p.post("frame", 0, 0, 0.41, 0.064, 0.1)
            p.box("rubber", 0.04, 0, 0.48, 0.16, 0.04, 0.04)
        elif i > 435:
            p.post("oakDark", 0, 0, 0.93, 0.048, 1.48)
            for j in range(13):
                t = p.at(0, 0, 1.5, j * 2.4)
                t.rod("leaf", (0, 0, 0), (0.28, 0, 0.5 * math.sin(j * 3.46) + 0.2), 0.058, 6, 0.008)
    tiles = scene.part("B1_Terrazzo")
    for j in range(39):
        for i in range(32):
            if j < 6 and not 7 <= i <= 24:
                continue
            tiles.box(
                "granite" if j < 21 or (j * 7 + i * 13) % 5 == 0 else "tile",
                i - 15.5,
                j + 0.24,
                0.794,
                0.997,
                0.997,
                0.009,
            )
    wall = scene.part("B1_Mural")
    rng = random.Random(314)
    # Small ceramic tesserae on the tall return beside the curtain wall.
    for u in range(38):
        for v in range(70):
            if rng.random() < 0.93 - (v / 79) ** 2 - abs(u - 19) / 53:
                wall.box(
                    rng.choice(["slate", "blue", "oakDark", "clay", "plinth", "stone"]),
                    -14.71 + u * 0.18,
                    35.145,
                    17.6 - abs(u - 19) * 0.14 - v * 0.18,
                    0.153,
                    0.04,
                    0.153,
                )


def exhibits(scene):
    for i in (443, 444, 445):
        q = scene.anchor(i, "B1_Exhibits", "oak")
        q.box("chalk", 0.04, 0, 0, 0.022, 0.64, 2.2)
        for j in range(7):
            q.box(["red", "gold", "teal"][j % 3], 0.058, j * 0.089 - 0.267, -0.85, 0.015, 0.084, 0.24)
            q.box("slate", 0.058, 0, 0.12 + j * 0.102, 0.012, 0.38, 0.012)
    kart = scene.anchor(446, "B1_Kart")
    kart.box("rubber", 0, 0, 0, 1.93, 0.53, 0.15)
    kart.box("teal", 0.64, 0, 0.135, 0.56, 0.4, 0.19)
    for side in (-1, 1):
        kart.rod("teal", (-0.83, 0.26 * side, 0.05), (0.83, 0.26 * side, 0.09), 0.052)
        kart.rod("rubber", (-0.52, 0.2 * side, 0.02), (-0.69, 0.24 * side, 0.52), 0.084)
        for end in (-0.7, 0.7):
            kart.rod("rubber", (end, 0.22 * side, -0.056), (end, 0.37 * side, -0.056), 0.19, 24)
            kart.rod("steel", (end, 0.37 * side, -0.056), (end, 0.38 * side, -0.056), 0.087)
    kart.box("rubber", -0.32, 0, 0.21, 0.46, 0.38, 0.16)
    for sign in (-1, 1):
        kart.rod("teal", (-0.59, 0.19 * sign, 0.45), (0.64, 0.19 * sign, 0.15), 0.032)
        kart.rod("teal", (0.76, 0.15 * sign, 0.27), (0.97, 0.18 * sign, 0.04), 0.04)
    kart.rod("frame", (0.41, 0, 0.07), (0.24, 0, 0.39), 0.029)
    kart.ring("rubber", 0.24, 0, 0.39, 0.15, 0.024, 14)
    scene.anchor(448, "B1_Aircraft")
    p = scene.anchor(447, "B1_Aircraft")
    # Loft the aircraft from elliptical sections along the V8 fuselage axis.
    rings = [
        (-3.86, 0.08, 0.11, 0.38),
        (-2.78, 0.21, 0.26, 0.31),
        (-0.83, 0.57, 0.64, 0.08),
        (0.16, 0.63, 0.75, 0.06),
        (0.92, 0.59, 0.67, 0.02),
        (1.63, 0.51, 0.43, -0.08),
        (2.97, 0.415, 0.35, -0.07),
        (3.38, 0.32, 0.3, -0.07),
        (3.52, 0.14, 0.18, -0.07),
    ]
    for j, (a, b) in enumerate(zip(rings, rings[1:])):
        for k in range(28):

            def point(s, n):
                x, w, h, z = s
                t = math.tau * n / 28
                return x, w * math.cos(t), z + h * math.sin(t)

            mat = "keel" if k >= 15 else "paint"
            if j in (2, 3, 4) and 1 <= k <= 13 and (j == 4 or k not in (6, 7)):
                mat = "shade"
            p.solid(mat, [point(a, k), point(a, k + 1), point(b, k + 1), point(b, k)], [(0, 1, 2, 3)])
    # Cabin pillars, a spinner and segmented wheel hubs preserve the
    # aircraft silhouette from both ends of the atrium.
    for side in (-1, 1):
        for x, w, h in ((-0.67, 0.58, 0.68), (0.15, 0.63, 0.75), (0.92, 0.59, 0.67)):
            p.rod("paint", (x, side * w, 0.08), (x, side * w * 0.69, h * 0.77), 0.03, 10)
        p.box("paint", -0.07, side * 2.72, -0.31, 1.47, 5.06, 0.11)
        p.box("keel", -0.07, side * 5.19, -0.3, 1.43, 0.10, 0.12)
        p.box("paint", -3.03, side * 0.93, 0.42, 0.82, 1.86, 0.07)
        p.rod("steel", (0.11, 0.52 * side, -0.31), (-0.34, 1.24 * side, -0.77), 0.052)
        p.rod("rubber", (-0.34, 1.17 * side, -0.77), (-0.34, 1.31 * side, -0.77), 0.205, 24)
        p.rod("steel", (-0.34, 1.31 * side, -0.77), (-0.34, 1.33 * side, -0.77), 0.095, 20)
        p.rod("red", (-2.76, 0.22 * side, 0.24), (-0.85, 0.56 * side, -0.062), 0.017)
    p.rod("steel", (2.71, 0, -0.32), (2.6, 0, -0.79), 0.052)
    p.rod("rubber", (2.6, -0.06, -0.79), (2.6, 0.06, -0.79), 0.179, 24)
    p.rod("paint", (3.52, 0, -0.07), (3.92, 0, -0.07), 0.192, 28, 0.027)
    for i in range(3):
        a = i * math.tau / 3 + 0.52
        p.rod(
            "rubber",
            (3.59, 0, -0.07),
            (3.59, 0.88 * math.cos(a), -0.07 + 0.88 * math.sin(a)),
            0.092,
            12,
            0.049,
        )
    p.solid(
        "paint",
        [
            (x, y, z)
            for y in (-0.047, 0.047)
            for x, z in ((-3.82, 0.36), (-2.01, 0.31), (-3.18, 0.98), (-3.9, 0.98))
        ],
        [(0, 1, 2, 3), (7, 6, 5, 4), (4, 5, 1, 0), (5, 6, 2, 1), (6, 7, 3, 2), (7, 4, 0, 3)],
    )


def build(scene):
    shell(scene)
    galleries(scene)
    furnishings(scene)
    exhibits(scene)

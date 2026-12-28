"""Prepare the remaining batch 2 models from the local research index."""
import argparse
import math

from pixhawk_library import BOARDS, WARNING, bounds, enclosure, flag, overlaps, read, write

SHORT = "holybro-"
FINISHED = {
    "holybro-pm02-v3.json": "holybro-pm02-v3",
    "holybro-pdb-60a.json": "holybro-pdb-60a",
    "holybro-sik-radio-v3-100mw.json": "holybro-sik-v3-100mw",
}
CASED = {
    "dronecan-m9n-gps", "dronecan-rm3100", "durandal", "h-flow", "h-rtk-mosaic-g5",
    "m9n-m10-gps-v2", "micro-m9n-m10-gps", "microhard-radio", "microhard-radio-v2",
    "pix32-v5-v6", "pm08-can", "remote-id", "sik-radio-v3-1w", "ubec-12a", "xbp9x-radio",
}
STACKED = {"kakute-f405-wing-mini": 9, "kakute-h743-wing": 7}
LOWER = {
    "kakute-g4-aio-35a": {"VTX", "PADS_GPS", "PADS_USB", "PADS_LSER"},
    "fettec-fc-g4": {"ESC1", "ESC2", "SER1", "RECEIVER"},
    "kakute-h743-wing": {"USB"},
    "pm06d": {"I2C_PADS"},
}
# Named sides and approximate centres for unmeasured housings. Exact contact
# coordinates, whenever available, come exclusively from the research JSON.
SIDES = {
    "pix32-v5-v6": {"FMU_DEBUG": (1, -1, 10), "USB": (1, -1, -4)},
    "kakute-h743-wing": {"CAN": (1, 1, 6), "I2C": (0, -1, -8), "GPS": (0, -1, 8),
                         "USB": (1, -1, -4)},
    "durandal": {"USB_C": (1, -1, 0)},
    "h-flow": {"CAN": (0, -1, 0)},
    "h-rtk-mosaic-g5": {"UART1": (0, -1, 0), "UART2": (1, 1, -8), "USB": (1, 1, 8),
                        "ANT1": (0, 1, 7), "ANT2": (0, 1, -7)},
    "microhard-radio": {"USB": (0, -1, 11)},
    "microhard-radio-v2": {"DATA": (0, -1, 7), "POWER": (0, -1, -8), "USB": (1, -1, 0)},
    "pm08-can": {"POWER1": (1, -1, 9), "POWER2": (1, -1, -9)},
    "remote-id": {"UART": (0, -1, -6), "CAN": (0, -1, 5)},
    "sik-radio-v3-1w": {"UART": (0, -1, 6), "POWER": (0, -1, -7), "ANT": (0, 1, 0)},
    "xbp9x-radio": {"USB": (0, -1, 10.7)},
}
TOP = (0, 0, 1)
BOTTOM = (0, 0, -1)


def union(*boxes):
    return bounds([min(b["min"][i] for b in boxes) for i in range(3)],
                  [max(b["max"][i] for b in boxes) for i in range(3)])


def point_bounds(points):
    return bounds([min(axis) for axis in zip(*points)], [max(axis) for axis in zip(*points)])


def footprint(style, count, pitch, horizontal):
    """Width across the row, height across rows, and depth behind the mouth."""
    if style == "usb":
        return 8.5, 3, 4
    if style == "terminal":
        return 9.2, 9.2, 6
    if style == "coax":
        return (6, 6, 5) if horizontal else (2.6, 2.6, 1.8)
    if style == "xt":
        margin = 2.8 if pitch < 7 else 4.2
        return pitch + 2 * margin, 2 * margin + 0.5, 9 if pitch < 7 else 13
    if style == "header":
        return ((count - 1) // 3) * pitch + 2, 2 * pitch + 1.6, 5.5
    if style == "mezzanine":
        return 28, 5.4, 2
    return max(4, (count - 1) * pitch + 2), 3.5, 3.5


def connector_style(kind):
    if "screw terminal" in kind:
        return "terminal"
    if "solder" in kind or "motor pads" in kind or "battery pads" in kind:
        return "pads"
    if "xt30" in kind or "xt60" in kind or "xt90" in kind:
        return "xt"
    if "pin header" in kind:
        return "header"
    if kind == "usb" or kind.startswith(("usb-", "micro usb")):
        return "usb"
    if any(fragment in kind for fragment in ("sma", "coaxial", "ipex")):
        return "coax"
    if "panasonic" in kind:
        return "mezzanine"
    return "signal"


def positions_on_grid(count, columns, pitch, row_pitch, axes, centre):
    long, cross = axes
    rows = math.ceil(count / columns)
    result = []
    for i in range(count):
        position = list(centre)
        position[long] += ((i % columns) - (columns - 1) / 2) * pitch
        position[cross] += ((i // columns) - (rows - 1) / 2) * row_pitch
        result.append(position)
    return result


def oriented_box(centre, k, sign, depth, axes, width, height):
    a, b = list(centre), list(centre)
    for axis, half in zip(axes, (width / 2, height / 2)):
        a[axis] -= half
        b[axis] += half
    (a if sign > 0 else b)[k] -= sign * depth
    return bounds(a, b)


def box_shape(box, mat, node):
    return {"box": [v for pair in zip(box["min"], box["max"]) for v in pair], "m": mat, "node": node}


def plate_shape(area, z0, z1, material, holes=(), radius=0.8, node="board"):
    x0, x1, y0, y1 = area
    return {"plate": [x0, x1, y0, y1, z0, z1], "r": radius, "holes": list(holes),
            "m": material, "node": node}


class Drawing:
    def __init__(self, doc):
        self.doc = doc
        self.name = doc["id"].removeprefix(SHORT)
        x, y, height = doc["size"]["mm"]
        self.height = height if height is not None else 7
        self.cased = self.name in CASED
        self.area = [-x / 2, x / 2, -y / 2, y / 2]
        self.outside_area = self.area.copy()
        self.area = {
            "kakute-f405-wing-mini": [-17.5, 12.5, -12.5, 12.5],
            "pm03d": [-35, 35, -35, 35],
            "remote-id": [-18.5, 18.5, -13, 13],
            "h-rtk-mosaic-g5": [-20, 20, -20, 20],
            "h-flow": [-14.2, 14.2, -14.2, 14.2],
            "microhard-radio": [-32.3, 32.3, -18.3, 18.3],
            "microhard-radio-v2": [-28.7, 28.7, -18.2, 18.2],
            "dronecan-rm3100": [-17.05, 17.05, -12.9, 12.9],
            "pm08-can": [-22.45, 22.45, -20.8, 20.8],
            "sik-radio-v3-1w": [-26.8, 26.8, -15.8, 15.8],
            "ubec-12a": [-24.5, 24.5, -16.7, 16.7],
        }.get(self.name, self.area)
        self.bottom = -2 if self.name in LOWER or self.name in ("pdb-300a-top-entry", "pix32-mini-baseboard") else 0
        self.top = {
            "durandal": 14.6, "h-flow": 11.52, "pix32-v5-v6": self.height,
            "pm02d": 1.6, "pm03d": 1.6, "pm06d": 1.2, "pm07": 1.6,
            "pdb-300a-top-entry": 1.32, "pdb-300a-side-entry": 1.32,
            "ubec-12a": 13.3,
        }.get(self.name, self.height if self.cased else 1.6)
        self.shapes, self.occupied, self.connectors, self.recesses = [], [], [], []
        self.holes = [[*h["position"][:2], h["diameter"]] for h in doc["mountingHoles"]
                      if h["diameter"] is not None and None not in h["position"][:2] and not h.get("slotLength")]
        self.occupied.extend(bounds([x - d / 2, y - d / 2, -20], [x + d / 2, y + d / 2, 30])
                             for x, y, d in self.holes)

    def room(self, face, width, depth, thickness, sign, clearance=0.4, central=False):
        x0, x1, y0, y1 = self.area
        xs = list(steps(x0 + width / 2 + 0.5, x1 - width / 2 - 0.5, 0.75))
        ys = list(steps(y1 - thickness / 2 - 0.5, y0 + thickness / 2 + 0.5, -0.75))
        if central:
            xs.sort(key=lambda x: abs(x - (x0 + x1) / 2))
            ys.sort(key=lambda y: abs(y - (y0 + y1) / 2))
        for y in ys:
            for x in xs:
                centre = [x, y, face]
                expanded = oriented_box(centre, 2, sign, depth, (0, 1), width + clearance, thickness + clearance)
                if not any(overlaps(expanded, used) for used in self.occupied):
                    return centre
        raise ValueError(f"{self.name}: no free area for {width:.2f} × {thickness:.2f}")

    def add_body(self):
        lower_board = 0 if self.bottom == 0 else -0.35
        colour = "pcbGreen" if self.doc["kind"] in ("flight-controller-baseboard", "power-distribution-board", "rangefinder") else "pcb"
        if self.cased:
            case_bottom = 2 if self.name == "pix32-v5-v6" else 0
            radius = self.area[1] - 0.01 if self.name in ("dronecan-m9n-gps", "m9n-m10-gps-v2") else 2
            case_holes = [hole for hole in self.holes if self.area[0] + 1.5 < hole[0] < self.area[1] - 1.5
                          and self.area[2] + 1.5 < hole[1] < self.area[3] - 1.5]
            case = plate_shape(self.area, case_bottom, self.top, "darkMetal", case_holes, radius=radius)
            case.update(chamfer=0.35, edgeBevel=0.35)
            pieces, _ = enclosure(case)
            for i, piece in enumerate(pieces):
                piece["node"] = f"enclosure{i}"
            self.shapes.extend(pieces)
        else:
            self.shapes.append(plate_shape(self.area, lower_board, self.top, colour, self.holes))
        if self.name in STACKED:
            upper = STACKED[self.name]
            self.shapes.append(plate_shape(self.area, upper - 1.2, upper, colour, self.holes, node="upperBoard"))
            for hole in self.doc["mountingHoles"]:
                x, y = hole["position"][:2]
                d = hole["diameter"]
                if d is None:
                    self.shapes.append({"cyl": ["z", x, y, self.top, upper - 1.2, 1.45],
                                        "m": "darkMetal", "node": "standoffs"})
                else:
                    self.shapes.append({"tube": ["z", x, y, self.top, upper - 1.2, d / 2 + 0.45, d / 2],
                                        "m": "darkMetal", "node": "standoffs"})
        if self.name in {"remote-id", "h-flow", "h-rtk-mosaic-g5", "microhard-radio-v2", "sik-radio-v3-1w",
                         "ubec-12a", "dronecan-rm3100", "pm08-can"}:
            flange = plate_shape(self.outside_area, 0, 1.05, "darkMetal", self.holes, radius=2, node="mountingFlange")
            flange["slots"] = [[*h["position"][:2], h["diameter"], h["slotLength"]]
                               for h in self.doc["mountingHoles"] if h.get("slotLength")]
            self.shapes.append(flange)
        if self.name == "ubec-12a":
            self.shapes.append(plate_shape([-24.5, 4.7, 0, 16.7], self.top, self.height, "darkMetal", node="raisedCase"))
        if self.name == "pix32-v5-v6":
            self.shapes.extend([
                {"box": [22, 23.4, -5, 5, 3.3, 4.9], "m": "darkMetal", "node": "cardSlot"},
                {"box": [23.39, 23.41, -4.5, 4.5, 3.6, 4.6], "m": "dark", "node": "cardSlot"},
            ])
        if self.name == "pix32-mini-baseboard":
            x0, x1, y0, y1 = 7.75 - 22.4, 7.75 + 22.4, -22.4, 22.4
            for box in ([x0, x1, y0, y0 + 0.25], [x0, x1, y1 - 0.25, y1],
                        [x0, x0 + 0.25, y0 + 0.25, y1 - 0.25], [x1 - 0.25, x1, y0 + 0.25, y1 - 0.25]):
                self.shapes.append({"box": [*box, self.top - 0.012, self.top + 0.012], "m": "grey", "node": "moduleOutline"})

    def pad_face(self, connection, lower):
        if lower:
            return -0.35
        if self.name in STACKED and not connection["id"].startswith("PWR_"):
            return STACKED[self.name]
        return self.top

    def add_pads(self, connection, pins, lower):
        sign = -1 if lower else 1
        z = self.pad_face(connection, lower)
        size = 2.8 if any(word in connection["type"].lower() for word in ("large", "motor", "edge solder")) else 1.35
        if "holes" in connection["type"].lower() or "half-hole" in connection["type"].lower():
            connection["padHole"] = 0.65
        connection["padSize"] = [size, size]
        if not any(p["position"] for p in pins):
            columns = min(len(pins), 10)
            rows = math.ceil(len(pins) / columns)
            pitch = size + 0.5
            centre = self.room(z + sign * 0.12, columns * pitch, 0.12, rows * pitch, sign)
            fallback = positions_on_grid(len(pins), columns, pitch, pitch, (0, 1), centre)
        else:
            fallback = [[0, 0, z + sign * 0.12]] * len(pins)
        positions = preserve(pins, fallback)
        span = point_bounds(positions)
        a, b = span["min"].copy(), span["max"].copy()
        for axis in (0, 1):
            a[axis] -= size / 2
            b[axis] += size / 2
        a[2] = min(a[2] - (0.12 if sign > 0 else 0.08), z - (0.08 if sign < 0 else 0))
        b[2] = max(b[2] + (0.12 if sign < 0 else 0.08), z + (0.08 if sign > 0 else 0))
        return bounds(a, b), positions, BOTTOM if lower else TOP

    def add_socket(self, connection, pins, style, lower):
        kind = connection["type"].lower()
        ident = connection["id"]
        spec = SIDES.get(self.name, {}).get(ident)
        direction = connection["wireDirection"] or (BOTTOM if lower else TOP)
        if style == "mezzanine":
            direction = BOTTOM if self.name in ("pix32-v5-v6", "pix32-mini-baseboard") else TOP
        if spec:
            k, sign, specified = spec
            direction = tuple(sign if i == k else 0 for i in range(3))
        k = next(i for i, v in enumerate(direction) if v)
        sign = direction[k]
        axes = (1 - k, 2) if k < 2 else (0, 1)
        count = len(pins) or connection["contactCount"]
        pitch = connection["pitch"] or (2.54 if style == "header" else 1.25)
        if style == "xt":
            pitch = 5 if "xt30" in kind else 11 if "xt90" in kind else 7.2
            connection["gender"] = "female" if "female" in kind or "pw-f" in kind else "male"
            if "male" not in kind and "female" not in kind and "pw-f" not in kind:
                flag(connection, "schematic plug gender")
        width, height, depth = footprint(style, count, pitch, k < 2)
        compact_sh = style == "signal" and k < 2 and not self.cased and "jst sh" in kind
        if compact_sh:
            width, height, depth = max(3, (count - 1) * pitch + 1.1), 2.4, 1.8
        if style == "coax" and k < 2:
            depth = {"microhard-radio": 9.5, "remote-id": 9.8}.get(self.name, depth)
        original = [p["position"] for p in pins if p["position"]]
        if original and k == 2 and style in ("signal", "xt", "header") and extent(original, 1) > extent(original, 0):
            axes = (1, 0)
        if style == "coax" and not original:
            width = height = 6 if k < 2 else 2.6
        surface = self.pad_face(connection, lower)
        attached_tail = style in ("xt", "signal") and k < 2 and original and (
            "solder joint" in (connection.get("notes") or "") or "solder tails" in (connection.get("notes") or ""))
        if k < 2:
            face = self.area[2 * k + (sign > 0)]
            centre = [0, 0, self.top * 0.5 if self.cased else surface + (-1 if lower else 1) * height / 2]
            if self.cased:
                # Seat the back of each housing inside the case, with the
                # front lip outside the face so its cavity remains visible.
                face += sign * (depth if style == "coax" else 0.75)
            centre[k] = face
            centre[1 - k] = specified if spec else 0
            if self.name == "durandal":
                centre[2] = 5
            if style == "terminal":
                centre[2] = 13.32
            if original:
                centre[1 - k] = midpoint(original, 1 - k)
                if any(p[2] is not None for p in original) and not attached_tail:
                    centre[2] = midpoint(original, 2)
                if not attached_tail:
                    coordinate = midpoint(original, k)
                    centre[k] = coordinate + sign * 0.18 if self.cased else coordinate
            if style == "header" and not self.cased:
                depth = max(depth, sign * (centre[k] - self.area[2 * k + (sign > 0)]) + 1.25)
            if attached_tail:
                reach = 42.1 if self.name == "pm03d" else min(abs(face), abs(midpoint(original, k)) + depth - 0.4)
                centre[k] = sign * reach
                depth = max(depth, abs(centre[k] - midpoint(original, k)) + 0.55)
        else:
            face = surface + sign * depth
            if style == "mezzanine" and sign < 0:
                face = 0 if self.cased else -2.35
            if original:
                centre = [midpoint(original, 0), midpoint(original, 1), face]
                if any(p[2] is not None for p in original):
                    centre[2] = midpoint(original, 2)
                if self.name.startswith("pdb-") and style == "xt":
                    depth = centre[2] - self.top
            elif self.name == "pix32-v5-v6" and style == "mezzanine":
                centre = [-13, 0, face]
                width, height = 30, 7
                axes = (1, 0)
            else:
                centre = self.room(face, width, depth, height, sign)
        if original:
            margin = 9.2 if style == "terminal" else 1.0 if compact_sh else 1.6
            width = max(width, extent(original, axes[0]) + margin)
            height = max(height, extent(original, axes[1]) + 1.3)
        if self.name == "ubec-12a" and ident == "SERVO_OUT":
            centre[2] = self.height
            depth = centre[2] - surface
        housing = oriented_box(centre, k, sign, depth, axes, width, height)
        if self.cased and k < 2 and style != "coax":
            lo, hi = housing["min"].copy(), housing["max"].copy()
            (hi if sign > 0 else lo)[k] += sign * 1.0
            (lo if sign > 0 else hi)[k] -= sign * 0.08
            for axis in axes:
                lo[axis] -= 0.07
                hi[axis] += 0.07
            self.recesses.append([v for pair in zip(lo, hi) for v in pair])
        if style == "header":
            # The electrical tables count each three-pin group together.
            fallback = positions_on_grid(len(pins), 3, pitch, pitch, axes[::-1], centre)
        else:
            fallback = positions_on_grid(len(pins), max(1, len(pins)), pitch, pitch, axes, centre)
        positions = preserve(pins, fallback)
        if attached_tail or (style == "terminal" and original):
            visual = []
            for position in positions:
                point = position.copy()
                point[k] = centre[k]
                if attached_tail:
                    point[2] = centre[2]
                visual.append({"position": point})
            connection["drawingContacts"] = visual
        full = housing
        if style == "terminal":
            support = bounds([housing["min"][0] + 0.2, centre[1] - 4.2, self.top],
                             [housing["max"][0] - 0.2, centre[1] + 4.2, centre[2]])
            connection["shapes"] = [box_shape(support, "black", "terminalBlock")]
            full = union(full, support)
        if positions:
            marker_bounds = point_bounds(positions)
            full = union(full, marker_bounds)
            if full != housing:
                if "drawingContacts" not in connection:
                    connection["drawingContacts"] = [
                        {"position": [max(housing["min"][i] + 0.15, min(housing["max"][i] - 0.15, p[i]))
                                      if i != k else p[i] for i in range(3)]} for p in positions]
                for axis in range(3):
                    if marker_bounds["min"][axis] < housing["min"][axis] or marker_bounds["max"][axis] > housing["max"][axis]:
                        append_tail(connection, housing, union(housing, marker_bounds), axis)
        if full != housing:
            connection["housingBounds"] = housing
        return full, positions, direction

    def add_cable(self, connection, pins, style):
        ident = connection["id"]
        kind = connection["type"].lower()
        sign = 1 if ident in ("BAT_OUT", "LEAD_B") else -1
        face = self.area[sign > 0]
        pitch = connection["pitch"] or (5 if "xt30" in kind else 11 if "xt90" in kind else 7.2 if style == "xt" else 1.25)
        count = connection["contactCount"]
        y = 0
        if ident in ("PLUG10", "PLUG6"):
            y = 11 if ident == "PLUG10" else -11
        z = max(1.5, self.top / 2)
        wire_d = (self.doc.get("cable") or {}).get("diameter") or (3 if style == "xt" or ident.startswith("LEAD_") else 1.9)
        width, height, depth = footprint(style, count, pitch, True)
        if style == "leads":
            width, height, depth = 14.25 + wire_d, wire_d, 2.5
        centre = [face + sign * (max(12, depth + 6) + (4 if ident == "PLUG6" else 0)), y, z]
        housing = oriented_box(centre, 0, sign, depth, (1, 2), width, height)
        fallback = positions_on_grid(len(pins), max(1, len(pins)), pitch if style != "leads" else 14.25, pitch, (1, 2), centre)
        if self.name == "ubec-12a" or (self.name == "pm03d" and ident == "BAT_IN"):
            fallback.reverse()
        if self.name == "pm02d" and len(fallback) == 2:
            # The positive joint runs along the -Y edge and the return leaves
            # from the underside. Keep the shortened housings aligned to them.
            for point in fallback:
                point[1] -= 5
            centre[1] -= 5
            housing = oriented_box(centre, 0, sign, depth, (1, 2), width, height)
        positions = preserve(pins, fallback)
        direction = [sign, 0, 0]
        connection["housingBounds"] = housing
        connection["drawingContacts"] = [{"position": point} for point in fallback]
        if style == "xt":
            connection["gender"] = "female" if "female" in kind else "male"
            if "female" not in kind and "male" not in kind:
                flag(connection, "schematic plug gender")
        if style == "leads":
            connection["wireDiameter"] = wire_d / 0.84
        if style in ("xt", "leads"):
            material = {"B+": "red", "GND": "wireBlack", "B-": "wireBlack"}
            wires = [(wire_d, point, material.get(pin["signal"], "grey")) for pin, point in zip(pins, fallback)]
        else:
            wires = [(wire_d, centre, "wireBlack")]
        exits = self.cable_exits(ident, pins, [point for _, point, _ in wires], wire_d, sign)
        points = []
        for (diameter, point, material), start in zip(wires, exits):
            end = [point[0] - sign * depth, point[1], point[2]]
            # Straight ends keep the jacket seated against the body and plug.
            curve = [start, [start[0] + sign * 3, start[1], start[2]],
                     [end[0] - sign * 2, end[1], end[2]], end]
            connection.setdefault("shapes", []).append({"wire": curve, "d": diameter, "m": material, "smooth": 1})
            points.extend([[p[0], p[1] + s * diameter / 2, p[2] + s * diameter / 2] for p in curve for s in (-1, 1)])
        all_bounds = union(housing, point_bounds([*points, *positions]))
        return all_bounds, positions, direction

    def cable_exits(self, ident, pins, fallback, diameter, sign):
        face = self.area[sign > 0]
        if ident == "POWER_IN" and self.name == "ubec-12a":
            return [[face, p["position"][1], fallback[i][2]] for i, p in enumerate(pins)]
        if ident.startswith("LEAD_"):
            return [[face - sign * 0.2, math.copysign(14.25, p[1]), p[2]] for p in fallback]
        contacts = self.doc["contacts"]
        if self.name == "pm02d":
            positive = next(p["position"] for p in contacts if p["id"] == ("B_PADS_IN" if sign < 0 else "B_PADS_OUT"))
            return [[positive[0], positive[1], positive[2] + diameter * 0.25],
                    [face - sign * 2.5, fallback[1][1], -diameter * 0.35]]
        if ident in ("BAT_IN", "fittedBatteryLead") and self.name in ("pm06-v2", "pm06d", "pm07"):
            pads = {p["signal"]: p["position"] for p in contacts if p["connector"] == "BAT_PADS"}
            return [[pads[pin["signal"]][0], pads[pin["signal"]][1], self.top + diameter * 0.25] for pin in pins]
        if ident in ("BAT_IN", "BAT_OUT") and not self.cased:
            return [[face - sign * 2, p[1] * 0.72, self.top + diameter * 0.33] for p in fallback]
        return [[face - sign * 0.2, p[1], p[2]] for p in fallback]

    def add_connector(self, connection, pins):
        kind = connection["type"].lower()
        ident = connection["id"]
        style = connector_style(kind)
        lower = ident in LOWER.get(self.name, set()) or self.name == "pix32-mini-baseboard"
        if ident.startswith("LEAD_"):
            style = "leads"
        if style == "pads":
            box, positions, direction = self.add_pads(connection, pins, lower)
        elif "cable plug" in kind or "on a cable" in kind or ident.startswith("LEAD_") or ident == "BAT_IN" and "cable" in kind:
            box, positions, direction = self.add_cable(connection, pins, style)
        else:
            box, positions, direction = self.add_socket(connection, pins, style, lower)
        self.occupied.append(box)
        unverified = not pins or any(needs_warning(pin) for pin in pins)
        for pin, position in zip(pins, positions):
            if needs_warning(pin):
                pin["positionBasis"] = "Drawing aid only for missing axes or unresolved contact order. Recorded axes are retained."
                pin["sources"]["position"] = None
                flag(pin, "position")
            else:
                pin["positionBasis"] = "Contact coordinates from local research."
            pin["position"] = [round(v, 4) for v in position]
        if unverified:
            connection["colour"] = "yellow"
            flag(connection, "position")
        if connection["wireDirection"] is None:
            flag(connection, "wireDirection")
        connection["positionBasis"] = "Housing is a drawing aid. See the individual contact markers for sourced axes."
        connection.update(style=style, bounds=box, drawingDirection=direction)
        if connection["wireDirection"] is None:
            connection["wireDirection"] = direction
        self.connectors.append(box)

    def add_components(self):
        surface = STACKED.get(self.name, self.top)
        if self.name == "durandal":
            centre = self.room(self.height, 43, self.height - self.top, 26, 1, central=True)
            x, y, _ = centre
            self.shapes.append(plate_shape([x - 21.5, x + 21.5, y - 13, y + 13], self.top, self.height,
                                           "darkMetal", radius=2.5, node="upperCase"))
        if self.name in ("pm02d", "pm06-v2"):
            x, y = (-9, -2.5) if self.name == "pm02d" else (-13.9, -9.46)
            radius = min(3.25, (self.height - self.top) / 1.7)
            self.shapes.extend([
                {"cyl": ["z", x, y, self.top, self.height - 0.14, radius], "m": "shrink", "node": "capacitor"},
                {"cyl": ["z", x, y, self.height - 0.14, self.height, radius * 0.85], "m": "tin", "node": "capacitor"},
            ])
            self.occupied.append(bounds([x - radius, y - radius, self.top], [x + radius, y + radius, self.height]))
        if self.cased and self.name != "h-flow":
            return
        if self.name in ("h-flow", "pmw3901", "px4flow", "vl53l1x"):
            radius = {"h-flow": 3.9, "pmw3901": 2.4, "px4flow": 5, "vl53l1x": 1.4}[self.name]
            centres = [(-3.5, 0), (5, 0)] if self.name == "h-flow" else [(0, 0)]
            if self.name == "px4flow":
                centres = [(-8, 0), (6, -7), (6, 7)]
            for x, y in centres:
                self.shapes.append({"cyl": ["z", x, y, surface, self.height - 0.15, radius],
                                    "m": "darkMetal", "node": "optics"})
                self.shapes.append({"cyl": ["z", x, y, self.height - 0.15, self.height, radius * 0.64],
                                    "m": "glass", "node": "optics"})
            return
        if self.name.startswith("pdb-"):
            return
        packages = self.doc["mainChips"] or ([{}] if self.doc["kind"] in ("power-module", "voltage-regulator") else [])
        for i, _ in enumerate(packages):
            height = 1.4 if i == 0 else 0.9
            size = min(6 if i == 0 else 4, (self.area[3] - self.area[2]) * 0.35)
            for scale in (1, 0.75, 0.58):
                try:
                    centre = self.room(surface + height, size * scale, height, size * scale, 1, 1.1, central=True)
                except ValueError:
                    continue
                size *= scale
                break
            else:
                continue
            package = oriented_box(centre, 2, 1, height, (0, 1), size, size)
            self.shapes.append(box_shape(package, "chip", "components"))
            self.occupied.append(package)
            for sign in (-1, 1):
                for offset in (-0.32, -0.16, 0, 0.16, 0.32):
                    x = centre[0] + size * offset
                    y = centre[1] + sign * size / 2
                    self.shapes.append({"box": [x - 0.15, x + 0.15, y - 0.36, y + 0.36, surface, surface + 0.16],
                                        "m": "tin", "node": "components"})

    def finish(self):
        self.add_body()
        contacts = self.doc["contacts"]
        groups = {c["id"]: [p for p in contacts if p["connector"] == c["id"]] for c in self.doc["connectors"]}
        for connection in sorted(self.doc["connectors"], key=lambda c: not any(p["position"] for p in groups[c["id"]])):
            self.add_connector(connection, groups[connection["id"]])
        self.add_components()
        cable_hardware = []
        if self.name == "pm07":
            cable = {"id": "fittedBatteryLead", "type": "XT60 on a cable, male", "pitch": 7.2, "contactCount": 2,
                     "colour": "yellow"}
            pins = [{"signal": "B+", "position": None}, {"signal": "GND", "position": None}]
            cable["bounds"], _, cable["wireDirection"] = self.add_cable(cable, pins, "xt")
            cable["style"] = "xt"
            cable_hardware.append(cable)
            self.connectors.append(cable["bounds"])
        self.doc["drawing"] = {
            "shapes": self.shapes,
            "recesses": self.recesses,
            "cableHardware": cable_hardware,
            "render": {"width": 900, "samples": 6,
                       **({"padding": 1.15} if self.name in STACKED or self.name.startswith("pix32-") else {})},
            "views": {
                "angle": [[-0.8, -1, 0.85], False],
                "top": [[0, 0, 1], True],
                **({"bottom": [[0.3, -0.4, -1], False]} if self.name in LOWER or self.name.startswith("pix32-") else {}),
            },
        }
        a, b, c, d = self.area
        self.doc["bounds"] = union(bounds([a, c, self.bottom], [b, d, self.height]), *self.connectors,
                                   *(shape_bounds(s) for s in self.shapes))
        self.doc["modelBasis"] = {
            "catalogModel": None,
            "reason": "Local research dimensions and electrical tables. Surface finish, package dimensions, unmeasured housings and positions, recesses, radii and cable routing are drawing aids. Cables are shown shortened.",
            **({"drawingHeightMm": self.height, "heightBasis": "Drawing aid only. Research thickness is unknown."}
               if self.doc["size"]["mm"][2] is None else {}),
        }
        if self.name == "m9n-m10-gps-v2":
            self.doc["modelBasis"]["reason"] += " Both alternative cable plugs are shown for comparison."
        if self.name == "pm08-can":
            self.doc["modelBasis"]["reason"] += " Shown with the documented tinned lead option."
        if any("position" in pin["notVerified"] for pin in contacts):
            self.doc["wiringWarning"] = WARNING + " Yellow indicates unverified contact positions."
        for item in (*contacts, *self.doc["connectors"]):
            flag(item, *(key for key in ("position", "type", "number", "signal", "positionXY", "height")
                         if key in item["sources"] and item["sources"][key] is None))
        for pin in contacts:
            if pin["voltage"] is None and pin["direction"] != "none":
                flag(pin, "voltage")
            if pin["sources"].get("voltage") is None and pin["direction"] != "ground":
                flag(pin, "voltage")


def steps(start, end, step):
    for i in range(max(0, math.floor((end - start) / step) + 1)):
        yield start + i * step


def values(positions, axis):
    return [p[axis] for p in positions if p[axis] is not None]


def midpoint(positions, axis):
    coords = values(positions, axis)
    return (max(coords) + min(coords)) / 2 if coords else 0


def extent(positions, axis):
    coords = values(positions, axis)
    return max(coords) - min(coords) if coords else 0


def preserve(pins, fallback):
    return [[guess if measured is None else measured for measured, guess in zip(pin["position"] or [None] * 3, point)]
            for pin, point in zip(pins, fallback)]


def needs_warning(pin):
    return not pin["position"] or None in pin["position"] or "position" in pin["notVerified"] or any(
        "contact 1" in flag or "contact order" in flag for flag in pin["notVerified"])


def append_tail(connection, housing, full, axis):
    """Draw a mounting/tail extension from the schematic housing to a measured marker."""
    a, b = housing["min"].copy(), housing["max"].copy()
    for i in range(3):
        if i != axis:
            a[i] = (a[i] + b[i]) / 2 - 0.15
            b[i] = a[i] + 0.3
    a[axis], b[axis] = full["min"][axis], full["max"][axis]
    connection.setdefault("shapes", []).append(box_shape(bounds(a, b), "tin", "terminals"))


def shape_bounds(shape):
    if "plate" in shape or "box" in shape:
        box = shape.get("plate", shape.get("box"))
        return bounds(box[::2], box[1::2])
    if "cyl" in shape or "tube" in shape:
        _, x, y, z0, z1, r, *_ = shape.get("cyl", shape.get("tube"))
        return bounds([x - r, y - r, z0], [x + r, y + r, z1])
    raise ValueError(shape)


def register(entry, doc, path):
    entry.pop("reason", None)
    entry.update(model=path, sizeMm=doc["size"]["mm"], sizeSource=doc["sources"][doc["size"]["source"]]["url"],
                 pinoutSources=sorted({s["url"] for s in doc["sources"].values()}),
                 connectors=len(doc["connectors"]), contacts=len(doc["contacts"]),
                 unverifiedContactPositions=sum("position" in p["notVerified"] for p in doc["contacts"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ids", nargs="*", help="Optional part IDs, as in research filenames")
    parser.add_argument("--register", action="store_true", help="Register models after Blender has exported them")
    args = parser.parse_args()
    research = BOARDS / "research"
    index = read(research / "index.json")
    manifest_path = BOARDS / "library-parts.json"
    manifest = read(manifest_path)
    entries = {e["id"]: e for e in manifest["parts"]}
    carriers = {e["id"]: e for e in manifest["carrierBoards"]}
    files = {entry["file"] for entry in index["components"] if entry["file"]}
    for entry in index["components"]:
        files.update(f"{board.removesuffix('.json')}.json" for board in entry.get("carrierBoards", [])
                     if isinstance(board, str) and (research / f"{board.removesuffix('.json')}.json").exists())
    for file in sorted(files):
        if file.startswith("holybro-pixhawk-") or args.ids and file.removesuffix(".json") not in args.ids:
            continue
        local = read(research / file)
        ident = local["id"]
        model = FINISHED.get(file, f"library/{ident}")
        if None in local["size"]["mm"][:2]:
            if args.register:
                for component in local["componentIds"]:
                    entries[component].update(model=None, reason="Length or width is absent from the local research.")
            continue
        if args.register:
            if not (BOARDS / f"{model}.glb").exists():
                raise FileNotFoundError(f"Export {model} before registering it")
            doc = read(BOARDS / f"{model}.json")
            for component in local["componentIds"]:
                register(entries[component], doc, model)
            if not local["componentIds"]:
                carrier = carriers.setdefault(ident, {"id": ident, "name": doc["name"], "category": doc["kind"]})
                register(carrier, doc, model)
        elif file not in FINISHED:
            Drawing(local).finish()
            write(BOARDS / "library" / file, local, 1)
            print(ident)
    if args.register:
        # The v5 controller also names an older full-size carrier, for which no
        # corresponding connector table is available.
        carriers.setdefault("holybro-pix32-v5-baseboard", {
            "id": "holybro-pix32-v5-baseboard", "name": "Holybro Pix32 v5 standard baseboard",
            "category": "flight-controller-baseboard", "model": None, "sizeMm": [106, 49, None],
            "reason": "The local research identifies the old standard board and its footprint but has no corresponding contact table.",
        })
        manifest["carrierBoards"] = list(carriers.values())
        manifest["partsWithModel"] = sum(bool(e["model"]) for e in manifest["parts"])
        manifest["models"] = len({e["model"] for e in manifest["parts"] + manifest["carrierBoards"] if e["model"]})
        write(manifest_path, manifest, 2)


if __name__ == "__main__":
    main()

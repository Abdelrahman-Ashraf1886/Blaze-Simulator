"""Prepare the Pixhawk library JSON from local research.

Run with Python, then pass the generated IDs to build/library.py in Blender.
Unmeasured geometry is for display only. The electrical tables are copied unchanged.
"""
import json
import re
from pathlib import Path

BOARDS = Path(__file__).resolve().parents[1]
PREFIX = "holybro-pixhawk-"
CARRIERS = ("baseboard-v1", "baseboard-v2a", "mini-baseboard", "jetson-baseboard", "rpi-cm4-5-baseboard")
PARTS = ("5x-6x-rev3", "6x-rev8", "6x-pro", "6x-rt", "6c-mini", "4", *CARRIERS)
NO_MODEL = {"6x-rt": "Height is unverified. The referenced 6X drawing gives two different heights and neither is confirmed for the 6X-RT."}
WARNING = "Verify the socket and contact 1 on the real hardware before wiring."


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write(path, value, indent):
    path.write_text(json.dumps(value, indent=indent, ensure_ascii=False) + "\n", encoding="utf-8")


def flag(item, *fields):
    item["notVerified"] = list(dict.fromkeys([*item["notVerified"], *fields]))


def bounds(lo, hi):
    return {"min": [round(v, 4) for v in lo], "max": [round(v, 4) for v in hi]}


def overlaps(a, b):
    return all(a["min"][i] < b["max"][i] and b["min"][i] < a["max"][i] for i in range(3))


def footprint(conn, pins):
    """Display footprint, using the recorded pitch when one is available."""
    header = re.match(r"2\.54 mm pin header, (\d+) columns?", conn["type"])
    if header:
        columns = int(header[1])
        return "header", (columns - 1) * 2.54 + 2, 7.08, 2.54
    if "USB-C" in conn["type"] or "Micro USB" in conn["type"]:
        return "usb", 4, 9, None
    pitch = conn["pitch"]
    spacing = pitch if pitch is not None else 1
    return "signal", 3.6, max(4, (len(pins) - 1) * spacing + 2), spacing


def placed_socket(conn, pins, body_top, height):
    """Preserve every measured coordinate, including candidate pin order."""
    positions = [p["position"] for p in pins]
    ranges = [(min(values), max(values)) for values in zip(*positions) if None not in values]
    (x0, x1), (y0, y1) = ranges[:2]
    if conn["wireDirection"] == [1, 0, 0]:
        z0, z1 = ranges[2]
        return bounds([x0 - 3.6, y0 - 0.85, z0 - 1.65], [x1, y1 + 0.85, z1 + 1.65]), "signal"
    return bounds([x0 - 1.8, y0 - 0.85, body_top], [x1 + 1.8, y1 + 0.85, height]), "signal"


def schematic_socket(conn, pins, occupied, half_x, half_y, body_top, height):
    """Pack display-only sockets into free space on the top surface."""
    style, dx, dy, spacing = footprint(conn, pins)
    # Long flat-cable rows run along X to leave space for surrounding sockets.
    along_x = dy > 17 and style != "header"
    if along_x:
        dx, dy = dy, dx
    for row in range(int(2 * half_y - dy - 2) + 1):
        for column in range(int(2 * half_x - dx - 2) + 1):
            x = -half_x + 1 + column
            y = half_y - 1 - row
            box = bounds([x, y - dy, body_top], [x + dx, y, height])
            clearance = bounds([x - 0.8, y - dy - 0.8, body_top], [x + dx + 0.8, y + 0.8, height])
            if not any(overlaps(clearance, other) for other in occupied):
                if style == "header":
                    positions = [[x + 1 + (i // 3) * spacing, y - 1 - (i % 3) * spacing, height] for i in range(len(pins))]
                elif along_x:
                    positions = [[x + (dx - (len(pins) - 1) * spacing) / 2 + i * spacing, y - dy / 2, height] for i in range(len(pins))]
                else:
                    positions = [[x + dx / 2, y - (dy - (len(pins) - 1) * spacing) / 2 - i * spacing, height] for i in range(len(pins))]
                return box, style, positions
    raise ValueError(f"No drawing space for {conn['id']}")


def enclosure(plate, screws=None):
    x0, x1, y0, y1, z0, z1 = plate["plate"]
    split = z1 - min(1.5, (z1 - z0) / 3)
    holes = plate["holes"]
    recesses = [[x, y, 4.2 if screws == "top" else d + 1.2] for x, y, d in holes]
    bottom = {**plate, "plate": [x0, x1, y0, y1, z0, split]}
    seam = {**plate, "plate": [x0 + 0.25, x1 - 0.25, y0 + 0.25, y1 - 0.25, split, split + 0.22],
            "m": "dark", "chamfer": 0, "edgeBevel": 0}
    lid = {**plate, "plate": [x0, x1, y0, y1, split + 0.22, z1],
           "holes": [] if screws == "bottom" else holes}
    shapes = [bottom, seam, lid]
    if screws == "bottom":
        bottom["plate"][4] = z0 + 0.61
        shapes.append({**bottom, "plate": [x0, x1, y0, y1, z0, z0 + 0.61],
                       "holes": recesses, "chamfer": 0, "edgeBevel": 0})
    elif screws == "top":
        lid["plate"][5] = z1 - 0.61
        lid["chamfer"] = lid["edgeBevel"] = 0
        face_plate = {**plate, "plate": [x0, x1, y0, y1, z1 - 0.61, z1], "holes": recesses}
        shapes.append(face_plate)
        lid = face_plate
    for (x, y, diameter), (_, _, bore) in zip(recesses, holes) if screws else ():
        face, step = (z0, 1) if screws == "bottom" else (z1, -1)
        head = sorted([[diameter / 2 - 0.13, face + step * 0.14],
                       [bore / 2 + 0.2, face + step * 0.61],
                       [bore / 2 - 0.02, face + step * 0.66]], key=lambda ring: ring[1])
        slot = sorted((face + step * 0.125, face + step * 0.15))
        shapes.extend([
            {"lathe": head, "at": [x, y], "n": 20, "m": "grey", "node": "fasteners"},
            {"box": [x - diameter * 0.3, x + diameter * 0.3, y - 0.14, y + 0.14, *slot],
             "m": "dark", "node": "fasteners"},
        ])
    return shapes, lid


def module_outline(shapes, suffix, z):
    # Module centres from the documented mounting screw rows.
    centre = {"mini-baseboard": -1.3, "rpi-cm4-5-baseboard": -16.6}.get(suffix)
    if centre is None:
        return
    x0, x1, y0, y1 = centre - 19.4, centre + 19.4, -15.9, 15.9
    for box in ([x0, x1, y0, y0 + 0.25], [x0, x1, y1 - 0.25, y1],
                [x0, x0 + 0.25, y0 + 0.25, y1 - 0.25], [x1 - 0.25, x1, y0 + 0.25, y1 - 0.25]):
        shapes.append({"box": [*box, z - 0.015, z + 0.015], "m": "grey", "node": "moduleOutline"})


def socket_labels(plate, connectors, holes, edge=None):
    """Fit only labels that clear every housing and previously placed label."""
    x0, x1, y0, y1, _, top = plate["plate"]
    if edge is not None:
        x1 = min(x1, edge)
    taken = [c["bounds"] for c in connectors]
    taken.extend(bounds([x - d / 2, y - d / 2, top - 1], [x + d / 2, y + d / 2, top + 1])
                 for x, y, d in holes)
    labels = []
    for connector in connectors:
        if connector["wireDirection"] != [0, 0, 1]:
            continue
        label = connector["id"]
        a, b, _ = connector["bounds"]["min"]
        c, d, _ = connector["bounds"]["max"]
        half_length, half_height = len(label) * 0.47 + 0.35, 0.8
        for x, y, rotate in (((a + c) / 2, b - 1.25, False), ((a + c) / 2, d + 1.25, False),
                             (a - 1.25, (b + d) / 2, True), (c + 1.25, (b + d) / 2, True)):
            rx, ry = (half_height, half_length) if rotate else (half_length, half_height)
            if not (x0 + 1.3 < x - rx and x + rx < x1 - 1.3 and y0 + 1.3 < y - ry and y + ry < y1 - 1.3):
                continue
            area = bounds([x - rx, y - ry, top], [x + rx, y + ry, top + 0.04])
            if any(overlaps(area, box) for box in taken):
                continue
            labels.append([label, x, y, 1.05, 90 if rotate else 0,
                           "#ffd67a" if connector.get("colour") == "yellow" else "#eceeed"])
            taken.append(area)
            break
    if labels:
        plate["labels"] = labels


def prepare(doc, suffix):
    length, width, height = doc["size"]["mm"]
    hx, hy = length / 2, width / 2
    doc["modelBasis"] = {
        "catalogModel": None,
        "reason": "Simplified geometry from local research. Corner radii, bevels, lid seams, case recesses, screw heads, underside bus contact detail, outlines and labels are drawing aids, as are connector housing shapes and unverified positions."
    }
    if suffix in NO_MODEL:
        doc["modelBasis"]["reason"] = NO_MODEL[suffix]
        return

    module = bool(doc.get("carrierBoards"))
    front = suffix == "6c-mini"
    jetson = suffix == "jetson-baseboard"
    body_top = {"4": 10, "mini-baseboard": 11.5, "jetson-baseboard": 1.6}.get(suffix, height - 2.5)
    if module:
        body_top = height
    plate_bottom = 0.8 if module else 0
    ink = "#234338" if jetson else "#272d34"
    case = "pcbGreen" if jetson else "darkMetal"
    plate = {
        "plate": [-hx, hx, -hy, hy, plate_bottom, body_top],
        "m": case,
        "ink": ink,
        "holes": [[*h["position"][:2], h["diameter"]] for h in doc["mountingHoles"] if h["diameter"] is not None],
        "r": 1.5 if module else 1.2,
        "chamfer": 0.25,
        "edgeBevel": 0.25,
    }
    original_holes = plate["holes"]
    if front:
        plate["plate"][1] = hx - 3.6
    screws = "bottom" if module or suffix in ("mini-baseboard", "baseboard-v1") else "top" if suffix == "4" else None
    shapes, plate = ([plate], plate) if jetson else enclosure(plate, screws)
    if front:
        # The measured sockets sit on shelves inside a recessed face.
        for z0, z1 in ((0, 7.15), (10.45, 12.05)):
            shapes.append({"plate": [hx - 5, hx, -hy, hy, z0, z1], "r": 1.15, "chamfer": 0.2, "m": case})
        shapes.append({"plate": [hx - 8, hx, -hy, hy, 15.35, height], "r": 1.15, "chamfer": 0.25, "m": case})
    module_outline(shapes, suffix, body_top)

    by_connector = {c["id"]: [] for c in doc["connectors"]}
    for pin in doc["contacts"]:
        by_connector[pin["connector"]].append(pin)
    occupied = [
        bounds([x - d / 2, y - d / 2, 0], [x + d / 2, y + d / 2, height])
        for x, y, d in original_holes
    ]
    if module:
        label = {"5x-6x-rev3": "PIXHAWK 5X / 6X", "6x-rev8": "PIXHAWK 6X", "6x-pro": "PIXHAWK 6X PRO"}[suffix]
        plate["labels"] = [[label, 0, 0, 2.8]]
    # Reserve the measured positions before placing any schematic sockets.
    order = sorted(doc["connectors"], key=lambda c: not any(p["position"] is not None for p in by_connector[c["id"]]))
    for conn in order:
        pins = by_connector[conn["id"]]
        measured = bool(pins) and all(p["position"] is not None for p in pins)
        if module:
            # The research gives the bus centres in the connector notes. The housing
            # footprint is schematic and has no separately identified contacts.
            x, y = map(float, re.search(r"x = ([-\d.]+), y = ([-\d.]+)", conn["notes"]).groups())
            half_span = 10 if conn["contactCount"] == 100 else 5
            box = bounds([x - 1.4, y - half_span, 0], [x + 1.4, y + half_span, plate_bottom])
            style, positions, direction = "mezzanine", [], [0, 0, -1]
            flag(conn, "housing dimensions")
            conn["positionBasis"] = "Bus centre from research notes, housing footprint and depth are drawing aids."
        elif measured:
            box, style = placed_socket(conn, pins, body_top, height)
            direction = conn["wireDirection"] or [0, 0, 1]
            positions = [[z if z is not None else height for z in p["position"]] for p in pins]
            conn["positionBasis"] = "Based on the contact positions in the research. Housing geometry is schematic."
        else:
            # Where a side is known, keep the published side in the notes. The
            # display sockets use a separate, top-facing schematic layout.
            socket_base = body_top
            socket_top = height if conn["id"] == "RJ45" or not jetson else body_top + 2.5
            box, style, positions = schematic_socket(conn, pins, occupied, hx - (3.6 if front else 0), hy, socket_base, socket_top)
            direction = [0, 0, 1]
            flag(conn, "position", "wireDirection")
            conn["positionBasis"] = "Drawing aid only. Socket coordinates, facing and contact 1 side are unverified."
        if not module:
            occupied.append(box)
            if conn["wireDirection"] is None:
                flag(conn, "wireDirection")
            flag(conn, "bounds")
        conn.update(bounds=box, wireDirection=direction, style=style)
        uncertain = not measured
        for pin, position in zip(pins, positions):
            old = pin["position"]
            unknown_order = "contact order along the socket" in pin["notVerified"] or "contact 1 side" in pin["notVerified"]
            if old is None:
                pin["positionBasis"] = "Drawing aid only. The research has no complete socket position and contact 1 orientation from which to derive this point."
            elif unknown_order:
                pin["positionBasis"] = "Drawing aid only. Research coordinates use a candidate contact order. The contact 1 side is unverified."
                flag(conn, "contact 1 side")
            elif None in old:
                pin["positionBasis"] = "Research XY with a drawing-aid height. The contact height is unverified."
            else:
                pin["positionBasis"] = "Complete contact position from research."
            if old is None or unknown_order or None in old:
                uncertain = True
                pin["sources"]["position"] = None
                flag(pin, "position")
            pin["position"] = [round(v, 4) for v in position]
        if uncertain and not module:
            conn["colour"] = "yellow"
    if any("position" in p["notVerified"] for p in doc["contacts"]):
        flag(doc, WARNING)
        doc["wiringWarning"] = WARNING + " Yellow socket bodies indicate unverified contact placement. The JSON positionBasis field describes each marker."
    if jetson:
        jack = next(c for c in doc["connectors"] if c["id"] == "RJ45")
        jack.update(style="ethernet", drawingDirection=[0, -1, 0],
                    bounds=bounds([-8.2, 27.4, body_top], [2.5, 32.8, height]))
    if not module:
        socket_labels(plate, doc["connectors"], plate["holes"], edge=hx - 8 if front else None)
    doc["bounds"] = bounds([-hx, -hy, 0], [hx, hy, max(height, *(b["max"][2] for b in occupied), 0)])
    doc["drawing"] = {
        "shapes": shapes,
        "render": {"width": 1000, "samples": 8, "padding": 1.13},
        "views": {
            "top": [[0, 0, 1], True],
            "angle": [[0.85, -1, 0.95], False],
            **({"bottom": [[0.3, -0.4, -1], False]} if module else {}),
        }
    }


def update_entry(entry, doc, suffix):
    entry.pop("reason", None)
    entry.update(
        model=None if suffix in NO_MODEL else f"library/{doc['id']}",
        sizeMm=doc["size"]["mm"],
        sizeSource=doc["sources"][doc["size"]["source"]]["url"],
        pinoutSources=sorted({s["url"] for s in doc["sources"].values()}),
        connectors=len(doc["connectors"]),
        contacts=len(doc["contacts"]),
        unverifiedContactPositions=sum("position" in p["notVerified"] for p in doc["contacts"]),
    )
    if suffix in NO_MODEL:
        entry["reason"] = NO_MODEL[suffix]


def main():
    manifest = BOARDS / "library-parts.json"
    library = read(manifest)
    entries = {entry["id"]: entry for entry in library["parts"]}
    auxiliary = []
    built = []
    for suffix in PARTS:
        name = PREFIX + suffix
        doc = read(BOARDS / "research" / f"{name}.json")
        prepare(doc, suffix)
        for item in (*doc["contacts"], *doc["connectors"]):
            flag(item, *(key for key in ("position", "type", "number", "signal", "positionXY", "height") if key in item["sources"] and item["sources"][key] is None))
        for pin in doc["contacts"]:
            if pin["voltage"] is None and pin["direction"] != "none":
                flag(pin, "voltage")
        write(BOARDS / "library" / f"{name}.json", doc, 1)
        for component in doc["componentIds"]:
            update_entry(entries[component], doc, suffix)
        if suffix in CARRIERS and not doc["componentIds"]:
            carrier = {"id": name, "name": doc["name"], "category": doc["kind"]}
            update_entry(carrier, doc, suffix)
            auxiliary.append(carrier)
        if suffix not in NO_MODEL:
            built.append(name)
    refreshed = {item["id"] for item in auxiliary}
    library["carrierBoards"] = auxiliary + [item for item in library.get("carrierBoards", []) if item["id"] not in refreshed]
    library["partsWithModel"] = sum(bool(entry["model"]) for entry in library["parts"])
    library["models"] = len({entry["model"] for entry in library["parts"] + library["carrierBoards"] if entry["model"]})
    write(manifest, library, 2)
    print(" ".join(built))


if __name__ == "__main__":
    main()

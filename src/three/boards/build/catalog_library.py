"""Build catalog propellers, battery packs and cameras from dated exterior specifications.

Run with Blender: --background --python this_file -- propeller|battery|camera [model-id ...]
Each model is staged, checked, and published with its pictures and manifest entries.
"""
import json
import math
import re
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

BOARDS = Path(__file__).resolve().parents[1]
SEED = BOARDS.parents[2] / "database/seed/components.v1.json"
WEB_DATE = "2026-12-28"
TMOTOR = "https://store.tmotor.com/product/"
APC = "https://www.apcprop.com/"
APC_ROTATION = APC + "faq/"


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write(path, data, indent=1):
    pending = path.with_suffix(path.suffix + ".tmp")
    pending.write_text(json.dumps(data, indent=indent, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    pending.replace(path)


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def bounds(low, high):
    return {"min": low, "max": high}


def box(x, y, z, material, node, bevel=0):
    return {"box": [*x, *y, *z], "m": material, "node": node, "chamfer": bevel}


def cylinder(axis, u, v, start, end, radius, material, node, bevel=0):
    return {"cyl": [axis, u, v, start, end, radius], "m": material, "node": node, "chamfer": bevel}


class Model:
    def __init__(self, part, ident):
        self.part = part
        self.doc = {
            "schemaVersion": 1, "id": ident, "kind": part["category"],
            "generator": "catalog_library.py",
            "name": part["name"], "maker": part["manufacturer"], "revision": None,
            "coordinateSystem": {
                "units": "mm", "axes": "Right-handed, +Z up.",
                "origin": "Centre of the sourced envelope (propellers: centre of the hub).",
                "glb": "glTF 2.0: metres, +Y up. JSON (x, y, z) mm is GLB (x, z, -y) / 1000.",
            },
            "modelBasis": {"catalogModel": None},
            "bounds": bounds([0, 0, 0], [0, 0, 0]),
            "sources": {}, "facts": {}, "connectors": [], "contacts": [],
            "notVerified": [],
            "drawing": {"shapes": [], "views": {"angle": [[-0.65, -1, 0.76], False]},
                        "render": {"width": 720, "samples": 6}},
        }

    @property
    def shapes(self):
        return self.doc["drawing"]["shapes"]

    def source(self, url, date=WEB_DATE, title=None):
        sources = self.doc["sources"]
        for key, entry in sources.items():
            if entry["url"] == url and entry["read"] == date:
                return key
        key = f"source{len(sources) + 1}"
        sources[key] = {"url": url, "read": date, "title": title or self.part["name"],
                        "licence": "No licence stated. Facts only."}
        return key

    def fact(self, key, value, source, **extra):
        self.doc["facts"][key] = {"value": value, "source": source, **extra}
        return value

    def seed(self, field, *, key=None):
        spec = self.part["specs"].get(field)
        if spec is None:
            return None
        ref = spec["reference"]
        return self.fact(key or field, spec["value"], self.source(ref["url"], ref["retrieved"]),
                         **({"unit": spec["unit"]} if "unit" in spec else {}),
                         **({"locator": ref["locator"]} if ref.get("locator") else {}))

    def size(self, mm, source, notes, unverified=()):
        self.doc["size"] = {"mm": mm, "source": source, "notes": notes, "notVerified": list(unverified)}

    def basis(self, reason, *unverified):
        self.doc["modelBasis"]["reason"] = reason
        self.doc["notVerified"].extend(unverified)


def inch(value):
    return round(value * 25.4, 4)


def propeller(part, ident):
    model = Model(part, ident)
    name = part["name"]
    diameter = model.seed("diameter")
    pitch = model.seed("pitch")
    blades = model.seed("blades")
    hub_diameter = thickness = bore = None
    folding = name.startswith("MF")
    if name.startswith(("MS", "MF")):
        diameter_mm, pitch_mm, url = {
            "MS1503": (inch(15), 142.24, TMOTOR + "ms1503-polymer-straight.html"),
            "MS1704": (inch(17), 165.1, TMOTOR + "ms1704-polymer-straight.html"),
            "MF1302 folding": (339.8, 121.6, TMOTOR + "mf1302-polymer-folding-prop.html"),
            "MF1604 folding": (415.6, 148.8, TMOTOR + "mf1604-polymer-folding-prop.html"),
            "MF2211 folding": (568, 203.2, "https://uav-en.tmotor.com/2018/Polymer_Folding_0815/178.html"),
        }[name]
        source = model.source(url)
        if not folding:
            model.fact("blades", 2, source)
            blades = 2
        model.fact("construction", "Folding" if folding else "Integrated", source)
    elif name.startswith("HEP-L"):
        diameter_mm, bore, url = {
            21: (537.4, 6, TMOTOR + "hep-l-21-7-carbon-fiber-multirotor-propeller.html"),
            22: (562.2, 6, TMOTOR + "hep-l-22-7-2-carbon-fiber-multirotor-propeller.html"),
            32: (822.9, 10, TMOTOR + "hep-l-32-11-carbon-fiber-multirotor-propeller.html"),
            34: (868.1, 10, TMOTOR + "hep-l-34-11-5-carbon-fiber-multirotor-propeller.html"),
            36: (919.9, 12, "https://uav-en.tmotor.com/2026/hep-l-series-carbon-fiber-prop_0430/1404.html"),
        }[diameter]
        source = model.source(url)
        pitch_mm = inch(pitch)
        model.fact("hubBoreMm", bore, source)
    else:
        source = model.doc["facts"]["diameter"]["source"]
        diameter_mm, pitch_mm = inch(diameter), inch(pitch)
        if part["manufacturer"] == "APC Propellers":
            hub_source = model.source(APC + f"product/{diameter}x4-5mr/")
            hub_diameter = model.fact("hubDiameterMm", inch(0.65), hub_source)
            thickness = model.fact("hubThicknessMm", inch(0.36 if diameter == 12 else 0.35), hub_source)
            bore = model.fact("hubBoreMm", inch(model.seed("boreDiameter")), source)
            model.fact("rotation", "CCW when viewed from +Z", model.source(APC_ROTATION))
        else:
            model.seed("hand")
    model.fact("diameterMm", diameter_mm, source)
    model.fact("pitchMm", pitch_mm, source if pitch is None else model.doc["facts"]["pitch"]["source"])
    model.size([diameter_mm, None, None], source, "Swept diameter. Width and height in the static pose are drawing dimensions.",
               ["static width", "overall height"])
    opposite = ("The reverse MRP version is sold separately. A CW/CCW pair would include the opposite rotation."
                if part["manufacturer"] == "APC Propellers" else
                "The pair includes the opposite clockwise propeller.")
    model.doc["rotation"] = {"drawn": "CCW", "viewedFrom": "+Z looking toward the hub", "opposite": opposite}
    model.basis("Sourced diameter and pitch. Twist is derived from pitch. The airfoil, tip and sweep are drawing aids. "
                "The hub outline, any unsourced thickness and the folding hinge hardware are schematic. "
                "Only a sourced bore is cut. The propeller is shown extended.",
                "airfoil and sweep", *(["hub diameter"] if hub_diameter is None else []),
                *(["hub thickness"] if thickness is None else []), *(["hub bore"] if bore is None else []),
                *(["blade count"] if blades is None else []), *(["hinge dimensions"] if folding else []))
    radius = diameter_mm / 2
    hub = hub_diameter or diameter_mm * (0.13 if folding else 0.062)
    height = thickness or min(11, diameter_mm * 0.021)
    root = hub / (2 * radius) * (0.80 if folding else 0.94)
    if part["manufacturer"] == "APC Propellers":
        stations = model.seed("bladeStations")["rows"]
        chord = [[row["r"] / radius, row["chord"] / radius] for row in stations]
        material = "grey"
    else:
        chord = [[0.23, 0.166], [0.40, 0.203], [0.63, 0.155], [0.82, 0.104], [0.96, 0.054]]
        material = "carbon"
    model.shapes.append({"prop": {
        "diameter": diameter_mm, "pitch": pitch_mm, "blades": blades or 2, "spin": 1, "z": 0,
        "hub": {"diameter": hub, "height": height, "bore": bore},
        "chord": [[root, 0.053], *chord, [0.995, 0.020], [1, 0.002]],
    }, "m": material, "node": "propeller"})
    if folding:
        for x in (-hub * 0.40, hub * 0.40):
            model.shapes.extend([
                cylinder("z", x, 0, -height * 0.65, height * 0.65, hub * 0.13, "darkMetal", "hinges"),
                cylinder("z", x, 0, height * 0.65, height * 0.76, hub * 0.064, "steel", "hinges"),
            ])
    model.doc["drawing"]["views"] = {"angle": [[0.18, -0.7, 1.08], False], "top": [[0, 0, 1], True]}
    return model.doc


GENSTATTU = "https://genstattu.com/"
BATTERY_PAGES = {
    "Tattu R-Line 6.0 1600mAh 6S 160C": (
        "tattu-r-line-version-6-0-1600mah-160c-6s-22-2v-st-lipo-battery-pack-with-xt60-plug/",
        [77, 37.5, 40], "ST stick version. The same catalog name also covers the differently sized SQ pack."),
    "Tattu 25000mAh 12S 10C semi-solid": (
        "tattu-semi-solid-state-330wh-kg-25000mah-10c-44-4v-12s1p-lipo-battery-pack-with-as150u-f-plug/",
        [197, 76.5, 117.2], "Used the complete L × W × T line. The separate height field is truncated."),
    "Tattu Plus 22000mAh 12S 25C": (
        "tattu-plus-22000mah-44-4v-25c-12s1p-lipo-smart-battery-pack-with-as150-plug/",
        [235, 172, 116], "AS150-F version identified by the product title and seed. The page also mentions AS150U."),
    "Tattu Plus 1.0 Compact 10000mAh 12S 15C": (
        "tattu-plus-1-0-compact-version-10000mah-44-4v-15c-12s1p-lipo-smart-battery-pack-with-as150uplug/",
        [218.63, 149.32, 80.19], "AS150U version. The XT90-S version has different stated dimensions."),
    "Tattu 33000mAh 12S 10C semi-solid (330 Wh/kg)": (
        "tattu-semi-solid-state-330wh-kg-33000mah-10c-44-4v-12s1p-lipo-battery-pack-with-as150u-f-plug/",
        [212, 91.5, 117.2], "330 Wh/kg version. Used the current complete L × W × T line because the separate height field is truncated."),
    "Tattu Neo Compact 26000mAh 12S 10C": (
        "tattu-neo-compact-26000mah-12s-44-4v-10c-smart-lipo-battery-with-as150u-f-plug-neo-compact/",
        [117, 96, 244], "Used the current page's repeated dimensions and the connector in its title and seed."),
}
BATTERY_LEADS = {
    "Gens ace Adventure G-Tech 3600mAh 4S 60C": ("G-Tech-5P", 120, 60),
    "Tattu 10000mAh 4S 25C": ("JST-XHR", 120, 65),
    "Tattu 16000mAh 4S 30C": ("JST-XHR-5P", 150, 65),
    "Tattu 12000mAh 6S 30C": ("JST-XHR-7P", 150, 65),
    "Tattu 10000mAh 12S 30C": ("Molex (series unspecified)", 160, 100),
    "Tattu 41000mAh 12S 5C (UHV)": ("Molex 43025-1600", 250, 75),
    "Tattu R-Line 6.0 1600mAh 6S 160C": ("JST-XHR-7P", 45, 45),
    "Tattu 25000mAh 12S 10C semi-solid": ("Molex 43025-1600", 200, 150),
    "Tattu Plus 22000mAh 12S 25C": ("Molex (series unspecified)", 230, 0),
    "Tattu Plus 1.0 Compact 10000mAh 12S 15C": ("Molex 43045-1600", None, 0),
    "Tattu 33000mAh 12S 10C semi-solid (330 Wh/kg)": ("Molex 43025-1600", 200, 150),
    "Tattu Neo Compact 26000mAh 12S 10C": ("AS150", 230, 155),
}
YELLOW_WARNING = "Yellow indicates unverified contact positions. Check the real hardware and maker documentation before wiring."


def schematic_connector(model, ident, name, kind, style, low, high, direction, source, **extra):
    connector = {
        "id": ident, "name": name, "type": kind, "style": style, "pitch": None, "gender": None,
        "bounds": bounds(low, high), "wireDirection": direction,
        "positionBasis": "Drawing aid only. Housing dimensions and placement are schematic.",
        "sources": {"type": source, "position": None},
        "notVerified": ["position", "housing dimensions", *([] if source else ["type"])],
        **extra,
    }
    model.doc["connectors"].append(connector)
    return connector


def schematic_contact(model, connector, suffix, position, *, number=None, signal=None, source=None):
    item = {
        "id": f"{connector['id']}_{suffix}", "connector": connector["id"], "number": number,
        "signal": signal, "printedLabel": None, "position": position, "voltage": None, "direction": None,
        "positionBasis": "Drawing aid only. Placement on real hardware is unverified.",
        "sources": {"number": source if number is not None else None,
                    "signal": source if signal is not None else None, "position": None},
        "notVerified": ["position", "voltage", *([] if number is not None else ["number"]),
                        *([] if signal is not None else ["signal"])],
    }
    model.doc["contacts"].append(item)


def battery(part, ident):
    model = Model(part, ident)
    name = part["name"]
    cells = model.seed("series")
    main = model.seed("connector")
    mm = [model.seed(axis) for axis in ("length", "width", "height")]
    if name in BATTERY_PAGES:
        page, mm, notes = BATTERY_PAGES[name]
        source = model.source(GENSTATTU + page)
        model.fact("packEnvelopeMm", mm, source)
    else:
        source = model.doc["facts"]["length"]["source"]
        notes = "Seed pack dimensions."
    lead_source = source if name in BATTERY_PAGES else model.source(
        model.doc["sources"][source]["url"])
    balance, power_length, balance_length = BATTERY_LEADS[name]
    balance_source = lead_source
    if name == "Tattu Plus 22000mAh 12S 25C":
        balance_source = model.source("https://genstattu.com/content/instock/Tattu-Plus-1.0-Smart-Battery-Manual.pdf#page=1")
    model.fact("balanceConnector", balance, balance_source)
    if power_length is not None:
        model.fact("mainLeadLengthMm", power_length, lead_source)
    if balance_length:
        model.fact("balanceLeadLengthMm", balance_length, balance_source)
    if name in ("Tattu 16000mAh 4S 30C", "Tattu Plus 22000mAh 12S 25C"):
        main = model.fact("dischargeConnectorVariant", "XT90S-F" if cells == 4 else "AS150-F", lead_source)
    main_source = model.doc["facts"].get("dischargeConnectorVariant", model.doc["facts"]["connector"])["source"]
    model.size(mm, source, notes + " Pack only, excluding the leads.")
    model.doc["coordinateSystem"]["axes"] += " Leads exit toward -X."
    model.doc["drawing"]["views"]["leads"] = [[-1, 0, 0], True]
    model.basis("Pack envelope and connector identities come from the listed sources. Case finish, lead routing, "
                "plug shells and contact positions are schematic. Leads are drawn shortened where needed. "
                "Cell count describes the pack. Balance pin assignments are unverified.",
                "case details", "lead routing", "plug geometry and contact placement", "connector polarity and balance pinout")
    length, width, height = mm
    x, y, z = length / 2, width / 2, height / 2
    case = "Compact" in name or "Plus" in name
    bevel = min(2.5, height * 0.08)
    shell = "darkMetal" if case else "shrink"
    if case:
        cap = min(6, height * 0.055)
        lip = min(0.7, width * 0.015)
        model.shapes.extend([
            box((-x, x), (-y, y), (-z, z - cap), shell, "pack", bevel),
            box((-x + lip, x - lip), (-y + lip, y - lip), (z - cap - 1, z), "grey", "cap", bevel * 0.55),
        ])
    else:
        model.shapes.append(box((-x, x), (-y, y), (-z, z), shell, "pack", bevel))
    if height > length:
        model.doc["drawing"]["render"]["padding"] = 1.3
    wire = 3.1 if cells <= 4 else 4.8
    middle = -width * 0.23
    clip = min(40, power_length or 40)
    end = -x - clip
    bare = main is None or main.lower() == "no plug"
    plug_w, plug_h, depth = {
        "XT60": (16, 8, 13), "XT90S-F": (21, 10, 16), "EC5": (19, 11, 17),
        "QS8": (28, 15, 24), "AS150": (26, 13, 23), "AS150-F": (26, 13, 23),
        "AS150U": (26, 13, 23), "AS150U-F": (26, 13, 23),
    }.get(main, (wire * 2.8, wire * 0.84, 3))
    centres = [middle - plug_w * 0.245, middle + plug_w * 0.245]
    if bare:
        plug_w = centres[-1] - centres[0] + plug_h
        model.doc["modelBasis"]["reason"] += " The main lead is shown with bare ends."
    connector = schematic_connector(model, "MAIN", "Main discharge lead", "Bare leads" if bare else main,
                                    "leads" if bare else "batteryPlug",
                                    [end - depth, middle - plug_w / 2, -plug_h / 2],
                                    [end, middle + plug_w / 2, plug_h / 2], [-1, 0, 0], main_source,
                                    colour="yellow", wireDiameter=wire)
    for i, cy in enumerate(centres, 1):
        schematic_contact(model, connector, i, [end - depth, cy, 0])
        model.shapes.append({"wire": [[-x + 1, cy, 0], [-x - clip * 0.45, cy, -1.4], [end, cy, 0]],
                             "d": wire, "m": "wireBlack", "node": "mainLead"})
    balance_end = -x + 1 if balance_length == 0 else -x - min(26, balance_length or 26)
    balance_y = width * 0.25
    # A smart balance port or high-pin-count harness is drawn without a guessed pin assignment.
    individual = balance.startswith(("JST", "G-Tech"))
    wire_count = cells + 1
    bw, bh, bd = ((wire_count * 2.15 + 2, 5, 6) if individual else (16, 7, 8))
    balance_connector = schematic_connector(model, "BALANCE", f"{cells}S balance interface", balance, "signal",
                                            [balance_end - bd, balance_y - bw / 2, -bh / 2],
                                            [balance_end, balance_y + bw / 2, bh / 2], [-1, 0, 0],
                                            balance_source, colour="yellow",
                                            notes=f"{cells} series cells. Physical pinout and polarity are unverified.")
    if individual:
        for i in range(wire_count):
            cy = balance_y + (i - (wire_count - 1) / 2) * 2.15
            schematic_contact(model, balance_connector, i + 1, [balance_end - bd, cy, 0])
            model.shapes.append({"wire": [[-x + 1, balance_y + (cy - balance_y) * 0.55, 0],
                                          [(-x + balance_end) / 2, cy, 1.7], [balance_end, cy, 0]],
                                 "d": 1.25, "m": "wireBlack", "node": "balanceLead"})
    elif balance_length != 0:
        model.shapes.append({"wire": [[-x + 1, balance_y, 0], [(-x + balance_end) / 2, balance_y, 2],
                                      [balance_end, balance_y, 0]],
                             "d": 4.2, "m": "wireBlack", "node": "balanceLead"})
    else:
        model.doc["modelBasis"]["reason"] += " The smart balance connector is on the pack. This drawing omits the separate converter."
    model.doc["wiringWarning"] = YELLOW_WARNING
    return model.doc


def camera_body(model, spec, mm, baseline):
    x, y, z = (axis / 2 for axis in mm)
    style = spec.style
    nose = -y
    lens_z = 0
    if style == "gimbal":
        lens_z = -z * 0.38
        swivel = min(x * 0.58, z * 0.24)
        model.shapes.extend([
            box((-x * 0.81, x * 0.81), (-y * 0.56, y), (z * 0.53, z), "darkMetal", "base", swivel * 0.12),
            cylinder("z", 0, 0, z * 0.27, z * 0.56, swivel, "grey", "yawJoint", swivel * 0.10),
            box((-x, -x * 0.68), (-y * 0.47, y * 0.57), (lens_z - swivel * 0.72, z * 0.38), "darkMetal", "arm", swivel * 0.13),
            box((-x * 0.94, x * 0.22), (-y * 0.47, y * 0.57), (z * 0.21, z * 0.38), "darkMetal", "arm", swivel * 0.10),
            cylinder("x", 0, lens_z, -x, -x * 0.54, swivel * 0.72, "grey", "pitchJoint"),
            box((-x * 0.68, x), (nose + y * 0.18, y * 0.75), (-z, z * 0.12), "carbon", "camera", swivel * 0.17),
        ])
        face_y = nose + y * 0.18 + 0.3
    elif style == "pcb":
        model.shapes.extend([
            box((-x, x), (y - 2.5, y - 1.0), (-z, z), "pcbGreen", "board", 0.5),
            box((-5.5, 5.5), (nose + 2.0, y - 2.3), (-5.5, 5.5), "black", "sensor", 0.4),
        ])
        face_y = nose + 2.3
    else:
        thickness = min(4.2, y * (0.48 if style in ("fpv", "thumb") else 0.19))
        face_y = nose + thickness
        bevel = min(x, z, y) * (0.26 if style in ("zed", "fpv", "thumb") else 0.18)
        case_material = {
            "rs": "alu", "rs-active": "alu", "oak4": "grey", "oak4-active": "grey", "zed": "shrink",
        }.get(style, "darkMetal")
        model.shapes.append(box((-x, x), (face_y - thickness * 0.14, y), (-z, z), case_material, "enclosure", bevel))
        if style not in ("fpv", "thumb"):
            inset = bevel * 0.85
            model.shapes.append(box((-x + inset, x - inset), (face_y - thickness * 0.35, face_y + 0.10),
                                    (-z + inset, z - inset), "carbon", "face", bevel * 0.56))
        if style == "thumb":
            lens_z = z * 0.52
        if style.startswith("oak4"):
            # Low relief on the rear half keeps the enclosure width exact.
            for i in range(5):
                front = -y * 0.26 + i * y * 0.23
                model.shapes.append(box((-x * 0.90, x * 0.90), (front, front + y * 0.11),
                                        (z - 0.8, z + 0.08), "darkMetal", "heatSink", 0.12))

    if baseline:
        lens_x = [-baseline / 2, baseline / 2]
        if spec.lenses == 3:
            lens_x.append(-baseline * 0.24 if style == "rs-active" else 0)
        limit = min(x - baseline / 2, baseline / (7 if spec.lenses == 3 else 4))
        radius = min(z * 0.53, limit * 0.83)
    elif spec.lenses == 2:
        lens_x = [-x * 0.37, x * 0.49]
        radius = min(x * 0.28, z * 0.19)
    else:
        lens_x = [x * 0.13 if style == "gimbal" else 0]
        radius = min(x * 0.64, z * (0.33 if style in ("thumb", "gimbal") else 0.66), 25)
    if style == "pcb":
        radius = 4.1 if mm[1] < 12 else 4.7
    model.doc["optics"] = {
        "centresMm": [[round(cx, 4), nose, round(lens_z, 4)] for cx in lens_x],
        "stereoPair": [0, 1] if baseline else [],
        "notes": "The stereo baseline is sourced where available. Optical centre heights, additional offsets and barrel sizes are schematic.",
    }
    for i, cx in enumerate(lens_x):
        r = radius * (0.81 if i < 2 and len(lens_x) == 3 else 1)
        model.shapes.extend([
            {"tube": ["y", lens_z, cx, nose, face_y + 0.25, r, r * 0.72],
             "m": "darkMetal" if style != "zed" else "alu", "node": "optics", "n": 40},
            cylinder("y", lens_z, cx, nose + 0.20, face_y + 0.12, r * 0.71, "lensGlass", "optics", 0.13),
        ])
    if style.endswith("-active"):
        emitter_x = baseline * (0.23 if style == "rs-active" else 0.26)
        emitter_radius = min(radius * 0.47, 3.0)
        model.shapes.append(cylinder("y", -z * 0.13, emitter_x, nose + 0.47, face_y + 0.2,
                                     emitter_radius, "brown", "illuminator", 0.12))
    model.doc["drawing"]["views"]["rear"] = [[0.2, 1, 0.3], False]


def camera_ports(model, spec, mm, source):
    from camera_catalog import AUX_RVC2, AUX_RVC4, D457_PORTS, MICRO_B, SYNC, SYNC_D457

    sockets = {
        "USB-C": (9.0, 3.4, 4.4, "usb", ()),
        "USB 3 Micro-B": (13, 3.6, 4.0, "cameraSocket", MICRO_B),
        "Micro USB": (7.2, 3.1, 4.0, "usb", ()),
        "FAKRA Z": (11.5, 11.5, 6.0, "cameraSocket", ()),
        "FAKRA (GMSL)": (11.5, 11.5, 6.0, "cameraSocket", ()),
        "RJ45 Ethernet": (15.8, 13.8, 8, "cameraSocket", ()),
        "M12 X-coded Ethernet": (13.5, 13.5, 7, "cameraSocket", ()),
        "M8 A-coded AUX RVC2": (9.3, 9.3, 5, "cameraSocket", AUX_RVC2),
        "M8 A-coded AUX RVC4": (9.3, 9.3, 5, "cameraSocket", AUX_RVC4),
        "JST SH 9-pin": (11.2, 3.4, 3.5, "signal", SYNC_D457 if spec.connector_source == D457_PORTS else SYNC),
        "15-pin MIPI CSI": (17.4, 2.7, 4, "cameraSocket", ()),
        "Ethernet (shell unspecified)": (10, 4.8, 4, "cameraSocket", ()),
        "HDMI (size unspecified)": (8.8, 3.1, 4, "cameraSocket", ()),
        "RunCam A/V harness": (8.5, 3.0, 3, "signal", ("5–36 V input", "GND", "Video", "GND (menu)", "Menu")),
        "RunCam 6-pin A/V harness": (8.5, 3.0, 3, "signal", ()),
    }
    recesses = []
    position = -sum(sockets[type_][0] + 2 for type_ in spec.sockets) / 2 + 1
    for kind in spec.sockets:
        width, height, depth, style, signals = sockets[kind]
        x = position + width / 2
        z = mm[2] * 0.38 if spec.style == "gimbal" else 0
        if spec.style == "pcb":
            z = -mm[2] * 0.29
        if model.part["name"] == "Thumb Pro W":
            z = -mm[2] * 0.22
        position += width + 2
        rear = mm[1] / 2
        y = rear + 1.6
        if kind.startswith(("M8", "M12", "FAKRA")):
            y = rear + depth * 0.67
        if kind == "RJ45 Ethernet":
            y = rear + 2.8
        shell = {"FAKRA Z": "pcbBlue", "FAKRA (GMSL)": "darkMetal"}.get(kind, "steel")
        connector = schematic_connector(model, slug(kind).upper().replace("-", "_"), kind, kind, style,
                                        [x - width / 2, y - depth, z - height / 2],
                                        [x + width / 2, y, z + height / 2], [0, 1, 0], source,
                                        notes=("Electrical assignments are sourced. Placement is schematic." if signals else
                                               "Housing only. Individual contacts are omitted."),
                                        colour="yellow" if signals else shell)
        recesses.append([x - width / 2 + 0.08, x + width / 2 - 0.08, y - depth - 0.2, y + 0.05,
                         z - height / 2 + 0.08, z + height / 2 - 0.08])
        if kind == "JST SH 9-pin":
            connector["pitch"] = 1
        for i, signal in enumerate(signals):
            if kind.startswith("M8"):
                angle = i * math.tau / len(signals)
                point = [x + math.cos(angle) * width * 0.24, y, z + math.sin(angle) * height * 0.24]
            else:
                pitch = connector["pitch"] or width / (len(signals) + 1)
                point = [x + (i - (len(signals) - 1) / 2) * pitch, y, z]
            number = None if kind == "RunCam A/V harness" else i + 1
            schematic_contact(model, connector, i + 1, point, number=number, signal=signal, source=source)
    if model.doc["contacts"]:
        model.doc["wiringWarning"] = YELLOW_WARNING
    if spec.style not in ("gimbal", "pcb"):
        model.doc["drawing"]["recesses"] = recesses


def camera(part, ident, spec):
    model = Model(part, ident)
    source = model.source(spec.source)
    mm = spec.envelope
    if mm is None:
        mm = [model.seed(axis) for axis in ("length", "width", "height")]
        if spec.style == "zed":
            mm[1], mm[2] = mm[2], mm[1]
        size_source = model.doc["facts"]["length"]["source"]
    else:
        size_source = source
    model.fact("bodyEnvelopeMm", list(mm), size_source)
    baseline = model.seed("baseline")
    if baseline is None and spec.baseline is not None:
        baseline = model.fact("baseline", spec.baseline, source, unit="mm")
    model.seed("interface")
    model.fact("lensCount", spec.lenses, source)
    model.size(list(mm), size_source, ("Overall envelope in drawing axes: span × optical depth × height. " + spec.notes).strip())
    model.doc["coordinateSystem"]["axes"] += " Lens axes face -Y. Stereo baseline is along X."
    model.basis("Envelope, optical count, sourced stereo spacing and named connector types are recorded in facts "
                "and sources. Case seams, absolute optical centres, projector details, gimbal arms, lens barrel "
                "geometry and port placements are drawing aids. USB-C, Ethernet and CSI do not list contacts.",
                "case and optical details", "socket positions and dimensions")
    if spec.style == "gimbal":
        model.doc["notVerified"].append("arm geometry and pose")
    if not spec.sockets:
        model.doc["modelBasis"]["reason"] += " The physical connector or exposed wiring could not be verified."
        model.doc["notVerified"].append("connector type")
    if any("unspecified" in kind for kind in spec.sockets):
        model.doc["modelBasis"]["reason"] += " Unspecified shell details are depicted as generic recessed openings."
    model.doc["drawing"]["materials"] = {"lensGlass": ["#172437", 0.24, 0.14]}
    if mm[2] >= mm[0] * 0.82 or spec.style == "gimbal":
        model.doc["drawing"]["render"]["padding"] = 1.26
    camera_body(model, spec, mm, baseline)
    camera_ports(model, spec, mm, model.source(spec.connector_source) if spec.connector_source else source)
    return model.doc


def model_id(part):
    name = slug(part["name"])
    maker = slug(part["manufacturer"])
    return name if name.startswith(maker + "-") else f"{maker}-{name}"


def register(entry, doc, ident):
    entry.pop("reason", None)
    entry.pop("checkedSources", None)
    entry.pop("sharedBody", None)
    entry.update(model=ident, sizeMm=doc["size"]["mm"], sizeSource=doc["sources"][doc["size"]["source"]]["url"],
                 pinoutSources=sorted({source["url"] for source in doc["sources"].values()}),
                 connectors=len(doc["connectors"]), contacts=len(doc["contacts"]),
                 unverifiedContactPositions=sum("position" in pin["notVerified"] for pin in doc["contacts"]))


def save_manifest(path, manifest):
    manifest["partsWithModel"] = sum(bool(entry["model"]) for entry in manifest["parts"])
    manifest["models"] = len({entry["model"] for entry in manifest["parts"] + manifest["carrierBoards"] if entry["model"]})
    write(path, manifest, 2)


def publish(library, doc):
    ident = doc["id"]
    with TemporaryDirectory(prefix="board-build-", dir=BOARDS) as folder:
        stage = Path(folder)
        (stage / "pictures/library").mkdir(parents=True)
        (stage / "library").mkdir()
        library.common.BOARDS = str(stage)
        write(stage / f"library/{ident}.json", doc)
        drawing = library.build("library", ident, fit_bounds=True)
        glb = stage / f"library/{ident}.glb"
        with glb.open("rb") as stream:
            header = stream.read(20)
            gltf = json.loads(stream.read(int.from_bytes(header[12:16], "little")))
        triangles = sum(gltf["accessors"][p["indices"]]["count"] // 3
                        for mesh in gltf["meshes"] for p in mesh["primitives"])
        if glb.stat().st_size >= 2_000_000 or triangles >= 50_000:
            raise ValueError(f"{ident} exceeds the GLB budget")
        pictures = [stage / f"pictures/library/{ident}-{view}.jpg" for view in doc["drawing"]["views"]]
        for picture in pictures:
            with picture.open("rb") as stream:
                if stream.read(3) != b"\xff\xd8\xff":
                    raise ValueError(f"Invalid render: {picture}")
        write(stage / f"library/{ident}.json", drawing)
        for file in [glb, *pictures, stage / f"library/{ident}.json"]:
            file.replace(BOARDS / file.relative_to(stage))
    return drawing


def main():
    args = sys.argv[sys.argv.index("--") + 1:]
    kind, *ids = args
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    sys.dont_write_bytecode = True
    import library
    from camera_catalog import CAMERAS, OMITTED, SHARED

    sys.argv = ["blender", "--"]
    manifest_path = BOARDS / "library-parts.json"
    manifest = read(manifest_path)
    entries = {entry["id"]: entry for entry in manifest["parts"]}
    seed = read(SEED)["components"]
    parts = {part["name"]: part for part in seed if part["category"] == kind}
    completed = set()
    for name in parts:
        representative = SHARED[name][0] if kind == "camera" and name in SHARED else name
        if representative in completed:
            continue
        part = parts[representative]
        ident = model_id(part)
        if ids and ident not in ids:
            continue
        entry = entries[part["id"]]
        if entry["model"] == "tattu-5200-4s-35c":
            continue
        if kind == "camera" and name in OMITTED:
            url, reason = OMITTED[name]
            entry.update(model=None, reason=reason, checkedSources=[{"url": url, "read": WEB_DATE}])
        else:
            doc = (camera(part, ident, CAMERAS[representative]) if kind == "camera" else
                   {"propeller": propeller, "battery": battery}[kind](part, ident))
            backing = publish(library, doc)
            register(entry, backing, f"library/{ident}")
            if kind == "camera":
                for variant, (base, url, note) in SHARED.items():
                    if base != representative:
                        continue
                    alias = entries[parts[variant]["id"]]
                    register(alias, backing, f"library/{ident}")
                    alias["sharedBody"] = {"representative": part["id"], "notes": note, "url": url, "read": WEB_DATE}
        completed.add(representative)
        save_manifest(manifest_path, manifest)


if __name__ == "__main__":
    main()

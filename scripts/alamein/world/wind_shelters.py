"""Derive the alamein-v2 wind shelters from the registered V8 colliders.

Rule: every box collider of a registered building zone, or of an unconfirmed
structure, whose shorter plan side is >= 5 m, height >= 4 m and base <= 5 m.
B1 (Engineering) keeps its single v1 entry in wind-field.yaml. Netting and the
construction frames are too thin to pass. Flow coefficients are copied from the
Engineering entry and are synthetic, not measured.
"""

import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "documentation/alamein/wind-field-campus.yaml"
SKIP = {"B1"}


def derive():
    load = lambda p: json.loads((ROOT / p).read_text(encoding="utf8"))
    register = load("scripts/alamein/world/register.json")
    colliders = load("src/domain/alamein-colliders.json")
    base = load("documentation/alamein/wind-field.yaml")["shelters"][0]
    flow = {k: base[k] for k in ("blendM", "insideFraction", "leeFraction", "leeLengthM")}
    groups = [(b["id"], b["zones"]) for b in register["buildings"] if b["id"] not in SKIP]
    groups += [(a["zone"], [a["zone"]]) for a in register["areas"] if a["kind"] == "unconfirmed-structure"]
    buildings = []
    for name, zones in groups:
        parts = []
        for c in colliders:
            if c["zone"] not in zones or c["type"] != "box":
                continue
            w, d, h = c["size"]
            if min(w, d) < 5 or h < 4 or c["center"][2] - h / 2 > 5:
                continue
            parts.append(dict(floor=c["id"], centerM=c["center"][:2], halfExtentsM=[w / 2, d / 2],
                              yawRad=c["yaw"], roofM=round(c["center"][2] + h / 2, 6), **flow))
        if parts:
            buildings.append(dict(id=name, parts=parts))
    return dict(profile="alamein-v2", buildings=buildings)


def render(data):
    rows = []
    for b in data["buildings"]:
        parts = ",\n".join("      " + json.dumps(p) for p in b["parts"])
        rows.append(f'    {{"id": {json.dumps(b["id"])}, "parts": [\n{parts}\n    ]}}')
    return '{\n  "profile": "alamein-v2",\n  "buildings": [\n' + ",\n".join(rows) + "\n  ]\n}\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    text = render(derive())
    if parser.parse_args().check:
        sys.exit(0 if OUT.read_text(encoding="utf8") == text else "wind-field-campus.yaml is stale")
    OUT.write_text(text, encoding="utf8", newline="\n")
    print(f"{len(derive()['buildings'])} buildings, {sum(len(b['parts']) for b in derive()['buildings'])} parts")

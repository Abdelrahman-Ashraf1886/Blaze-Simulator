"""Drag of every single part, for the workshop's drag notes.

The analyser adds drag up part by part (physics.labelled_drag) and then corrects the total with the
trained model. This runs the same formula on one part at a time, gives the plates' shared flat-top
term to the body parts by plan area, and scales everything by the trained correction, so the parts
add up to the report's drag area.
"""
import numpy as np


def part_drag(clean, m, r0, pitch, physics):
    """[{id, name, kind, group, drag_area_m2, pct, frontal_area_m2, sheltered_pct}] in design order."""
    a = np.radians(pitch); s2 = np.sin(a)**2
    per = []
    for q in m["parts"]:
        d = physics.labelled_drag({"parts": [q], "body_plan": 0.}, pitch).get(q["group"], 0.)
        per.append(d)
    body = [i for i, q in enumerate(m["parts"]) if q["group"] == "body"]
    if body and m.get("body_plan"):
        extra = physics.PLATE*m["body_plan"]*s2*physics.OPEN
        plans = np.array([m["parts"][i]["plan"] for i in body]); share = plans/plans.sum() if plans.sum() > 0 else np.full(len(body), 1/len(body))
        for i, f in zip(body, share): per[i] += extra*f
    formula = sum(per); total = float(r0["drag_area"])
    k = total/formula if formula > 0 else 1.
    out = []
    for q, src, d in zip(m["parts"], clean["parts"], per):
        v = float(d*k)
        out.append(dict(id=src["id"], name=src["name"], kind=src["kind"], group=q["group"], drag_area_m2=round(v, 6),
                        pct=round(100*v/total, 1) if total > 0 else 0., frontal_area_m2=round(float(q["area"]), 6),
                        sheltered_pct=round(100*float(q["hidden"]), 0)))
    return out

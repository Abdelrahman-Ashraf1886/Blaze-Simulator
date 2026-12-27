"""Pick the designs the drag model should learn from next, and write them as a queue for OpenFOAM in Colab.

    .venv/bin/python -B active-learning/make_queue.py DESIGNS_DIR [--count 26] [--out active-learning/queue] [--start 1]

DESIGNS_DIR holds design files (format drone-aero-design, as "Export for ML model" writes them). Each one is
analysed with the trained model and with the hand formulas, then scored by:
  - how unfamiliar it is to the model (distance to the nearest training drone, against the model's limit),
  - how wide its drag range is,
  - how far the trained model and the formulas disagree,
  - how thin its kind is in the training data (hexes and octos have far fewer training drones than quads).
The queue is spread over design space: a design too close to one already picked (in the model's own shape
numbers) is passed over. Designs the simulation would reject are left out (drag outside 0.001 to 0.1 m², more
than 1.5 m across, or a tilt above 25 degrees).

Each queue file is the design file plus "pitch_deg", the attitude to simulate at in the notebook's convention
(negative = nose down, minus report.conditions.nose_down_deg), and "queue", what the model predicted when it was
queued. speed_ms is set to 12.19 m/s, the speed of every training simulation; the design's own speed is kept in
queue.design_speed_ms. queue.csv lists why each design was picked.
"""
import argparse, csv, glob, importlib, json, os, re, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
core = importlib.import_module("drone_aero.analyse")
from drone_aero import trained, design as DS  # noqa: E402

SIM_SPEED = 12.19
# Drones per rotor count among the training drones with design files (trained_model.json: 48 drones). MODEL-RESULTS.md
# lists the 60 new Blaze-style drones as 35 quads, 13 hexes and 12 octos.
TRAINED_ON = {4: 35, 6: 13, 8: 12}


def predict(d, models, pitch=None):
    """Report, the exact pitch used, and the model's familiarity numbers for one design."""
    core.MODELS = models
    report, (clean, m, r0) = core.analyse_design(d, pitch)
    pitch = -report["conditions"]["nose_down_deg"] if pitch is None else pitch
    fam = None
    g = models.drag.get("labelled")
    if g is not None:
        _, _, x = trained.describe(m, pitch); k, f, dist = g(x)
        fam = dict(distance=float(dist[0]), limit=float(g.far), range_factor=float(f[0]), x=(np.atleast_2d(x) - g.centre)[0].tolist())
    return report, pitch, fam


def main():
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("designs"); a.add_argument("--count", type=int, default=26); a.add_argument("--out", default=os.path.join(HERE, "queue"))
    a.add_argument("--start", type=int, default=1, help="first queue number, so a new queue does not reuse the names of simulations already saved")
    a.add_argument("--min-gap", type=float, default=.6, help="smallest distance between two picked designs, in the model's shape numbers")
    a.add_argument("--most", default="4:10,6:9,8:8", help="most designs per rotor count, so quads (the simulator's commonest kind) are not crowded out")
    args = a.parse_args()
    model = trained.load(); formulas = trained.Models(dict(drag={}, propeller=dict(use=False)))
    rows = []
    for f in sorted(glob.glob(os.path.join(args.designs, "*.json"))):
        try: d = json.load(open(f, encoding="utf-8"))
        except (OSError, json.JSONDecodeError): continue
        if not isinstance(d, dict) or d.get("format") != "drone-aero-design": continue
        try:
            rep, pitch, fam = predict(d, model); frep, _, _ = predict(d, formulas, pitch)
        except Exception as e:                                       # noqa: BLE001 - a design the analyser cannot read is skipped, and said
            print(f"skipped {os.path.basename(f)}: {type(e).__name__}: {e}"); continue
        dr = rep["measures"]["drag_area_m2"]; n = len(d["rotors"])
        rows.append(dict(file=f, d=d, name=d.get("name") or os.path.basename(f)[:-5], rotors=n, pitch=pitch, drag=dr["value"], lo=dr["range"][0], hi=dr["range"][1],
                         formula=frep["measures"]["drag_area_m2"]["value"], size=max(rep["size_m"]), tilt=rep["conditions"]["nose_down_deg"], **fam,
                         kinds=sorted({p["kind"] for p in d["parts"]})))
    if not rows: sys.exit("No design files to choose from.")
    gmax = np.exp(model.drag["labelled"].spread*np.sqrt(model.drag["labelled"].size**2 + model.drag["labelled"].average**2 + model.drag["labelled"].noise**2))
    for r in rows:
        r["gap"] = abs(np.log(r["drag"]/r["formula"]))
        r["sim_ok"] = .001 < r["drag"] < .1 and .001 < r["formula"] < .1 and r["size"] <= 1.5 and r["tilt"] <= 25
        thin = TRAINED_ON[4]/TRAINED_ON.get(r["rotors"], 12)
        r["score"] = (1.0*r["distance"]/r["limit"] + 1.0*np.log(r["range_factor"])/np.log(gmax) + 3.0*r["gap"] + .25*np.log(thin))
    pool = sorted([r for r in rows if r["sim_ok"]], key=lambda r: -r["score"]); picked = []
    most = {int(k): int(v) for k, v in (x.split(":") for x in args.most.split(","))}
    for r in pool:
        if len(picked) >= args.count: break
        if sum(q["rotors"] == r["rotors"] for q in picked) >= most.get(r["rotors"], args.count): continue
        if any(np.linalg.norm(np.subtract(r["x"], q["x"])) < args.min_gap for q in picked): continue
        picked.append(r)
    os.makedirs(args.out, exist_ok=True)
    for old in glob.glob(os.path.join(args.out, "[0-9][0-9][0-9][0-9]-*.json")): os.remove(old)
    out_rows = []
    for i, r in enumerate(picked):
        num = args.start + i; short = re.sub(r"[^a-z0-9]+", "-", r["name"].lower()).strip("-")[:40]
        why = []
        if r["distance"] > r["limit"]: why.append(f"unfamiliar (distance {r['distance']:.2f} > limit {r['limit']:.2f})")
        if r["range_factor"] > 1.2: why.append(f"wide drag range (x{r['range_factor']:.2f})")
        if r["gap"] > np.log(1.12): why.append(f"trained and formulas disagree (x{r['drag']/r['formula']:.2f})")
        if r["rotors"] > 4: why.append(f"{r['rotors']} rotors, thin in training")
        if not why: why.append("spreads the queue over design space")
        q = {**r["d"], "speed_ms": SIM_SPEED, "pitch_deg": round(float(r["pitch"]), 2),
             "queue": dict(number=num, reason="; ".join(why), design_speed_ms=r["d"].get("speed_ms"), source=os.path.basename(r["file"]),
                           predicted_drag_m2=r["drag"], predicted_range_m2=[r["lo"], r["hi"]], formula_drag_m2=r["formula"],
                           distance=round(r["distance"], 3), limit=round(r["limit"], 3), range_factor=round(r["range_factor"], 3), rotors=r["rotors"])}
        path = os.path.join(args.out, f"{num:04d}-{short}.json"); json.dump(q, open(path, "w", encoding="utf-8"), indent=1)
        out_rows.append(dict(file=os.path.basename(path), name=r["name"], rotors=r["rotors"], pitch_deg=q["pitch_deg"], reason=q["queue"]["reason"],
                             predicted_drag_m2=r["drag"], range_lo_m2=r["lo"], range_hi_m2=r["hi"], formula_drag_m2=r["formula"], trained_over_formula=round(r["drag"]/r["formula"], 3),
                             distance=round(r["distance"], 3), limit=round(r["limit"], 3), range_factor=round(r["range_factor"], 3), size_m=round(r["size"], 3), score=round(r["score"], 3)))
    with open(os.path.join(args.out, "queue.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, list(out_rows[0])); w.writeheader(); w.writerows(out_rows)
    n = {k: sum(r["rotors"] == k for r in picked) for k in (4, 6, 8)}
    print(f"{len(rows)} designs scored, {len(pool)} simulable; queued {len(picked)} ({n[4]} quads, {n[6]} hexes, {n[8]} octos) in {args.out}")


if __name__ == "__main__":
    main()

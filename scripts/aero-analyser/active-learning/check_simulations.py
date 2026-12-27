"""Compare the model's drag with OpenFOAM for the queued Blaze designs that came back from Colab.

    .venv/bin/python -B active-learning/check_simulations.py SIMULATIONS_DIR [--queue active-learning/queue] [--model drone_aero/data/trained_model.json]

SIMULATIONS_DIR holds the open-blaze-NNNN.json files the "Simulate the Blaze queue" cell saved (in Drive:
drone_training/simulations). Each is matched to its queue file by NNNN. For every design this prints the drag
OpenFOAM gave, then:
  - "queued": what the model predicted when the design was queued (from the queue file), and its error;
  - "trained": what the model in --model predicts now, its error, and whether OpenFOAM fell inside its range;
  - "formulas": the hand formulas alone, and their error.
All three are at the attitude that was simulated (pitch_deg). Run it before retraining to see the mistakes the
model made, and again with the retrained trained_model.json to see whether they are fixed. After retraining, these
drones are among the training drones, so "trained" is no longer a test: judge the model by the notebook's
cross-validated scores, and by "queued" here.
"""
import argparse, glob, importlib, json, os, re, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
core = importlib.import_module("drone_aero.analyse")
from drone_aero import trained  # noqa: E402


def drag(d, models, pitch):
    core.MODELS = models
    m = core.analyse_design(d, pitch)[0]["measures"]["drag_area_m2"]
    return m["value"], m["range"]


def pct(p, y): return 100*(p/y - 1)


def main():
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("simulations"); a.add_argument("--queue", default=os.path.join(HERE, "queue")); a.add_argument("--model", default=None)
    args = a.parse_args()
    model = trained.load(args.model); formulas = trained.Models(dict(drag={}, propeller=dict(use=False)))
    if not model.drag: sys.exit(f"{args.model or 'The default trained_model.json'} has no trained drag model.")
    queue = {int(m[1]): f for f in glob.glob(os.path.join(args.queue, "[0-9][0-9][0-9][0-9]-*.json")) if (m := re.match(r"(\d{4})-", os.path.basename(f)))}
    sims = sorted(glob.glob(os.path.join(args.simulations, "open-blaze-[0-9][0-9][0-9][0-9].json")))
    if not sims: sys.exit(f"No open-blaze-NNNN.json files in {args.simulations}.")
    rows = []
    for s in sims:
        num = int(re.search(r"(\d{4})\.json$", s)[1]); sim = json.load(open(s, encoding="utf-8"))
        if num not in queue: print(f"open-blaze-{num:04d}: no queue file {num:04d}-*.json in {args.queue}, skipped."); continue
        q = json.load(open(queue[num], encoding="utf-8")); y = float(sim["cfd"]); pitch = float(sim.get("pitch", q["pitch_deg"]))
        if abs(pitch - q["pitch_deg"]) > .01: print(f"open-blaze-{num:04d}: simulated at {pitch} deg, queued at {q['pitch_deg']} deg.")
        t, rng = drag(q, model, pitch); f, _ = drag(q, formulas, pitch); old = (q.get("queue") or {}).get("predicted_drag_m2")
        rows.append(dict(num=num, name=q.get("name", ""), cfd=y, old=old, t=t, lo=rng[0], hi=rng[1], f=f, fake=bool(sim.get("FAKE"))))
    if not rows: sys.exit("No simulation matched a queue file.")
    print(f"{'':4s} {'design':34s} {'OpenFOAM':>9s} {'queued':>8s} {'err':>6s} {'trained':>8s} {'err':>6s} {'in range':>9s} {'formulas':>9s} {'err':>6s}")
    for r in rows:
        oe = f"{pct(r['old'], r['cfd']):+5.0f}%" if r["old"] else "     -"
        inside = "yes" if r["lo"] <= r["cfd"] <= r["hi"] else "no"
        print(f"{r['num']:04d} {r['name'][:34]:34s} {r['cfd']:9.4f} {r['old'] or 0:8.4f} {oe} {r['t']:8.4f} {pct(r['t'], r['cfd']):+5.0f}% {inside:>9s} {r['f']:9.4f} {pct(r['f'], r['cfd']):+5.0f}%"
              + ("   FAKE" if r["fake"] else ""))
    e = lambda k: np.array([abs(pct(r[k], r["cfd"])) for r in rows if r[k]])
    held = np.mean([r["lo"] <= r["cfd"] <= r["hi"] for r in rows])
    print(f"\n{len(rows)} designs. Average error: trained {e('t').mean():.1f}% (worst {e('t').max():.0f}%), formulas {e('f').mean():.1f}% (worst {e('f').max():.0f}%)"
          + (f", when queued {e('old').mean():.1f}%" if len(e("old")) else "") + f". OpenFOAM inside the trained range: {100*held:.0f}%.")
    better = sum(abs(pct(r["t"], r["cfd"])) < abs(pct(r["f"], r["cfd"])) for r in rows)
    print(f"The trained model was closer than the formulas on {better} of {len(rows)}.")
    if any(r["fake"] for r in rows): print("Some results are marked FAKE: they are test data, not simulations.")


if __name__ == "__main__":
    main()

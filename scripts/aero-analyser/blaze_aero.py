"""Run the drone aerodynamics analyser (drone_aero 1.0) on a Blaze UAV design file.

    python -B blaze_aero.py DESIGN.json [--speed M/S] [--rho KG/M3] [--formulas] [--export-dir DIR]

DESIGN.json is the file "Export for ML model" writes on the Engineering Analysis page (format
`drone-aero-design`, version 1, see drone_aero/design.py). Every part is labelled with its kind, so
the analyser never has to guess which shape is an arm or a battery.

Prints one JSON object on stdout:
    {"ok": true, "report": ..., "markdown": ..., "model": ..., "accuracy": ..., "spec": ...}
or  {"ok": false, "error": "..."}.

`accuracy` is what the report shows at its top: the trained model's scores on drones it never saw
(from drone_aero/data/trained_model.json), how close this design is to the drones it was trained on,
and the known gap to real drones. `--formulas` uses the hand formulas without the trained model.
`--export-dir` also writes design.json, airframe.stl and spec.json for the analyser's own command line.
"""
import argparse, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


class InputError(ValueError):
    """The design cannot be analysed; the message says why."""


# Known gap to real drones: NASA wind tunnel tests of four quadcopters (see MODEL-RESULTS.md).
REAL_WORLD = {"drones": 4, "under_predicted_pct": [7, 49], "source": "NASA multicopter wind tunnel tests (NTRS 20160007399)"}
TIE_PCT = 10


def pct(v):
    return None if v is None else round(100*float(v), 1)


def accuracy(about, trained_used, familiarity):
    """The accuracy block: scores on unseen drones for the model that produced the numbers."""
    which = "trained" if trained_used else "formula"
    lab = about.get("drag", {}).get("labelled", {})
    sc = lab.get("scores", {})
    test = sc.get("test", {}); blaze = sc.get("blaze", {})
    t, b, cv = test.get(which, {}), blaze.get(which, {}), sc.get(which, {})
    prop = about.get("propeller", {})
    out = {
        "model": "trained" if trained_used else "formulas",
        "learning": about.get("learning", "supervised"),
        "reference": "OpenFOAM airflow simulations of the airframe without turning propellers",
        "drag": {
            "test_drones": test.get("drones"),
            "test_error_pct": pct(t.get("error")),
            "test_worst_pct": pct(t.get("worst")),
            "test_range_held_pct": pct(t.get("range_held")) if trained_used else None,
            "cross_validated_drones": lab.get("hidden"),
            "cross_validated_error_pct": pct(cv.get("error")),
            "blaze_quads": blaze.get("drones"),
            "blaze_error_pct": pct(b.get("error")),
            "blaze_formula_error_pct": pct(blaze.get("formula", {}).get("error")),
            "ranking_agreement_pct": pct(t.get("order")),
            "training_drones": lab.get("drones") if trained_used else 0,
        },
        "propeller": {
            "hover_efficiency_error_pct": pct(prop.get("error")) if trained_used and prop.get("use") else None,
            "propellers_trained_on": prop.get("propellers") if trained_used else 0,
            "source": "UIUC Propeller Database (wind tunnel)",
        },
        "real_world": REAL_WORLD,
        "tie_pct": TIE_PCT,
        "unchecked": ["downwash loss", "rotor interference"],
        "this_design": familiarity,
    }
    return out


def familiarity_of(analyse_mod, trained_mod, m, pitch):
    """Distance from this design to the nearest training drone, against the model's own familiar limit."""
    g = analyse_mod.MODELS.drag.get("labelled")
    if g is None:
        return {"familiar": None, "distance": None, "limit": None, "range_factor": None}
    _, _, x = trained_mod.describe(m, pitch)
    k, f, dist = g(x)
    d, limit = float(dist[0]), float(g.far)
    return {"familiar": bool(d <= limit), "distance": round(d, 3), "limit": round(limit, 3), "range_factor": round(float(f[0]), 3),
            "correction_pct": round(100*(float(k[0]) - 1), 1)}


def run(args):
    import importlib
    import numpy as np
    from drone_aero import physics, trained
    from drone_aero import design as DS
    core = importlib.import_module("drone_aero.analyse")
    from drone_aero.geometry import ModelError

    if args.rho is not None:                                # the flight conditions' air density, when entered
        # the app sends 0.5 to 1.6 inclusive (electron/main/analysis.ts); say so rather than use sea-level air
        if not .5 <= args.rho <= 1.6: raise InputError(f"The air density must be from 0.5 to 1.6 kg/m³, not {args.rho:g}.")
        physics.RHO = args.rho
    about = core.MODELS.about
    use_trained = not args.formulas and bool(core.MODELS.drag)
    if not use_trained:
        core.MODELS = trained.Models(dict(drag={}, propeller=dict(use=False)))
    try:
        with open(args.design, encoding="utf-8") as f:
            d = json.load(f)
    except json.JSONDecodeError as e:
        raise InputError(f"The design file is not valid JSON: {e}")
    if args.speed:
        d["speed_ms"] = float(args.speed)
    try:
        report, (clean, m, r0) = core.analyse_design(d)
    except ModelError as e:
        raise InputError(str(e))
    if not use_trained:                                     # the formulas have no training drones to be "unlike"
        report["warnings"] = [w for w in report["warnings"] if "unlike the ones the model was trained on" not in w]
    pitch = -report["conditions"]["nose_down_deg"]
    fam = familiarity_of(core, trained, m, pitch) if use_trained else {"familiar": None, "distance": None, "limit": None, "range_factor": None}
    acc = accuracy(about, use_trained, fam)
    from part_drag import part_drag                         # per-part drag for the workshop's drag notes
    parts = part_drag(clean, m, r0, pitch, physics)
    if args.export_dir:
        os.makedirs(args.export_dir, exist_ok=True)
        json.dump(clean, open(os.path.join(args.export_dir, "design.json"), "w", encoding="utf-8"), indent=2)
        DS.to_mesh(DS.solid(clean)).export(os.path.join(args.export_dir, "airframe.stl"))
        # design.solid turns the drone half a turn about z (nose at -x), so the spec says so.
        spec = {"name": clean["name"], "units": "m", "forward": "-x", "up": "+z", "mass_kg": clean["mass_kg"], "speed_ms": clean["speed_ms"],
                "prop_diameter_in": clean["propeller"]["diameter_in"], "prop_pitch_in": clean["propeller"]["pitch_in"],
                "rotors": (np.array(clean["rotors"])*[-1, -1, 1]).tolist()}
        json.dump(spec, open(os.path.join(args.export_dir, "spec.json"), "w", encoding="utf-8"), indent=2)
    model = {"trained": use_trained, "file": "drone_aero/data/trained_model.json" if use_trained else None, "analyser_version": core.VERSION}
    spec = {"name": clean["name"], "mass_kg": clean["mass_kg"], "speed_ms": clean["speed_ms"], "propeller": clean["propeller"], "rotors": len(clean["rotors"]),
            "parts": len(clean["parts"]), "air_density": physics.RHO}
    return {"ok": True, "report": report, "markdown": core.to_markdown(report), "model": model, "accuracy": acc, "parts": parts, "spec": spec}


def main():
    a = argparse.ArgumentParser(prog="blaze_aero", description="Aerodynamics report for a Blaze UAV design file.")
    a.add_argument("design"); a.add_argument("--speed", type=float, default=None); a.add_argument("--rho", type=float, default=None)
    a.add_argument("--formulas", action="store_true", help="use the hand formulas, not the trained model")
    a.add_argument("--export-dir", default=None)
    args = a.parse_args()
    try:
        out = run(args)
    except (InputError, OSError) as e:
        out = {"ok": False, "error": str(e)}
    except Exception as e:                                  # report, never crash the app's request
        out = {"ok": False, "error": f"The analyser failed: {type(e).__name__}: {e}"}
    sys.stdout.write(json.dumps(out, ensure_ascii=False, default=float))
    return 0 if out["ok"] else 2


if __name__ == "__main__":
    sys.exit(main())

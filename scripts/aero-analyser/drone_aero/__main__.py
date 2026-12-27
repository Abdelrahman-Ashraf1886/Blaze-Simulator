"""python -m drone_aero DESIGN.json [-o FOLDER]   or   python -m drone_aero MODEL.stl SPEC.json [-o FOLDER]"""
import argparse, json, os, sys
from .analyse import analyse, analyse_design, to_markdown, ModelError


def main():
    a = argparse.ArgumentParser(prog="drone_aero", description="Aerodynamics report for a multirotor design.")
    a.add_argument("model", help="labelled design file (.json), or a STL, STEP, OBJ or PLY file without propellers"); a.add_argument("spec", nargs="?", help="spec.json, for a 3D model only")
    a.add_argument("-o", "--out", default="."); a = a.parse_args(); labelled = a.model.lower().endswith(".json")
    try:
        if not labelled and not a.spec: raise ModelError("A 3D model needs a spec file as well.")
        r, _ = analyse_design(a.model) if labelled else analyse(a.model, a.spec)
    except (ModelError, OSError, json.JSONDecodeError) as e: print(f"Could not analyse this design. {e}", file=sys.stderr); return 2
    os.makedirs(a.out, exist_ok=True)
    with open(f"{a.out}/report.json", "w", encoding="utf-8") as f: json.dump(r, f, indent=2, ensure_ascii=False)
    with open(f"{a.out}/report.md", "w", encoding="utf-8") as f: f.write(to_markdown(r))
    print(f"Wrote {a.out}/report.json and {a.out}/report.md"); return 0


if __name__ == "__main__": sys.exit(main())

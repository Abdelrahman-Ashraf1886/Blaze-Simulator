"""Regenerate the P04 round 2 evidence: campus shelter, advance ratio, cost, pictures.

Needs `npm run engine:build`, Python 3.12+ and Matplotlib. Run from anywhere.
"""

import csv
import io
import json
import math
from pathlib import Path
import subprocess
import sys
import time

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Polygon

ROOT = Path(__file__).resolve().parents[3]
ENGINE = ROOT / "simulation-engine"
EVIDENCE = ROOT / "documentation/alamein/evidence"
sys.path.insert(0, str(Path(__file__).parent))
from phase4 import campus  # noqa: E402
from research_engine import EXE  # noqa: E402

RHO, DIAMETER, RPM = 1.225, 0.254, 6000.0


def example(*args):
    text = subprocess.check_output(
        ["cargo", "run", "-j2", "-q", "--release", "--locked", "--offline", "-p", "engine-core",
         "--example", "p04_aero", "--", *map(str, args)], cwd=ENGINE, text=True)
    return list(csv.DictReader(io.StringIO(text)))


def t045():
    """Score the frozen acceptance (P04-t045-protocol.json) on the held-out runs."""
    protocol = json.loads((EVIDENCE / "P04-t045-protocol.json").read_text(encoding="utf8"))
    rows = list(csv.DictReader((EVIDENCE / "P04-t045-heldout.csv").open(encoding="utf8")))
    model = example("curve", 0, *(r["J"] for r in rows))
    static = float(model[0]["ct"])
    limits = protocol["acceptance"]
    rmse = lambda pairs: math.sqrt(sum((p - o) ** 2 for p, o in pairs) / len(pairs))
    runs = []
    pooled_model, pooled_static = [], []
    for name in protocol["heldOut"]:
        pairs = [(float(m["ct"]), float(r["CT"]), float(r["J"]))
                 for r, m in zip(rows, model[1:], strict=True) if r["file"] == name]
        a = [(p, o) for p, o, _ in pairs]
        b = [(static, o) for _, o, _ in pairs]
        pooled_model += a
        pooled_static += b
        new, old = rmse(a), rmse(b)
        runs.append(dict(file=name, samples=len(a), jRange=[min(j for *_, j in pairs), max(j for *_, j in pairs)],
                         rmseCtStatic=old, rmseCtModel=new, fraction=new / old,
                         meanBiasCtModel=sum(p - o for p, o in a) / len(a),
                         passed=new <= limits["everyRunRmseCtAtMost"]
                         and new <= limits["everyRunRmseAtMostFractionOfStatic"] * old))
    report = dict(passed=all(r["passed"] for r in runs), samples=len(rows),
                  pooledRmseCtStatic=rmse(pooled_static), pooledRmseCtModel=rmse(pooled_model), runs=runs)
    (EVIDENCE / "P04-t045.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")
    return report, rows


def sidecar(binary):
    """Desktop path: replay of v2 and rotorAero, refusals, and step cost."""
    scene = campus()
    vehicle = json.loads((ROOT / "scripts/release/fixtures/self-check.json").read_text(encoding="utf8"))["vehicleLoad"]
    flight = dict(type="sim.run", environment=scene, airDensityKgM3=RHO, groundEffect=[.127] * 4,
                  rotorSpeedsRadps=[350.] * 4, throttle=[.4] * 4, startPositionM=[-95.6, -165.1, 6.0],  # 20 m downwind of S1  # in the lee of S1
                  wind=dict(fromDeg=31., mean=dict(kind="constant", speedMps=6.), gust=None))

    def call(env, duration):
        request = dict(flight, id=1, environment=env, durationS=duration)
        start = time.perf_counter()
        proc = subprocess.run([binary], cwd=ROOT, text=True, capture_output=True, timeout=300, check=True,
                              input=json.dumps(vehicle | {"id": 0}) + "\n" + json.dumps(request) + "\n")
        return json.loads(proc.stdout.splitlines()[1]), time.perf_counter() - start

    air = lambda profile: dict(scene, airflow=dict(profile=profile))
    aero = dict(radiusM=.127, advanceRatio="apc-sf-10x4.7", rotorDragNsPerMRad=1e-5,
                blade=dict(solidity=.125, liftSlopePerRad=5.73), dynamicInflow=True, descent=True,
                coaxial=True, ceiling=True)
    short = {name: call(env, .25)[0] for name, env in [
        ("v1", air("alamein-v1")), ("v2", air("alamein-v2")), ("aeroOff", dict(air("alamein-v1"), rotorAero=dict(radiusM=.127))),
        ("aero", dict(air("alamein-v1"), rotorAero=aero))]}
    if not all(r["ok"] for r in short.values()):
        raise ValueError(short)
    result = {k: v["result"] for k, v in short.items()}
    if result["aeroOff"] != result["v1"]:
        raise ValueError("rotorAero with every switch off changed the run")
    if len({result[k]["stateHash"] for k in ("v1", "v2", "aero")}) != 3:
        raise ValueError("v2 and rotorAero must reach the desktop flight step")
    if call(dict(air("alamein-v1"), rotorAero=aero), .25)[0]["result"] != result["aero"]:
        raise ValueError("rotorAero did not replay")
    refused = call(dict(scene, rotorAero=dict(radiusM=.1, advanceRatio="apc-sf-10x4.7")), .25)[0]
    if refused["ok"] or "rotorAero" not in str(refused["error"]):
        raise ValueError(refused)
    cost = {}
    for name, profile in [("v1", "alamein-v1"), ("v2", "alamein-v2")]:
        cost[name] = min(call(air(profile), 30.)[1] for _ in range(3))
    return dict(hashes={k: v["stateHash"] for k, v in result.items()},
                flight30sWallS={k: round(v, 3) for k, v in cost.items()},
                addedPerStepUs=round((cost["v2"] - cost["v1"]) / 30000 * 1e6, 2))


def footprints():
    load = lambda p: json.loads((ROOT / p).read_text(encoding="utf8"))
    parts = load("documentation/alamein/wind-field.yaml")["shelters"]
    for building in load("documentation/alamein/wind-field-campus.yaml")["buildings"]:
        parts += building["parts"]
    for p in parts:
        c, s = math.cos(p["yawRad"]), math.sin(p["yawRad"])
        a, b = p["halfExtentsM"]
        yield [(p["centerM"][0] + c * x - s * y, p["centerM"][1] + s * x + c * y)
               for x, y in ((a, b), (-a, b), (-a, -b), (a, -b))]


def picture(mode, grid, rows, report, path):
    after = mode == "after"
    color = "#00796b" if after else "#1f5fa8"
    ink, muted = "#17232e", "#5b6b78"
    fig = plt.figure(figsize=(16, 9), dpi=100, facecolor="white")
    fig.text(.04, .945, "AFTER  ·  alamein-v2 and C_T(J), both opt-in" if after else "BEFORE  ·  alamein-v1 and static thrust",
             color=color, size=13, weight="bold")
    title = ("Campus buildings now shelter the wind, and thrust follows the measured fall with airspeed" if after
             else "Only Engineering shelters the wind, and thrust ignores axial airspeed")
    fig.text(.04, .895, title, color=ink, size=20, weight="bold")

    ax = fig.add_axes([.05, .09, .40, .72])
    xs = sorted({float(r["x_m"]) for r in grid})
    ys = sorted({float(r["y_m"]) for r in grid})
    key = "v2" if after else "v1"
    values = [[float(grid[j * len(xs) + i][key]) for i in range(len(xs))] for j in range(len(ys))]
    image = ax.imshow(values, origin="lower", extent=(xs[0], xs[-1], ys[0], ys[-1]), vmin=0, vmax=1, cmap="Blues_r")
    for corners in footprints():
        ax.add_patch(Polygon(corners, closed=True, fill=False, edgecolor=ink, linewidth=.7))
    ax.set_xlabel("campus x, east (m)", color=muted)
    ax.set_ylabel("campus y, north (m)", color=muted)
    ax.set_title("Wind left at 3 m height, wind bearing 31° (blows west-north-west)", loc="left", color=ink, size=12)
    bar = fig.colorbar(image, ax=ax, fraction=.046, pad=.02)
    bar.set_label("fraction of open-ground wind (1 = unsheltered)", color=muted)

    ax = fig.add_axes([.57, .17, .39, .64])
    n = RPM / 60.0
    scale = RHO * n**2 * DIAMETER**4
    j_axis = [i * .002 for i in range(0, 377)]
    model = example("curve", *(j_axis if after else [0]))
    static_n = float(example("curve", 0)[0]["ct"]) * scale
    speeds = [j * n * DIAMETER for j in j_axis]
    thrust = [float(m["ct"]) * scale for m in model] if after else [static_n] * len(j_axis)
    ax.plot(speeds, thrust, color=color, lw=2.8, label="engine: C_T(J) table (5000 rpm data)" if after else "engine: static thrust law")
    markers = dict(zip(sorted({r["rpm"] for r in rows}), "osD^v"))
    for rpm, marker in markers.items():
        pick = [r for r in rows if r["rpm"] == rpm]
        ax.plot([float(r["J"]) * n * DIAMETER for r in pick], [float(r["CT"]) * scale for r in pick], marker,
                ms=5.5, mfc="none", mec=ink, mew=.9, ls="none", label=f"held-out UIUC run, {rpm} rpm")
    ax.axhline(0, color=muted, lw=.8)
    ax.set(xlim=(0, 19.5), ylim=(-1.5, 7.5))
    ax.set_xlabel("axial airspeed at 6000 rpm (m/s)", color=muted)
    ax.set_ylabel("thrust of one 10×4.7 rotor (N)", color=muted)
    ax.set_title("APC Slow Flyer 10×4.7, 6000 rpm, 1.225 kg/m³", loc="left", color=ink, size=12)
    ax.grid(color="#e3eaef")
    ax.legend(fontsize=10, loc="lower left", facecolor="white", edgecolor="#d5dee4", framealpha=1)
    error = report["pooledRmseCtModel" if after else "pooledRmseCtStatic"]
    fig.text(.57, .075, f"RMSE of C_T on {report['samples']} held-out points: {error:.4f}", color=ink, size=13, weight="bold")
    fig.text(.57, .04, "Held-out points are scaled to 6000 rpm through their C_T. Shelter coefficients are assumptions.",
             color=muted, size=10)
    fig.savefig(path)
    plt.close(fig)


def main():
    subprocess.run([sys.executable, "-B", ROOT / "scripts/alamein/world/wind_shelters.py", "--check"], check=True)
    binary = ENGINE / "target/app" / EXE
    if not binary.is_file():
        raise FileNotFoundError("Build the desktop engine with npm run engine:build first")
    report, rows = t045()
    grid = example("grid")
    area = {k: sum(float(r[k]) < .9 for r in grid) * 4 for k in ("v1", "v2")}
    round2 = dict(shelteredAreaM2Below90pct=area, lookupNs={r["profile"]: float(r["ns_per_lookup"]) for r in example("cost")},
                  desktop=sidecar(binary))
    (EVIDENCE / "P04-round2.json").write_text(json.dumps(round2, indent=2) + "\n", encoding="utf8")
    for mode in ("before", "after"):
        picture(mode, grid, rows, report, EVIDENCE / f"P04-round2-{mode}.png")
    print(json.dumps(dict(t045=report, round2=round2), indent=2))


if __name__ == "__main__":
    main()

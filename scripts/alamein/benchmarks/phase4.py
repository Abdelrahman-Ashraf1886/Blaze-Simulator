"""Exercise the P04 Rust force path and the staged desktop sidecar on V8."""

import argparse
import csv
import json
import math
from pathlib import Path
import subprocess
import tempfile

from landing_study import ENGINE, ROOT, prepare
from research_engine import EXE, PASSES
from phase4_plot import plot

SCHEMAS = {
    "DRAG": ("relative_mps fx_n", 41),
    "GAIN": ("mode index hub_z_m clearance_m added_thrust_n", 82),
    "PASS": ("mode tick distance_m wind_mps along_drag_n", 603),
    "SURFACE": ("location x_m y_m hub_z_m top_m clearance_m", 4),
}


def measure(workspace):
    log = subprocess.check_output([
        "cargo", "test", "--locked", "--offline", "--manifest-path", workspace / "Cargo.toml",
        "--target-dir", ENGINE / "target", "-p", "engine-core", "--lib", "--test", "alamein_contacts",
        "p04", "--", "--nocapture", "--test-threads=1",
    ], cwd=ROOT, text=True)
    tables = {tag: [] for tag in SCHEMAS}
    for line in log.splitlines():
        _, marker, payload = line.partition("P04_")
        if not marker:
            continue
        tag, *values = payload.split(",")
        row = {}
        for k, v in zip(SCHEMAS[tag][0].split(), values, strict=True):
            if k in ("mode", "location"):
                row[k] = v
            else:
                row[k] = float(v)
                if not math.isfinite(row[k]):
                    raise ValueError(f"Non-finite measurement in {tag}")
        tables[tag].append(row)
    for tag, (_, count) in SCHEMAS.items():
        if len(tables[tag]) != count:
            raise ValueError(f"Incomplete {tag} trace")
    for tag, key, expected in [
        ("PASS", "tick", [(m, i) for m in ("before", "after", "seed43") for i in range(0, 4001, 20)]),
        ("GAIN", "index", [(m, i) for m in ("before", "after") for i in range(41)]),
    ]:
        if [(r["mode"], r[key]) for r in tables[tag]] != expected:
            raise ValueError(f"Unexpected {tag} keys")
    if [r["relative_mps"] for r in tables["DRAG"]] != [i / 2 for i in range(-20, 21)]:
        raise ValueError("Unexpected drag sweep")
    if {r["location"] for r in tables["SURFACE"]} != {"hall", "step319", "step320", "roof415"}:
        raise ValueError("Missing geometry control")
    return tables


def campus():
    rows = json.loads((ROOT / "src/domain/alamein-colliders.json").read_text(encoding="utf8"))
    if len(rows) != 1240:
        raise ValueError("Check V8 fixture version")
    profile = json.loads((ROOT / "documentation/alamein/wind-field.yaml").read_text(encoding="utf8"))
    for s in profile["shelters"]:
        floor = next(row for row in rows if row["id"] == s["floor"])
        if (floor["center"][:2] != s["centerM"] or floor["yaw"] != s["yawRad"]
                or [v / 2 for v in floor["size"][:2]] != s["halfExtentsM"]):
            raise ValueError("Wind shelter does not match the registered floor")
    tile = dict(friction=.65, restitution=.05)
    obstacles = []
    for r in rows:
        angle = r.get("yaw", 0.) / 2
        q = [0., 0., math.sin(angle), math.cos(angle)]
        shape = (dict(halfExtents=[v / 2 for v in r["size"]]) if r["type"] == "box"
                 else dict(radius=r["radius"], height=r["height"]))
        obstacles.append(dict(id=r["id"], type=r["type"], center=r["center"], quaternion=q, **tile, **shape))
    return dict(ground=tile, obstacles=obstacles)


def sidecar(binary):
    scene = campus()
    vehicle = json.loads((ROOT / "scripts/release/fixtures/self-check.json").read_text(encoding="utf8"))["vehicleLoad"]
    requests = [vehicle]
    # First tick at the hall, then an unrestrained 250 ms open-loop probe
    # in the courtyard. Equal motor commands, no external flight stack.
    for hall in (True, False):
        for seed in (None, 42, 42, 43):
            env = dict(scene)
            if seed is not None:
                env["airflow"] = dict(profile="alamein-v1", gustSeed=seed)
            requests.append(dict(
                type="sim.run", environment=env, airDensityKgM3=1.225, groundEffect=[.1] * 4,
                durationS=.001 if hall else .25, rotorSpeedsRadps=[350.] * 4, throttle=[.4] * 4,
                startPositionM=[404.33161, 115.38783, 1.] if hall else [437.76407, 99.96612, 1.79],
                wind=None if hall else dict(fromDeg=31., mean=dict(kind="constant", speedMps=6.), gust=None),
            ))
    cases = [dict(profile="typo"), dict(profile="alamein-v1", gustSeed=-1),
             dict(profile="alamein-v1", gustSeed=None), dict(profile="alamein-v1", gustSeed=2**32)]
    for case in cases:
        requests.append(dict(requests[-1], environment=dict(ground=scene["ground"], obstacles=[], airflow=case)))
    commands = "".join(json.dumps(dict(r, id=i), separators=(",", ":")) + "\n" for i, r in enumerate(requests))
    proc = subprocess.run([binary], cwd=ROOT, text=True, input=commands, capture_output=True,
                          timeout=60, check=True)
    replies = [json.loads(line) for line in proc.stdout.splitlines()]
    if len(replies) != len(requests) or any(r["id"] != i or r["ok"] != (i < 9) for i, r in enumerate(replies)):
        raise ValueError([r.get("error") for r in replies])
    if any("airflow" not in str(r["error"]) for r in replies[9:]):
        raise ValueError("Wrong refusal for malformed profile")
    runs = [r["result"] for r in replies[1:9]]
    if any(r["contacts"] or r["contactsDropped"] for r in runs):
        raise ValueError("Unexpected contact during free-flight probe")
    for start in (0, 4):
        if runs[start + 1] != runs[start + 2]:
            raise ValueError("Seed 42 did not replay exactly")
    if runs[1] != runs[3] or len({runs[i]["stateHash"] for i in (4, 5, 7)}) != 3:
        raise ValueError("Gust seed must change windy runs only")
    report = {}
    for idx, name in [(0, "before"), (1, "after")]:
        r = runs[idx]
        gain = r["state"]["linearVelocityMps"][2] / r["dtS"] + r["gravityMps2"] - 9.8
        height = 1. if idx == 0 else .213
        expected = 9.8 / (1 - (.1 / (4 * height))**2) - 9.8
        if not math.isclose(gain, expected, abs_tol=1e-10):
            raise ValueError(f"V8 airborne force mismatch {gain} vs {expected}")
        report[name] = dict(hallAddedThrustN=gain, courtyardHash=runs[idx+4]["stateHash"],
                            courtyardVelocityMps=runs[idx+4]["state"]["linearVelocityMps"])
    report["seed43Hash"] = runs[7]["stateHash"]
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT.parent / "airflow-run")
    out = parser.parse_args().out
    binary = ENGINE / "target/app" / EXE
    if not binary.is_file():
        raise FileNotFoundError("Build the desktop engine with npm run engine:build first")
    with tempfile.TemporaryDirectory(prefix="blaze-p04-") as temp:
        workspace = prepare(Path(temp), PASSES, substep=True)
        tables = measure(workspace)
        if tables != measure(workspace):
            raise ValueError("P04 replay mismatch")
    report = sidecar(binary)
    out.mkdir(parents=True, exist_ok=True)
    for tag, rows in tables.items():
        with (out / f"P04-{tag.lower()}.csv").open("w", newline="", encoding="utf8") as fp:
            writer = csv.DictWriter(fp, fieldnames=SCHEMAS[tag][0].split(), lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
    (out / "P04-sidecar.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")
    for mode in ("before", "after"):
        plot(tables, mode, out / f"P04-{mode}.png")
    print(f"{sum(map(len, tables.values()))} rows replayed, 8 sidecar runs, 4 invalid profiles rejected")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

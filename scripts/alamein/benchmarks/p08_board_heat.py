"""Copper heating of the quad PDB in a real engine session, fixed against coupled temperature.

The port matrix comes from the KiCad test board. Heat capacity follows from its size. The
thermal resistance is an ASSUMPTION (natural convection), so this is a sensitivity study.
"""
import argparse
import csv
import json
from pathlib import Path
import subprocess

from phase5 import ROOT, require
from phase6 import BINARY

RAIL_OHM = 2 * .008 / (58 * 2 * .035)            # one two-rail section, 20 °C (board-power.md)
LAMINATE_J_K = .040 * .020 * .0016 * 1850 * 1100  # 40 x 20 x 1.6 mm FR4, 1850 kg/m³, 1100 J/kgK
COPPER_J_K = 8 * .008 * .002 * 35e-6 * 8960 * 385
R_TH = 1 / (25 * 2 * .040 * .020)                 # assumed h = 25 W/m²K on both faces
HEAT = dict(solvedTempC=20., ambientC=25., thermalResistanceKPerW=round(R_TH, 3),
            heatCapacityJPerK=round(LAMINATE_J_K + COPPER_J_K, 4))


def collective(second):
    """Cruise, a 60 s sprint, cruise."""
    return .85 if 20 <= second < 80 else .5


def fly(thermal, seconds):
    fixture = json.loads((ROOT / "scripts/release/fixtures/self-check.json").read_text(encoding="utf-8"))
    load, start, step = fixture["vehicleLoad"], *fixture["flight"]["requests"][:2]
    load["propulsion"]["boardPortsOhm"] = [[RAIL_OHM * (1 + min(i, j)) for j in range(4)] for i in range(4)]
    if thermal:
        load["propulsion"]["boardThermal"] = thermal
    start.pop("sampleEverySteps", None)
    requests = [load, start] + [dict(step, steps=100, setpoint=dict(step["setpoint"], collective=collective(k / 10)))
                                for k in range(seconds * 10)]
    lines = "".join(json.dumps(dict(r, id=i)) + "\n" for i, r in enumerate(requests, 1))
    run = subprocess.run([BINARY], input=lines, stdout=subprocess.PIPE, check=True, text=True)
    replies = [json.loads(line) for line in run.stdout.splitlines()]
    bad = next((r for r in replies if not r["ok"]), None)
    require(bad is None and len(replies) == len(requests), bad)
    return [r["result"]["diagnostic"] for r in replies[2:]]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    fixed, hot = fly(None, 140), fly(HEAT, 140)
    require("boardTempC" not in fixed[0]["battery"], "Heating must be opt-in")
    report = dict(boardThermal=HEAT, railSectionOhm=RAIL_OHM, assumption="thermalResistanceKPerW")
    with (args.out / "P08-board-heat.csv").open("w", newline="") as fp:
        w = csv.writer(fp, lineterminator="\n")
        w.writerow(["time_s", "collective", "fixed_esc_v", "fixed_loss_w", "heated_temp_c", "heated_esc_v", "heated_loss_w"])
        for k, (a, b) in enumerate(zip(fixed, hot)):
            a, b = a["battery"], b["battery"]
            w.writerow([(k + 1) / 10, collective(k / 10), *(round(x, 6) for x in (
                a["busVoltageV"], a["boardLossW"], b["boardTempC"], b["busVoltageV"], b["boardLossW"]))])
    end = hot[-1]["battery"]
    stored = HEAT["heatCapacityJPerK"] * (end["boardTempC"] - HEAT["ambientC"])
    residual = end["boardLossJ"] - stored - end["boardRejectedJ"]
    require(abs(residual) < 1e-9 * end["boardLossJ"], "Heat balance")
    peak = max(hot, key=lambda r: r["battery"]["boardTempC"])["battery"]
    k = 799
    report |= dict(peakTempC=round(peak["boardTempC"], 3), runaway=end["boardThermalRunaway"],
                   lossJ=end["boardLossJ"], storedJ=stored, rejectedJ=end["boardRejectedJ"], residualJ=residual,
                   sprintEnd=dict(fixedLossW=fixed[k]["battery"]["boardLossW"], heatedLossW=hot[k]["battery"]["boardLossW"],
                              fixedEscV=fixed[k]["battery"]["busVoltageV"], heatedEscV=hot[k]["battery"]["busVoltageV"]))
    (args.out / "P08-board-heat.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))

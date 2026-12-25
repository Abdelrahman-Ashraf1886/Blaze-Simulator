"""T08.8. Freeze Blaze predictions before importing independent bench measurements."""

import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[3]
TI_SHA = "06261c3ee2496bd701fd6aa3e42cc582f9923b1efcc8a42e0a4b49653077486a"
DEMO = Path(__file__).with_name("demo.kicad_pcb")

# Use the same resolver as benchmarks/inertia_fixture.mjs and the actual desktop solver.
NODE = """
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'
const app = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true }, logLevel: 'error',
})
try {
  const { calculateBoardPower } = await app.ssrLoadModule('/src/domain/board-power.ts')
  const { board, cases } = JSON.parse(readFileSync(0, 'utf8'))
  console.log(JSON.stringify(cases.map(load => {
    const r = calculateBoardPower(board, load)
    if (!r.ok) throw Error(r.problem)
    return {
      outputs: r.loads.map(({ positivePad, returnPad, voltageV, currentA }) =>
        ({ positivePad, returnPad, voltageV, currentA })),
      inputV: load.converter?.inputVoltageV ?? load.voltageV,
      inputA: r.converter?.inputCurrentA ?? r.currentA,
      efficiencyPct: r.converter?.overallEfficiencyPct ?? r.efficiencyPct,
      tempC: load.tempC,
    }
  })))
} finally { await app.close() }
"""


def check(condition, message):
    if not condition:
        raise ValueError(message)


def unique(pairs):
    obj = dict(pairs)
    check(len(obj) == len(pairs), "Duplicate JSON key")
    return obj


def read(path):
    return json.loads(path.read_bytes(), object_pairs_hook=unique)


def digest(data):
    return sha256(data).hexdigest()


def encode(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def positive(n):
    check(type(n) in (float, int) and math.isfinite(n) and n > 0, f"Expected a positive number, got {n!r}")
    return n


def solve(board, cases):
    run = subprocess.run(
        ["node", "--input-type=module", "-e", NODE],
        cwd=ROOT,
        check=True,
        input=encode(dict(board=board, cases=cases)),
        stdout=subprocess.PIPE,
        timeout=120,
    )
    return json.loads(run.stdout)


def freeze(board, plan):
    check(re.fullmatch("[0-9a-f]{64}", board["sourceSha256"]) is not None, "Missing CAD digest")
    check(board["sourceSha256"] == plan["sourceSha256"], "Plan is for a different PCB")
    for label in ("specimen", "instruments", "session"):
        check(isinstance(plan[label], str) and plan[label].strip(), f"Missing {label}")
    check(
        isinstance(plan["calibrationSessions"], list)
        and all(isinstance(s, str) and s.strip() for s in plan["calibrationSessions"]),
        "Invalid calibration sessions",
    )
    check(plan["session"] not in plan["calibrationSessions"], "Holdout session was used in calibration")
    for key in ("voltageV", "currentA", "tempC"):
        positive(plan["bounds"][key])
    for key in ("inputV", "inputA", "outputV", "outputA", "tempC", "efficiencyPp"):
        positive(plan["limits"][key])
    cases = plan["cases"]
    check(isinstance(cases, dict) and len(cases) >= 2, "Require multiple load cases")
    currents = set()
    for name, case in cases.items():
        check(name.strip() and case["loads"], "Each case needs a name and loads")
        pins = [(tap["positivePad"], tap["returnPad"]) for tap in case["loads"]]
        check(len(pins) == len(set(pins)), "Duplicate output")
        currents.add(
            tuple(sorted((*pin, positive(tap["currentA"])) for pin, tap in zip(pins, case["loads"])))
        )
    check(len(currents) >= 2, "Require distinct loads")
    results = solve(board, list(cases.values()))
    record = dict(
        plan=plan, boardJsonSha256=digest(encode(board)), predictions=dict(zip(cases, results, strict=True))
    )
    return dict(registration=digest(encode(record)), **record)


def compare(record, registered, measured):
    check(
        digest(encode({key: value for key, value in record.items() if key != "registration"})) == registered,
        "Prediction or plan changed since registration",
    )
    plan = record["plan"]
    for field in ("specimen", "session", "sourceSha256", "instruments"):
        check(measured[field] == plan[field], f"Different {field}")
    check(measured["cases"].keys() == plan["cases"].keys(), "Missing or extra measured cases")
    bounds = plan["bounds"]
    uv, ua = bounds["voltageV"], bounds["currentA"]
    result = dict(registration=registered, observationsSha256=digest(encode(measured)), cases={})
    decisions = []
    for name, pred in record["predictions"].items():
        row = measured["cases"][name]
        errors = {}

        def residual(label, field, value, low, high, target):
            check(all(map(math.isfinite, (value, low, high, target))), "Non-finite reading")
            limit = plan["limits"][field]
            a, b = target - high, target - low
            status = (
                "pass" if -limit <= a <= b <= limit else "fail" if a > limit or b < -limit else "inconclusive"
            )
            errors[label] = dict(
                predicted=target,
                measured=value,
                error=target - value,
                interval=[a, b],
                limit=limit,
                status=status,
            )
            decisions.append(status)

        def check_point(label, field, data, expected, key, delta):
            value = data[key]
            if key == "tempC":
                check(type(value) in (float, int) and -50 <= value <= 150, "Invalid measured temperature")
            else:
                check(positive(value) > delta, "Uncertainty includes zero voltage or current")
            residual(label, field, value, value - delta, value + delta, expected[key])
            return value

        vi = check_point("inputV", "inputV", row, pred, "inputV", uv)
        ii = check_point("inputA", "inputA", row, pred, "inputA", ua)
        check_point("tempC", "tempC", row, pred, "tempC", bounds["tempC"])
        taps = row["outputs"]
        check(len(taps) == len(pred["outputs"]), "Missing or extra measured outputs")
        watts = low = high = 0
        for i, (tap, expected) in enumerate(zip(taps, pred["outputs"], strict=True)):
            check(all(tap[k] == expected[k] for k in ("positivePad", "returnPad")), "Wrong pad pair or order")
            v = check_point(f"outputs[{i}].V", "outputV", tap, expected, "voltageV", uv)
            a = check_point(f"outputs[{i}].A", "outputA", tap, expected, "currentA", ua)
            watts += v * a
            low += (v - uv) * (a - ua)
            high += (v + uv) * (a + ua)
        lower = 100 * low / ((vi + uv) * (ii + ua))
        upper = 100 * high / ((vi - uv) * (ii - ua))
        check(lower <= 100, "Output power exceeds input even within instrument bounds")
        residual("efficiencyPp", "efficiencyPp", 100 * watts / (vi * ii), lower, upper, pred["efficiencyPct"])
        result["cases"][name] = errors
    result["status"] = (
        "fail" if "fail" in decisions else "inconclusive" if "inconclusive" in decisions else "pass"
    )
    return result


def texas_instruments(board, pdf):
    """Retrospective converter-only diagnostic. T08.8 is not scored here."""
    check(digest(pdf.read_bytes()) == TI_SHA, "Expected the reviewed TI TIDT142 PDF")
    check(board["sourceSha256"] == digest(DEMO.read_bytes()), "Use the imported demo PCB")
    text = subprocess.check_output(["pdftotext", "-layout", "-f", "5", "-l", "5", pdf, "-"], text=True)
    rows = [
        list(map(float, line.split()))
        for line in text.splitlines()
        if re.match(r"^\s*12\.0\d+\s", line) and len(line.split()) == 7
    ]
    check(len(rows) == 6, "Could not recover TI Table 6")
    # The demo PCB represents a current sink downstream. Its loss is outside
    # the converter measurement boundary. Only compare at the regulator pins.
    cases = [
        dict(
            positivePad="J1.1",
            returnPad="J1.2",
            tempC=20,
            copperUm=35,
            voltageV=5,
            converter=dict(inputVoltageV=vi, efficiencyPct=90),
            loads=[dict(positivePad="J2.1", returnPad="J2.2", currentA=io)],
        )
        for vi, _, io, *_ in rows
    ]
    errors = []
    for pred, (vi, ii, io, vo, _, _, efficiency) in zip(solve(board, cases), rows, strict=True):
        target_v = 5
        target_eta = 100 * target_v * io / (vi * pred["inputA"])
        check(abs(100 * vo * io / (vi * ii) - efficiency) < 1e-6, "Unexpected TI column order")
        errors.append(
            dict(
                loadA=io,
                outputErrorMv=round(1000 * (target_v - vo), 4),
                inputErrorMa=round(1000 * (pred["inputA"] - ii), 4),
                efficiencyErrorPp=round(target_eta - efficiency, 6),
            )
        )
    return dict(
        source="TI TIDT142 Table 6, LM63635",
        pdfSha256=TI_SHA,
        assumedEfficiencyPct=90,
        assumedOutputV=5,
        status="diagnostic",
        t08_8="unverified",
        errors=errors,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="action", required=True)
    for mode in ("freeze", "score", "ti"):
        cmd = modes.add_parser(mode)
        cmd.add_argument("board", type=Path)
        if mode == "ti":
            cmd.add_argument("pdf", type=Path)
        else:
            cmd.add_argument("plan", type=Path)
            if mode == "score":
                cmd.add_argument("registration")
                cmd.add_argument("measurements", type=Path)
    args = parser.parse_args()
    board = read(args.board)
    if args.action == "ti":
        result = texas_instruments(board, args.pdf)
    else:
        result = freeze(board, read(args.plan))
        if args.action == "score":
            check(
                result["registration"] == args.registration, "Prediction or plan changed since registration"
            )
            result = compare(result, args.registration, read(args.measurements))
    print(json.dumps(result, indent=2, allow_nan=False))
    return int(result.get("status") in ("fail", "inconclusive"))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (
        KeyError,
        TypeError,
        AttributeError,
        ValueError,
        OSError,
        ArithmeticError,
        subprocess.SubprocessError,
    ) as error:
        print(f"Invalid board study: {error}", file=sys.stderr)
        sys.exit(2)

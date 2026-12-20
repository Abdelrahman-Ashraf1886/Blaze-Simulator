"""Optional Unix CPU comparison using uninstrumented release test executables."""

import argparse
import csv
import json
from pathlib import Path
import resource
import shutil
from statistics import median
import subprocess
import tempfile

from contact_audit import VARIANTS, ENGINE, ROOT, build, environment, orders, prepare


def executable(temp, variant):
    workspace = ENGINE if variant == "stock" else prepare(
        temp / (variant + "-src"), 32, substep=variant == "substep")
    cmd = build(workspace) + ["--no-run", "--message-format=json"]
    log = subprocess.check_output(cmd, cwd=ROOT, text=True, env=environment())
    binary, = (r["executable"] for r in map(json.loads, log.splitlines())
               if r.get("executable") and r["target"]["name"] == "alamein_contacts")
    return shutil.copy2(binary, temp / variant)


def cpu_seconds():
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    return usage.ru_utime + usage.ru_stime


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    with args.out.joinpath("P02-orders.csv").open(encoding="utf8") as file:
        reference = list(csv.DictReader(file))
    timings = {v: [] for v in VARIANTS}
    with tempfile.TemporaryDirectory(prefix="blaze-cost-") as directory:
        binaries = {v: executable(Path(directory), v) for v in VARIANTS}
        # One warm-up per build, then each build runs first twice.
        for turn in range(-1, 6):
            start = turn % len(VARIANTS)
            for variant in VARIANTS[start:] + VARIANTS[:start]:
                cmd = [binaries[variant], "pad_order::all_orders", "--exact", "--ignored",
                       "--nocapture", "--test-threads=1"]
                before = cpu_seconds()
                log = subprocess.check_output(cmd, cwd=ROOT, text=True)
                elapsed = cpu_seconds() - before
                actual = [{k: str(v) for k, v in row.items()} for row in orders(log, variant)]
                if actual != [r for r in reference if r["variant"] == variant]:
                    raise ValueError(f"Uninstrumented {variant} results disagree with audit")
                if turn >= 0:
                    timings[variant].append(elapsed)
    with args.out.joinpath("P02-cost.csv").open("w", encoding="utf8", newline="") as file:
        writer = csv.writer(file, lineterminator="\n")
        writer.writerow(["variant", "run", "simulated_steps", "cpu_seconds"])
        for name, samples in timings.items():
            writer.writerows((name, i + 1, 60000, f"{s:.6f}") for i, s in enumerate(samples))
            print(name, f"median {median(samples):.3f} CPU s per 24 orders")


if __name__ == "__main__":
    main()

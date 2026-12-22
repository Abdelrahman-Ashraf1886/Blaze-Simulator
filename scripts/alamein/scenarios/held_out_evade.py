"""Run the reviewer's evasion cases. Each set was written after the method hash beside it was frozen."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path

import run

POLICIES = ("off", "predict", "evade")
# Case file and the hash of the method it was first scored against.
SETS = {
    1: ("held_out_evade.json", "766d66ad15e71ba0bcb2cb9fe0e5b7eb1cdaedc56610bcd161f8c34f8527f667"),
    2: ("held_out_evade_2.json", "dbdcbbf1923ebaf8e445b596b5fdb45b77afac8967d00c2f6d059636162fcc1f"),
}


def load(name):
    world = run.clearance.load()
    cases = json.loads((run.HERE / name).read_text(encoding="utf8"))
    known = run.library.load(world)
    return run.library.validate(dict(schema="blaze.scenarios/1", scenarios=known + cases), world)[len(known):]


def main(engine, out, number):
    name, frozen = SETS[number]
    print("method unchanged since the freeze:", run.method_hash() == frozen)
    for policy in POLICIES:
        (out / policy).mkdir(parents=True, exist_ok=True)

    def one(case):
        cache = {}
        return {p: run.run(case, engine, out / p, cache=cache, policy=p) for p in POLICIES}

    cases = load(name)
    with ThreadPoolExecutor(3) as pool:
        hashes = dict(zip([c["id"] for c in cases], pool.map(one, cases)))
    (out / "hashes.json").write_text(json.dumps(hashes, indent=2), encoding="utf8")
    print(run.digest(hashes))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--set", type=int, choices=SETS, default=2)
    args = parser.parse_args()
    main(args.engine, args.out, args.set)

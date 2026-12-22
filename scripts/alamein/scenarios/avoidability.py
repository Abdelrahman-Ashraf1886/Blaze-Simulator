"""Offline first-track reachability certificates for development contacts.

Pass the evade output directory. This analysis consumes completed replays only.
"""
import json
import math
import sys
from pathlib import Path

import numpy as np

import run


def state(result):
    case = result["case"]
    first = next(row for row in result["log"] if row["tracks"])
    # The first sweep ended at 100 ms. Both collision cases follow the direct profile until detection.
    path = run.planner.profile([case["start"], case["goal"]], run.planner.Limits())
    p, v, a, _ = path.state((first["ms"] - 100) / 1000)
    np.testing.assert_allclose(p, first["pose"], atol=1e-8, rtol=0)
    return first["ms"], p, v, a


def unavoidable(result):
    """Enclose every reachable centre at a fixed instant, even ignoring blocked space."""
    first, p, v, a = state(result)
    case = result["case"]
    limits = run.planner.Limits()
    mover, = case["movers"]
    if case["id"] == "runner":
        # Around constant-velocity continuation, integrate min(j*t, a_max) twice.
        assert np.linalg.norm(a) < 1e-10
        instant = 2510
        t = (instant - first)/1000
        ramp = limits.accel / limits.jerk
        assert t >= ramp
        radius = limits.accel*(t*t/2 - t*ramp/2 + ramp*ramp/6)
        reference = p + t*v
        # Signed distance is 1-Lipschitz. The reference penetration must exceed
        # the radius in BOTH the horizontal and vertical directions.
        allowance = radius
    else:
        assert case["id"] == "bus"
        instant = 1700
        t = (instant - first)/1000
        center, yaw = run.pose(mover, instant)
        along = np.array([math.cos(yaw), math.sin(yaw), 0.])
        across = np.array([-along[1], along[0], 0.])
        # Enclose each axis separately. The acceleration bound tightens the
        # negative lateral extreme because the initial velocity is positive.
        distance = limits.speed*t
        def extreme(axis):
            start = (p-center) @ axis
            drift = t*(v @ axis)
            reach = limits.accel*t*t/2
            return max(abs(start + max(-distance, drift-reach)),
                       abs(start + min(distance, drift+reach)))
        # Reflect to the approaching end, so this stationary point is closest
        # at the final sample of the judge interval.
        reference = (center - extreme(along)*along + extreme(across)*across
                     + extreme(np.array([0., 0., 1.]))*np.array([0., 0., 1.]))
        allowance = 0.
    score = run.judge(None, [mover], lambda _: reference, instant-100)
    assert abs(score["timeMs"] - instant) < 1e-6
    upper = score["sampled_m"] + allowance
    assert upper < 0
    return first, instant, upper


def witness(replay):
    """A positive continuous bound on an executed escape proves existence."""
    rows = replay["log"]
    first = next(row["ms"] for row in rows if row["tracks"])
    assert replay["events"]["evasion"] >= first
    assert all(row["choice"]["mapped"] for row in rows
               if "choice" in row and row["choice"]["kind"] != "brake")
    bound = min(row["clearance"]["lower_bound_m"] for row in rows)
    assert bound > 0 and rows[-1]["ms"] >= run.motion.WAIT_MS
    return first, replay["events"]["evasion"], bound


if __name__ == "__main__":
    for folder in map(Path, sys.argv[1:]):
        for name in ("bus", "runner", "incoming", "headon", "overtake", "turning"):
            path = folder/(name+".json")
            if not path.exists():
                continue
            replay = json.loads(path.read_text(encoding="utf8"))
            if name in ("bus", "runner"):
                print(name, "first ms, witness ms, upper bound m", unavoidable(replay))
            else:
                print(name, "first ms, escape ms, lower bound m", witness(replay))

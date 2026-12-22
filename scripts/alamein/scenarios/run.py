"""P14 declared-pose replay. Run from the repository root."""
import argparse
import hashlib
import json
import math
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "navigation"))
import clearance
import guard
import planner
import study
from occupancy import VoxelMap
from weather import degrade
import library


def pose(m, ms):
    path = m["path"]
    if m["loop"] and path[-1]["timeMs"]:
        ms %= path[-1]["timeMs"]
    a = path[0]
    for b in path[1:]:
        if ms < b["timeMs"]:
            f = (ms - a["timeMs"]) / (b["timeMs"] - a["timeMs"])
            yaw = a["yawRad"] + f * math.remainder(b["yawRad"] - a["yawRad"], math.tau)
            return [x + f*(y-x) for x, y in zip(a["positionM"], b["positionM"])], yaw
        a = b
    return a["positionM"], a["yawRad"]


def shifted(m, ms):
    # Only the first sweep is consumed. Include wraparound and interior knots.
    times = [t for t in range(1, 101) if
             (t+ms) % m["path"][-1]["timeMs"] in {p["timeMs"] for p in m["path"]}
             ] if m["loop"] and m["path"][-1]["timeMs"] else [
                 p["timeMs"]-ms for p in m["path"] if ms < p["timeMs"] <= ms+100]
    path = []
    for t in sorted(set([0, *times, 100])):
        point, yaw = pose(m, ms+t)
        path.append(dict(timeMs=t, positionM=point, yawRad=yaw))
    return dict(m, loop=False, path=path)


def scan(engine, model, file, movers, pos, ms):
    start = model["flightStart"]
    start["startPositionM"] = list(pos)
    start["environment"]["movers"] = [shifted(m, ms) for m in movers]
    file.write_text(json.dumps(model), encoding="utf8")
    proc = subprocess.run([engine, "--autopilot", "sensor-stream", "101", file],
                          capture_output=True, timeout=10)
    if proc.returncode:
        raise RuntimeError(f"{ms}: {proc.stderr.decode()}")
    return next(json.loads(line)["lidar"] for line in proc.stdout.splitlines()
                if line.startswith(b'{"lidar"'))


def speeds(m):
    reach = math.hypot(*m.get("halfExtents", [0, 0])[:2])
    return max(((math.dist(a["positionM"], b["positionM"]) +
                 reach * abs(math.remainder(b["yawRad"]-a["yawRad"], math.tau)))
                * 1000 / (b["timeMs"]-a["timeMs"])
                for a, b in zip(m["path"], m["path"][1:])), default=0)


def judge(world, movers, position, ms, radius=.3, half=.15):
    results = []
    if world:
        results.append(world.minimum(position, .1, .5, radius, half))
    for m in movers:
        shape = (dict(size=[2*x for x in m["halfExtents"]]) if m["type"] == "box"
                 else dict(radius=m["radius"], height=m["height"]))
        local = clearance.World([dict(id=m["id"], type=m["type"], center=[0]*3, **shape)])

        def relative(t):
            center, yaw = pose(m, ms + t*1000)
            x, y, z = np.asarray(position(t)) - center
            c, s = math.cos(yaw), math.sin(yaw)
            return [c*x+s*y, c*y-s*x, z]

        results.append(local.minimum(relative, .1, .5+speeds(m), radius, half))
    best = min(results, key=lambda r: r["sampled_m"])
    return dict(best, lower_bound_m=min(r["lower_bound_m"] for r in results),
                timeMs=ms+best["time_s"]*1000)


def observe(raw, applied, pos, ms, movers, events, evidence):
    """Judge only. Attribute real return endpoints to surfaces at column time."""
    if not movers or "detection" in events:
        return
    el = raw["elevations_rad"]
    for i, r in enumerate(raw["ranges_m"]):
        if r is None:
            continue
        col, ch = divmod(i, len(el))
        dt = raw["column_offset_us"][col]/1000
        az = raw["azimuths_rad"][col]
        h = r*math.cos(el[ch])
        pt = (pos[0]+h*math.cos(az), pos[1]+h*math.sin(az),
              pos[2]+.05-study.GRAVITY*(dt/1000)**2/2+r*math.sin(el[ch]))
        for m in movers:
            center, yaw = pose(m, ms+dt)
            x, y, z = (a-b for a, b in zip(pt, center))
            if m["type"] == "box":
                c, s = math.cos(yaw), math.sin(yaw)
                gap = max(abs(v)-b for v, b in zip((c*x+s*y,c*y-s*x,z), m["halfExtents"]))
            else:
                gap = max(math.hypot(x,y)-m["radius"], abs(z)-m["height"]/2)
            if abs(gap) < .002:
                events.setdefault("inView", ms+dt)
                if applied["status"][i] == "H":
                    events["detection"] = ms+dt
                    evidence["firstHitM"] = list(pt)
                    return


def replay(case, read, evaluate, evidence=None):
    grid = VoxelMap()
    nav = planner.Planner(grid, z_bounds=(1.2, 2.6))
    start, goal = np.array(case["start"]), np.array(case["goal"])
    for p in np.linspace(start, goal, 1+math.ceil(math.dist(start,goal)/.05)):
        grid.declare_free(planner.overlapped(grid.voxel, p, nav.radius+.2, nav.half+.2))
    monitor = guard.Guard(guard.Config("planner", "p14"))
    traj, elapsed = planner.Trajectory([], start), 0
    mode, outcome, changed = "initial", None, False
    events, log, checks = {}, [], []
    occupied = set()
    for ms in range(0, 15000, 100):
        pos = traj.position(elapsed)
        raw = read(pos, ms)
        data, stats = degrade(raw, case["weather"], case["seed"], ms//100)
        grid.integrate({"lidar": data}, study.falling_pose(pos, raw["start_us"]), carve_range=3)
        current = grid.occupied()
        new = current - occupied
        end = ms+100
        now = end/1000
        outage = case["gnssOutageMs"]
        valid = not (outage and outage[0] <= end < outage[1])
        action, reason = monitor.step(now, [guard.Command(now,"p14",source="planner")],
                                      guard.Position(now,"p14",valid=valid,uncertainty_m=0),
                                      guard.Stamp(now,"p14"))
        # Execute the previously committed interval while the sweep is acquired.
        previous, offset = traj, elapsed
        elapsed += .1
        if action == guard.LAND and mode != "land":
            traj, elapsed = planner.braking(traj, elapsed, nav.limits), 0
            mode = "land"
            events.setdefault("decision", end)
        elif mode not in ("hold", "brake", "land"):
            if action in (guard.SLOW, guard.STOP_HOLD):
                traj, elapsed = planner.braking(traj, elapsed, nav.limits), 0
                mode = "brake"
            elif mode == "initial":
                plan = nav.plan(start, goal)
                reason = plan.reason
                if plan.ok:
                    traj, elapsed, mode = plan.trajectory, 0, "go"
                else:
                    mode = "brake"
            elif new:
                # Skip distant hits outside the swept waypoint bounding box.
                nearby = [k for k in new if all(low[j] <= k[j] <= high[j] for j in range(3))]
                stop, plan = nav.replan(traj, elapsed, goal, nearby) if nearby else (None,None)
                if stop is not None:
                    changed = True
                    traj, elapsed, mode = stop, 0, "brake"
                    reason = plan.reason
            if mode in ("land","brake"):
                events.setdefault("decision", end)
        if elapsed >= traj.duration:
            if mode == "brake":
                events.setdefault("stop", end)
                mode = "hold"
            elif mode == "land":
                events.setdefault("stop", end)
                if end >= 7000:
                    outcome = "protective-land"
            elif mode == "go":
                outcome = "replanned-and-completed" if changed else "completed"
        if mode == "hold" and valid and changed:
            plan = nav.plan(traj.end, goal)
            reason = plan.reason
            if plan.ok:
                traj, elapsed, mode = plan.trajectory, 0, "go"
        if mode == "go" and elapsed == 0:
            pad = max(nav.radius, nav.half) + grid.voxel
            low = grid.key(np.min(plan.waypoints, axis=0)-pad)
            high = grid.key(np.max(plan.waypoints, axis=0)+pad)
        log.append(dict(ms=end, pose=previous.position(offset+.1).tolist(), mode=mode,
                        guard=action, reason=reason, weather=stats, new=len(new),
                        cleared=len(occupied-current), occupied=len(current)))
        occupied = current
        check = evaluate(lambda t: previous.position(offset+t), ms, raw, data, pos)
        if evidence and "firstHitM" in evidence:
            log[-1]["firstHitScore"] = grid.cells.get(grid.key(evidence["firstHitM"]))
        log[-1]["clearance"] = check
        checks.append(check)
        if check["sampled_m"] <= 0:
            outcome = "collision"
        if outcome or (mode == "hold" and end >= 7000):
            break
    if evidence and "firstHitM" in evidence:
        evidence["finalScore"] = grid.cells.get(grid.key(evidence["firstHitM"]))
    if not outcome and mode != "hold":
        raise RuntimeError("unfinished trajectory")
    return dict(id=case["id"], outcome=outcome or "safe-stop", events=events, log=log,
                nearest=min(checks, key=lambda x:x["lower_bound_m"]))


def digest(result):
    return hashlib.sha256(json.dumps(result, sort_keys=True, allow_nan=False).encode()).hexdigest()


def run(case, engine, out):
    colliders = clearance.load()
    movers = case["movers"]
    removed = {i for m in movers for i in m["replaces"]}
    world = clearance.World([c for c in colliders if c["id"] not in removed])
    model = study.model(colliders, case["start"], "scan-16")
    model["sensorSuite"]["seed"] = case["seed"]
    events, evidence = {}, {}

    def evaluate(position, ms, raw, data, pos):
        observe(raw, data, pos, ms, movers, events, evidence)
        result = judge(world, movers, position, ms)
        radius, half = planner.inflate(planner.Envelope(), planner.Margins(), .5)
        if result["lower_bound_m"] < math.hypot(radius-.3, half-.15):
            margin = judge(world, movers, position, ms, radius, half)
            if margin["sampled_m"] <= 0:
                evidence.setdefault("firstMarginBreachIntervalMs", [ms, ms+100])
        return result

    with tempfile.TemporaryDirectory(dir=out) as folder:
        def read(pos, ms):
            return scan(engine, model, Path(folder)/"model.json", movers, pos, ms)
        result = replay(case, read, evaluate, evidence)
        if case["id"] == "bus":
            # Independent end-of-path probe across the original parking bay.
            center, yaw = pose(movers[0], 0)
            probe = [center[0]-4*math.sin(yaw), center[1]+4*math.cos(yaw), center[2]]
            for ms in (0, movers[0]["path"][-1]["timeMs"]):
                d = read(probe, ms)
                col = min(range(len(d["azimuths_rad"])), key=lambda i: abs(
                    math.remainder(d["azimuths_rad"][i]-yaw+math.pi/2, math.tau)))
                beam = col*len(d["elevations_rad"])+7
                evidence[f"bayProbe{ms}"] = [d["status"][beam], d["ranges_m"][beam]]
    result["events"] = dict(sorted((events | result["events"]).items(), key=lambda p:p[1]))
    result["evidence"] = evidence
    result["case"] = case
    (out/(case["id"]+".json")).write_text(json.dumps(result, indent=1), encoding="utf8")
    print(case["id"], result["outcome"], result["events"], result["nearest"], flush=True)
    return digest(result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    cases = library.load(clearance.load())
    with ThreadPoolExecutor(3) as pool:
        hashes = list(pool.map(lambda c: run(c,args.engine,args.out), cases))
    print(digest(hashes))
    (args.out/"hashes.json").write_text(json.dumps(dict(zip(
        [c["id"] for c in cases], hashes)), indent=2), encoding="utf8")

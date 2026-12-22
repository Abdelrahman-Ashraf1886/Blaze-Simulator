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
import evade
import guard
import motion
import planner
import study
from occupancy import ReplayMap, VoxelMap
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


def replay(case, read, evaluate, evidence=None, *, predict=False, policy=None):
    policy = policy or ("predict" if predict else "off")
    if policy not in ("off", "predict", "evade"):
        raise ValueError("unknown motion policy")
    evasive = policy == "evade"
    predict = policy != "off"
    halt = evade.brake if evasive else planner.braking
    gap = evade.clearance if evasive else motion.clearance
    tracker = motion.Tracker() if predict else None
    backwards = []
    next_attempt = clear_ticks = 0
    motion_stops = 0
    escape_state = evade.EscapeState() if evasive else None
    grid = ReplayMap(case["start"], case["goal"])
    nav = planner.Planner(grid, z_bounds=(1.2, 2.6))
    start, goal = np.array(case["start"]), np.array(case["goal"])
    heading = goal - start
    heading[2] = 0
    heading = heading / np.linalg.norm(heading) if np.any(heading) else np.array([1., 0., 0.])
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
        hits = grid.integrate({"lidar": data}, study.falling_pose(pos, data["start_us"]), carve_range=3)
        tracks = tracker.update(hits, ms / 1000) if tracker else []
        choice = None
        if evasive:
            escape_state.observe(tracks)
            evade.heights(tracks, hits, data["elevations_rad"])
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
        if predict and not evasive and mode == "go":
            leg_start = 0.
            backwards = []
            for a, b in zip(forward, forward[1:]):
                if leg_start > elapsed:
                    break
                backwards.insert(0, a)
                leg_start += planner.profile([a, b], nav.limits).duration
        if action == guard.LAND and mode != "land":
            traj, elapsed = halt(traj, elapsed, nav.limits), 0
            mode = "land"
            events.setdefault("decision", end)
        elif (evasive and mode in ("go", "hold", "brake", "evade") and valid
              and action == guard.PROCEED):
            choice = evade.decide(nav, tracks, now, traj, elapsed, heading, mode, new,
                                  end < motion.WAIT_MS, escape_state)
        if choice:
            if elapsed >= traj.duration and mode in ("brake", "evade"):
                events.setdefault("stop", end)
            traj, elapsed = choice.path, 0
            mode = "brake" if choice.kind == "brake" else "evade"
            reason = "predicted conflict" if choice.gap > 0 and choice.mapped else "no safe option"
            if mode == "evade":
                events.setdefault("evasion", end)
            if previous.duration > offset + .1:
                motion_stops += 1
                events.setdefault("predictionBrake", end)
            changed = True
            clear_ticks = 0
            events.setdefault("decision", end)
        elif mode not in ("hold", "brake", "land"):
            if action in (guard.SLOW, guard.STOP_HOLD):
                traj, elapsed = halt(traj, elapsed, nav.limits), 0
                mode = "brake"
            elif mode == "initial":
                plan = nav.plan(start, goal)
                reason = plan.reason
                if plan.ok:
                    traj, elapsed, mode = plan.trajectory, 0, "go"
                else:
                    mode = "brake"
            elif mode == "go" and not evasive and motion.conflict(tracks, now, nav, traj, elapsed):
                traj, elapsed, mode = planner.braking(traj, elapsed, nav.limits), 0, "brake"
                clear_ticks = 0
                reason = "predicted conflict"
                changed = True
                motion_stops += 1
                events.setdefault("predictionBrake", end)
            elif mode == "retreat":
                # New occupancy can invalidate the previously checked reverse path.
                stop = planner.braking(traj, elapsed, nav.limits)
                ahead = motion.clearance(tracks, now, nav, traj, elapsed, motion.STOP_LOOKAHEAD)
                if ((new and nav.touched(traj, elapsed, new)) or
                        (ahead <= 0 and motion.clearance(tracks, now, nav, stop,
                                                        minimum=motion.STOP_LOOKAHEAD) > ahead)):
                    traj, elapsed, mode = stop, 0, "brake"
                    reason = "retreat obstructed"
            elif new and mode == "go":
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
            if mode in ("brake", "retreat", "evade"):
                events.setdefault("stop", end)
                mode = "hold"
            elif mode == "land":
                events.setdefault("stop", end)
                if end >= 7000:
                    outcome = "protective-land"
            elif mode == "go":
                outcome = "replanned-and-completed" if changed else "completed"
        # For evade, count clear scans acquired at rest, including after a short turn.
        if (mode == "hold" and valid and changed and action == guard.PROCEED
                and (not evasive or offset >= previous.duration)):
            escape = None
            if not evasive and end < motion.WAIT_MS:
                escape = motion.retreat(nav, tracks, now, traj.end, backwards)
            if escape is not None:
                traj, elapsed, mode = escape, 0, "retreat"
                backwards = []
                events.setdefault("retreat", end)
                reason = "threatened at rest"
            elif not predict or (end < motion.WAIT_MS and end >= next_attempt):
                # Screen the direct route before spending time on a map search.
                direct = planner.profile([traj.end, goal], nav.limits)
                if gap(tracks, now, nav, direct, 0., motion.STOP_LOOKAHEAD) <= 0:
                    clear_ticks = 0
                else:
                    clear_ticks += 1
                if predict and clear_ticks < 3:
                    reason = "waiting for crossing"
                else:
                    plan = nav.plan(traj.end, goal)
                    next_attempt = end + 500
                    reason = plan.reason
                    if plan.ok and gap(tracks, now, nav, plan.trajectory, 0., motion.STOP_LOOKAHEAD) > 0:
                        traj, elapsed, mode = plan.trajectory, 0, "go"
                        if predict:
                            events.setdefault("resume", end)
                    elif plan.ok:
                        reason = "waiting for crossing"
        if mode == "go" and elapsed == 0:
            if predict and not evasive:
                # All trajectory legs start and finish at rest. Only include
                # waypoints behind the current leg when braking starts.
                forward = plan.waypoints
                backwards = []
            pad = max(nav.radius, nav.half) + grid.voxel
            low = grid.key(np.min(plan.waypoints, axis=0)-pad)
            high = grid.key(np.max(plan.waypoints, axis=0)+pad)
        log.append(dict(ms=end, pose=previous.position(offset+.1).tolist(), mode=mode,
                        guard=action, reason=reason, weather=stats, new=len(new),
                        cleared=len(occupied-current), occupied=len(current)))
        if evasive and escape_state.invaded:
            log[-1]["reason"] = "no safe brake, continuing previously checked exit"
        if choice:
            log[-1]["choice"] = dict(kind=choice.kind, gap=choice.gap if tracks else None,
                                     mapped=choice.mapped,
                                     safe=choice.mapped and choice.gap > 0, end=choice.path.end.tolist())
        if predict:
            log[-1]["tracks"] = [dict(time=t.time, center=t.center.tolist(), velocity=t.velocity.tolist(),
                                      error=t.uncertainty, radius=t.radius) for t in tracks]
        occupied = current
        check = evaluate(lambda t: previous.position(offset+t), ms, raw, data, pos)
        if evidence and "firstHitM" in evidence:
            log[-1]["firstHitScore"] = grid.score(grid.key(evidence["firstHitM"]))
        log[-1]["clearance"] = check
        checks.append(check)
        if check["sampled_m"] <= 0:
            outcome = "collision"
        if outcome or (mode == "hold" and end >= motion.WAIT_MS):
            if predict and not outcome:
                events["waitTimeout"] = end
            break
    if evidence and "firstHitM" in evidence:
        evidence["finalScore"] = grid.score(grid.key(evidence["firstHitM"]))
    if not outcome and mode != "hold":
        raise RuntimeError("unfinished trajectory")
    result = dict(id=case["id"], outcome=outcome or "safe-stop", events=events, log=log,
                  nearest=min(checks, key=lambda x:x["lower_bound_m"]))
    if predict:
        result["predictionStops"] = motion_stops
    return result


def digest(result):
    return hashlib.sha256(json.dumps(result, sort_keys=True, allow_nan=False).encode()).hexdigest()


def run(case, engine, out, predict=False, cache=None, *, policy=None):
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
            key = (ms, *pos)
            if cache is not None and key in cache:
                return cache[key]
            data = scan(engine, model, Path(folder)/"model.json", movers, pos, ms)
            if cache is not None:
                cache[key] = data
            return data
        result = replay(case, read, evaluate, evidence, predict=predict, policy=policy)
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
    if predict or policy in ("predict", "evade"):
        result["methodSha256"] = method_hash()
    (out/(case["id"]+".json")).write_text(json.dumps(result, indent=1), encoding="utf8")
    print(case["id"], result["outcome"], result["events"], result["nearest"], flush=True)
    return digest(result)


def method_hash():
    """Bind parameters, model constants and the control code, independent of checkout EOL."""
    files = [Path(module.__file__) for module in (motion, evade, planner, guard, study,
                                                  sys.modules["occupancy"], sys.modules["weather"])]
    files.append(Path(__file__))
    return digest({p.name: p.read_text(encoding="utf8") for p in files})


def compare(engine, out, mode="both", held_out=True):
    out.mkdir(parents=True, exist_ok=True)
    cases = library.load(clearance.load())
    base_count = len(cases)
    if held_out:
        extra = json.loads((HERE/"held_out.json").read_text(encoding="utf8"))
        cases = library.validate(dict(schema="blaze.scenarios/1", scenarios=cases + extra),
                                 clearance.load())
    modes = {"both": ("off", "on"), "all": ("off", "predict", "evade")}.get(mode, (mode,))
    folders = {m: out/m if len(modes) > 1 else out for m in modes}
    for folder in folders.values():
        folder.mkdir(exist_ok=True)
    method = method_hash()
    (out/"method.sha256").write_text(method + "\n", encoding="ascii")

    def pair(case):
        # Share only exact raw queries within this case. Each policy builds its
        # own degraded scan, map, guard, command history and independent score.
        cache = {}
        return {m: run(case, engine, folders[m], cache=cache, policy="predict" if m == "on" else m) for m in modes}

    with ThreadPoolExecutor(3) as pool:
        results = list(pool.map(pair, cases))
    if method_hash() != method:
        raise RuntimeError("method changed during replay")
    hashes = {}
    for m in modes:
        hashes[m] = {c["id"]: h[m] for c, h in zip(cases, results)}
        (folders[m]/"hashes.json").write_text(json.dumps(hashes[m], indent=2), encoding="utf8")
    if len(modes) > 1:
        (out/"hashes.json").write_text(json.dumps(hashes, indent=2), encoding="utf8")
        table = ["| Case | Set | " + " | ".join(modes) + " |", "|---" * (2+len(modes)) + "|"]
        for i, case in enumerate(cases):
            name = case["id"]
            group = "original" if i < base_count else "development"
            outcomes = [json.loads((folders[m]/(name+".json")).read_text(encoding="utf8"))["outcome"]
                        for m in modes]
            table.append("| " + " | ".join([name, group, *outcomes]) + " |")
        (out/"comparison.md").write_text("\n".join(table) + "\n", encoding="utf8")
    print(digest(hashes), flush=True)
    return hashes


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--motion", choices=("off", "on", "both", "predict", "evade", "all"), default="both")
    parser.add_argument("--original-only", action="store_true")
    args = parser.parse_args()
    compare(args.engine, args.out, args.motion, not args.original_only)

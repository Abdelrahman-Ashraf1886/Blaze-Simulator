"""T12.3 offline study: record engine scans at declared poses, map them, plan, judge with clearance.py.

The drone falls freely while recording, so each column uses the free-fall pose. No VIO, no flight.
"""
import argparse
import csv
import json
import math
import subprocess
import sys
import tempfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

import clearance
import planner
from occupancy import VoxelMap

ROOT = Path(__file__).resolve().parents[3]
WING = "alm-Engineering_Exhibits-448"
PROFILES = ("reference-36", "scan-16")
# "single" is the plan's station height; "stack" adds declared-pose scans above and below it.
# "stack-both-sides" ASSUMES a sensor was also at the goal, at the same heights, and so declares the
# space it filled there free, as at the start. Nothing here shows how a drone would get there.
STACK = [1.49, 1.79, 2.09, 2.39]
HEIGHTS = {"single": [1.79], "stack": STACK, "stack-both-sides": STACK}
GRAVITY = 9.81


def stations():
    with open(ROOT / "scripts/alamein/viewer/Engineering_route.csv", newline="") as f:
        return {r["point"]: (float(r["east_m"]), float(r["north_m"]), float(r["yaw_rad"]))
                for r in csv.DictReader(f)}


def model(colliders, position, profile):
    fixture = json.loads((ROOT / "scripts/release/fixtures/self-check.json").read_text(encoding="utf8"))
    vehicle = fixture["vehicleLoad"]
    vehicle.pop("type")
    start = fixture["flight"]["requests"][0]
    for key in ("type", "controller", "sensors", "sampleEverySteps"):
        start.pop(key)
    obstacles = []
    for c in colliders:
        half = c.get("yaw", 0.0) / 2
        shape = (dict(halfExtents=[v / 2 for v in c["size"]]) if c["type"] == "box"
                 else dict(radius=c["radius"], height=c["height"]))
        obstacles.append(dict(id=c["id"], type=c["type"], center=c["center"],
                              quaternion=[0, 0, math.sin(half), math.cos(half)],
                              friction=.65, restitution=.05, **shape))
    start.update(environment=dict(ground=dict(friction=.65, restitution=.05), obstacles=obstacles),
                 startPositionM=list(position))
    return dict(vehicleLoad=vehicle, flightStart=start, motorChannels=[1, 2, 3, 4], twinWorldId="alamein",
                sensorSuite=dict(mode="ideal", seed=42), lidar=dict(profile=profile))


def record(engine, colliders, streams, station, profile, position):
    """Returns the first scan row. Reuses a recording already in streams."""
    name = f"{station}-{profile}-{position[2]:.2f}"
    stream = streams / f"{name}.ndjson"
    if not stream.exists():
        path = streams / f"{name}.model.json"
        data = model(colliders, position, profile)
        path.write_text(json.dumps(data), encoding="utf8")
        out = subprocess.run([str(engine), "--autopilot", "sensor-stream", "101", str(path)],
                             capture_output=True, text=True, timeout=60)
        if out.returncode:
            raise SystemExit(out.stderr)
        stream.write_text("\n".join(l for l in out.stdout.splitlines() if l.startswith('{"lidar"')),
                          encoding="utf8")
    return json.loads(stream.read_text(encoding="utf8").splitlines()[0])


def falling_pose(position, start_us):
    """The engine starts the body with identity attitude (sensor faces map +x), whatever the route yaw."""
    q = (0.0, 0.0, 0.0, 1.0)

    def pose(time_us):
        t = (time_us - start_us) / 1e6
        return (position[0], position[1], position[2] - GRAVITY * t * t / 2), q

    return pose


def cases(st, world):
    at = {k: np.array([e, n, 1.79]) for k, (e, n, _) in st.items()}
    # Across the wing: a point on its other side, set in the wing's own frame (metres across, along).
    i = world.ids.index(WING)
    c, s = world.cos[i], world.sin[i]
    across, along = 1.6, -4.0
    beyond = np.array([world.center[i, 0] + c * across - s * along,
                       world.center[i, 1] + s * across + c * along, 1.79])
    back = at["Hall"] - beyond
    back[2] = 0
    back /= np.linalg.norm(back)
    yaw = st["Door"][2]
    ahead = np.array([math.cos(yaw), math.sin(yaw), 0])
    return {
        "wing": (["Hall"], at["Hall"], beyond),
        "hall-away-from-wing": (["Hall"], at["Hall"], at["Hall"] + 1.5 * back),
        "door": (["Landing", "Door"], at["Landing"], at["Door"] + 1.0 * ahead),
    }


def run_case(name, grid, start, goal, world, wing, unknown_blocked, declared):
    env, margins, limits = planner.Envelope(), planner.Margins(), planner.Limits()
    plan = planner.Planner(grid, env, margins, limits, unknown_blocked,
                           z_bounds=(1.2, 2.6))
    # Declared assumption: the space the drone already fills, plus two voxels, is free.
    for point in declared:
        grid.declare_free(planner.overlapped(grid.voxel, point, plan.radius + 0.2, plan.half + 0.2))
    result = plan.plan(start, goal)
    states = [s > 0 for s in grid.cells.values()]
    out = dict(case=name, unknown="blocked" if unknown_blocked else "treated-free (diagnostic)",
               voxels_occupied=sum(states), voxels_free=len(states) - sum(states),
               wing_voxels_seen=sum(1 for k in grid.occupied()
                                    if wing.signed((np.array(k) + 0.5) * grid.voxel, 0, 0)[0] < grid.voxel),
               path=result.ok, reason=result.reason)
    if result.ok:
        traj = result.trajectory
        judged = world.minimum(traj.position, traj.duration, limits.speed, env.radius, env.half_height)
        only = wing.minimum(traj.position, traj.duration, limits.speed,
                                                   env.radius, env.half_height)
        out.update(length_m=round(sum(math.dist(a, b) for a, b in
                                      zip(result.waypoints, result.waypoints[1:])), 3),
                   duration_s=round(traj.duration, 2),
                   min_clearance_m=round(judged["lower_bound_m"], 3), nearest=judged["collider"],
                   wing_clearance_m=round(only["lower_bound_m"], 3),
                   enters_wing=only["lower_bound_m"] < 0)
    return out


def run_job(job):
    """One map, judged with unknown blocked and treated free. Runs in a worker process."""
    name, profile, survey, start, goal, recorded = job
    colliders = clearance.load()
    world = clearance.World(colliders)
    wing = clearance.World([c for c in colliders if c["id"] == WING])
    grid = VoxelMap()
    for path, position in recorded:
        row = json.loads(Path(path).read_text(encoding="utf8").splitlines()[0])
        grid.integrate(row, falling_pose(position, row["lidar"]["start_us"]), carve_range=8.0)
    declared = [start, goal] if survey == "stack-both-sides" else [start]
    return [dict(profile=profile, survey=survey, **run_case(
        name, grid, start, goal, world, wing, blocked, declared)) for blocked in (True, False)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    default = ROOT / "simulation-engine/target/app" / ("drone-engine.exe" if sys.platform == "win32"
                                                       else "drone-engine")
    parser.add_argument("--engine", type=Path, default=default)
    parser.add_argument("--out", type=Path, default=Path(tempfile.gettempdir()) / "blaze-nav-study",
                        help="Folder for report.json, report.csv and the recorded streams")
    args = parser.parse_args()
    streams = args.out / "streams"
    streams.mkdir(parents=True, exist_ok=True)
    colliders = clearance.load()
    world = clearance.World(colliders)
    st = stations()

    def scan(station, profile, z, xy=None):
        """Records if needed. Returns the stream row, its path and its declared position."""
        position = (*(st[station][:2] if xy is None else xy), z)
        row = record(args.engine, colliders, streams, station, profile, position)
        return row, str(streams / f"{station}-{profile}-{position[2]:.2f}.ndjson"), position

    recordings = []
    for station in st:
        for profile in PROFILES:
            row = scan(station, profile, 1.79)[0]
            d = row["lidar"]
            hits = [r for r in d["ranges_m"] if r is not None]
            recordings.append(dict(station=station, profile=profile, beams=len(d["status"]),
                                   **{s: d["status"].count(s) for s in "HNUC"},
                                   shortest_m=round(min(hits), 3) if hits else None))
    jobs, straight = [], {}
    for name, (where, start, goal) in cases(st, world).items():
        line = planner.profile([start, goal], planner.Limits())
        assert world.signed(goal, 0.48, 0.36).min() > 0, f"{name}: goal is not clear"
        judged = world.minimum(line.position, line.duration, planner.Limits().speed, 0.30, 0.15)
        straight[name] = dict(start=start.round(3).tolist(), goal=goal.round(3).tolist(),
                              straight_line_clearance_m=round(judged["lower_bound_m"], 3),
                              nearest=judged["collider"])
        for profile in PROFILES:
            for survey, heights in HEIGHTS.items():
                recorded = [scan(s, profile, z)[1:] for s in where for z in heights]
                if survey == "stack-both-sides":
                    for z in heights:
                        assert world.signed((*goal[:2], z), 0.05, 0.05).min() > 0, f"{name}: scan inside a solid"
                        recorded.append(scan(f"goal-{name}", profile, z, goal[:2].tolist())[1:])
                jobs.append((name, profile, survey, start, goal, recorded))
    results = []
    with ProcessPoolExecutor(max_workers=4) as pool:
        for rows in pool.map(run_job, jobs):  # map keeps the job order
            for row in rows:
                results.append(row)
                print(json.dumps(row), flush=True)
    report = dict(pose="declared pose (free fall during recording)", goals=straight,
                  recordings=recordings, results=results)
    (args.out / "report.json").write_text(json.dumps(report, indent=1), encoding="utf8")
    columns = list(dict.fromkeys(k for r in results for k in r))
    with open(args.out / "report.csv", "w", newline="", encoding="utf8") as f:
        writer = csv.DictWriter(f, columns)
        writer.writeheader()
        writer.writerows(results)
    print(json.dumps(straight))
    print(args.out)


if __name__ == "__main__":
    main()

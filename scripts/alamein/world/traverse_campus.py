"""P13.3–5. Fly one continuous desktop session, then challenge the fence separately."""

import argparse
import csv
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile

from campus import create, field
from campus_mesh import ROOT, geometry_hash, Scene, digest, load_revision, local, pose

sys.path.insert(0, str(ROOT))
from scripts.alamein.baseline.baseline import ROUTES, check, check_shape, corridor
from scripts.alamein.release.headless_bench import DEFAULT_ENGINE, build_models, scene

FIXTURE = ROOT / "scripts/release/fixtures/self-check.json"
SPAWN = (437.76407, 99.96612, 0.02)  # src/domain/twin-worlds.ts
SAMPLE = 10  # millisecond physics steps
BATCH = 50
RADIUS = 0.44  # orientation-independent motor, propeller and clearance envelope
FENCE = (1193, 1194, 1195, 1196, 1197, 1199)
ESTIMATE = (
    (-40.11, 247),
    (-40.11, 242.86),
    (-40.11, 237),
    (-40.11, 229),
    (-40.11, 222),
    (-40.11, 208.43),
    (-58.99, 208.43),
)


def portal(rows, path=None):
    labels = ROUTES["Portal"][1].split()
    if path:
        data = path.read_text(encoding="utf-8-sig")
    else:
        # Reconstruct the centre of the Medical_2 opening and the turn into A2.
        data = "point,east_m,north_m,floor_z_m,yaw_rad\n" + "".join(
            f"{label},{x},{y},{z},0\n"
            for label, (x, y, z) in zip(labels, (pose((*p, 0.98)) for p in ESTIMATE), strict=True)
        )
    report = corridor("Portal", data, [check_shape(r) for r in rows])
    report.update(
        source="supplied CSV" if path else "estimated from V8 colliders",
        sha256=hashlib.sha256(data.encode()).hexdigest(),
    )
    targets = []
    for name, east, north, floor, _ in list(csv.reader(data.splitlines()))[1:]:
        x, y, z = local(tuple(map(float, (east, north, floor))))
        check(abs(z - 0.98) < 0.02, f"Unexpected medical floor at {name}")
        if name == "Banner":
            check(abs(x + 40.11) < 4 and abs(y - 242.86) < 3, "Route misses Medical_2 portal")
        targets.append((name, (x, y, z + 1.52), 2.1))
    report["landingFloorM"] = targets[0][1][2] - 1.52
    return report, targets


def route(points):
    x, y, _ = local(SPAWN)
    return [
        ("Takeoff", (x, y, 2.3), 2.1),
        ("Engineering", (0, 2, 2.3), 2.1),
        ("Clear canopy", (0, -8, 2.3), 2.1),
        ("East road", (34, -8, 14), 8),
        ("Medical perimeter", (34, 261, 14), 8),
        ("Approach", (-40.11, 261, 14), 8),
        ("Medical steps", (-40.11, 261, 2.5), 2.1),
        *points,
        *(("Exit " + name, p, v) for name, p, v in reversed(points[:-1])),
        ("Apron", (-40.11, 260, 2.5), 2.1),
        ("Outside gate", (-42.99, 275, 1.5), 2.1),
        ("Inside gate", (-42.99, 290, 1.5), 2.1),
        ("Pitch", (-26.99, 295, 1.5), 2.1),
        ("Clear net", (-26.99, 295, 10), 2.1),
        ("Return road", (42, 260, 14), 8),
        ("Return turn", (42, y, 14), 8),
        ("Home", (x, y, 4), 8),
        ("Touchdown", (x, y, -0.1), 2.1),
    ]


def command(state, target, speed):
    """Simulation-only 20 Hz feedback on truth. Ask the engine to tilt and climb."""
    x, y, z = state["comM"]
    vx, vy, _ = state["linearVelocityMps"]
    tx, ty, tz = target
    gain = min(0.85, speed / max(0.01, math.hypot(tx - x, ty - y)))
    ax, ay = 1.9 * ((tx - x) * gain - vx), 1.9 * ((ty - y) * gain - vy)
    a = max(1e-10, math.hypot(ax, ay))
    half = math.atan(min(a, 3.4) / 9.81) / 2
    h = math.sin(half) / a
    return dict(altitudeM=z + max(-1.2, min(tz - z, 1.2)), attitude=[-ay * h, ax * h, 0.0, math.cos(half)])


class Session:
    def __init__(self, process):
        self.process = process
        self.seq = 0

    def request(self, packet):
        self.seq += 1
        self.process.stdin.write(json.dumps(dict(packet, id=self.seq)) + "\n")
        self.process.stdin.flush()
        reply = json.loads(self.process.stdout.readline())
        check(reply["id"] == self.seq and reply["ok"], f"Engine rejected {self.seq} {reply.get('error')}")
        return reply["result"]

    def start(self, environment, position, *, sample_every=SAMPLE):
        result = self.request(
            dict(
                type="flight.session.start",
                environment=environment,
                startPositionM=position,
                sampleEverySteps=sample_every,
                airDensityKgM3=1.225,
                cutoff=dict(type="chargeMah", value=1000),
            )
        )
        self.tick = 0
        self.state = result["diagnostic"]["state"]
        check(
            result["dtS"] == 0.001
            and self.state["steps"] == 0
            and self.state["timeS"] == 0
            and math.dist(self.state["comM"], position) < 0.0001,
            "Invalid start",
        )
        return result

    def step(self, target, speed):
        result = self.request(
            dict(type="flight.session.step", steps=BATCH, setpoint=command(self.state, target, speed))
        )
        self.tick += BATCH
        self.state = result["diagnostic"]["state"]
        check(
            result["stepsRun"] == BATCH
            and result["endReason"] is None
            and self.state["steps"] == self.tick
            and abs(self.state["timeS"] - self.tick / 1000) < 1e-8
            and result["contactsDropped"] == 0,
            f"Clock, contact or early-stop failure at {self.tick}",
        )
        return result

    def end(self):
        check(self.request(dict(type="flight.session.end"))["ended"], "Session did not close")


def clearance(point, shape):
    _, x, y, bottom, top, reach, half, c, s = shape
    dx, dy, z = point[0] - x, point[1] - y, point[2]
    vertical = max(bottom - z, z - top, 0)
    if half is None:
        return math.hypot(max(0, math.hypot(dx, dy) - reach), vertical)
    return math.hypot(
        max(0, abs(dx * c + dy * s) - half[0]), max(0, abs(dy * c - dx * s) - half[1]), vertical
    )


def sweep_grid(rows):
    """Index any shape that can approach within 2 m of a point in each 5 m cell."""
    cells = {}
    for r in rows:
        shape = check_shape(r)
        _, x, y, _, _, radius, half, c, s = shape
        rx = abs(c) * half[0] + abs(s) * half[1] if half else radius
        ry = abs(s) * half[0] + abs(c) * half[1] if half else radius
        for i in range(math.floor((x - rx - 2) / 5), math.floor((x + rx + 2) / 5) + 1):
            for j in range(math.floor((y - ry - 2) / 5), math.floor((y + ry + 2) / 5) + 1):
                cells.setdefault((i, j), []).append(shape)
    return cells


class Trace:
    def __init__(self, rows, initial):
        self.grid = sweep_grid(rows)
        self.tick, self.distance, self.jump, self.tilt = -SAMPLE, 0.0, 0.0, 0.0
        self.margin = 2.0
        self.sweeps = []
        names = ["time", "step"] + [
            f"state.{field}.{axis}"
            for field, axes in (("com", "xyz"), ("velocity", "xyz"), ("quaternion", "xyzw"))
            for axis in axes
        ]
        self.columns = [initial["channels"].index(n) for n in names]
        self.observe(initial, "Takeoff", 0)

    def observe(self, result, leg, end):
        batch = [] if self.tick < 0 else [local(self.point)]
        samples = result["samples"]
        for tick, row in zip(samples["steps"], samples["rows"], strict=True):
            t, step, x, y, z, u, v, w, qx, qy, qz, qw = [row[i] for i in self.columns]
            check(tick == step == self.tick + SAMPLE and abs(t - tick / 1000) < 1e-8, "Sample clock gap")
            self.tick = tick
            p, vel = (x, y, z), (u, v, w)
            check(z >= 0.018 and math.hypot(*vel) < 10, f"Ground or speed violation at {tick}")
            check(abs(math.hypot(qx, qy, qz, qw) - 1) < 1e-6, "Invalid orientation")
            self.tilt = max(self.tilt, math.degrees(2 * math.asin(min(1.0, math.hypot(qx, qy)))))
            if tick:
                distance = math.dist(p, self.point)
                predicted = [a + (b + c) * SAMPLE / 2000 for a, b, c in zip(self.point, self.velocity, vel)]
                check(distance <= 0.10 and math.dist(predicted, p) <= 0.002, f"Position jump at {tick}")
                self.distance += distance
                self.jump = max(self.jump, distance)
                candidates = self.grid.get((math.floor(x / 5), math.floor(y / 5)), ())
                gap = min((clearance(p, shape) for shape in candidates), default=2.0)
                if leg not in ("Takeoff", "Touchdown"):
                    gap = min(gap, z)
                # Distance to a solid is 1-Lipschitz. Reserve the full chord
                # length as well as the sphere around every possible tilt.
                self.margin = min(self.margin, min(gap, 2.0) - RADIUS - distance)
                check(self.margin > 0, f"Vehicle envelope obstructed on {leg} at {tick}")
            self.point, self.velocity = p, vel
            batch.append(local(p))
        check(batch, "Missing samples")
        if min(p[2] for p in batch) > 0.6:
            self.sweeps.append(tuple((min(axis) - RADIUS, max(axis) + RADIUS) for axis in zip(*batch)))
        check(
            self.tick == end and math.dist(self.point, result["diagnostic"]["state"]["comM"]) < 1e-6,
            "Missing or inconsistent batch endpoint",
        )


def visual_check(sweeps, meshes):
    """Reject even a face-bound intersection with an airborne 50 ms swept box."""
    check(sweeps, "Missing airborne samples")
    low_path = min(s[2][0] for s in sweeps)
    high_path = max(s[2][1] for s in sweeps)
    cells = {}
    for bounds in sweeps:
        for x in range(math.floor(bounds[0][0] / 5), math.floor(bounds[0][1] / 5) + 1):
            for y in range(math.floor(bounds[1][0] / 5), math.floor(bounds[1][1] / 5) + 1):
                cells.setdefault((x, y), []).append(bounds)
    for key, mesh in meshes.items():
        for face in mesh.faces:
            xs, ys, zs = zip(*(mesh.points[i] for i in face))
            low, high = min(zs), max(zs)
            if high < low_path or low > high_path:
                continue
            left, right, front, back = min(xs), max(xs), min(ys), max(ys)
            for x in range(math.floor(left / 5), math.floor(right / 5) + 1):
                for y in range(math.floor(front / 5), math.floor(back / 5) + 1):
                    for (x0, x1), (y0, y1), (z0, z1) in cells.get((x, y), ()):
                        if (
                            x0 <= right
                            and x1 >= left
                            and y0 <= back
                            and y1 >= front
                            and z0 <= high
                            and z1 >= low
                        ):
                            raise ValueError(f"Visual obstruction in {key} near {x0:.2f}, {y0:.2f}, {z0:.2f}")


def fly(session, env, rows, targets, meshes):
    trace = Trace(rows, session.start(env, SPAWN))
    passed, touchdown = [], False
    for label, point, speed in route(targets):
        target = pose(point)
        for _ in range(1600):
            r = session.step(target, speed)
            trace.observe(r, label, session.tick)
            for c in r["contacts"]:
                check(
                    c["with"] == "ground" and (session.tick <= 250 or label == "Touchdown"),
                    f"Unexpected {c['with']} during {label} at {session.tick}",
                )
                touchdown |= label == "Touchdown"
            if label == "Touchdown":
                if touchdown and math.dist(trace.point, SPAWN) < 0.05 and math.hypot(*trace.velocity) < 0.02:
                    break
            elif math.dist(trace.point, target) < 0.18 and math.hypot(*trace.velocity) < 0.32:
                break
        else:
            raise ValueError(f"Waypoint timeout at {label}")
        passed.append([label, session.tick, *[round(v, 3) for v in local(trace.point)]])
    session.end()
    visual_check(trace.sweeps, meshes)
    return dict(
        waypoints=passed,
        steps=session.tick,
        distanceM=round(trace.distance, 3),
        visualSweeps=len(trace.sweeps),
        maxSampleDisplacementM=round(trace.jump, 5),
        maxTiltDeg=round(trace.tilt, 3),
        envelopeRadiusM=RADIUS,
        minSweptMarginM=round(trace.margin, 4),
        touchdownErrorM=round(math.dist(trace.point, SPAWN), 5),
        obstacleContacts=0,
        stateHash=r["stateHash"],
    )


def scan_fence(engine, model, origin, direction, expected):
    model["flightStart"]["startPositionM"] = origin
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "model.json"
        path.write_text(json.dumps(model), encoding="utf-8")
        stream = subprocess.run(
            [engine, "--autopilot", "sensor-stream", "1", path], capture_output=True, check=True, timeout=20
        )
    (scan,) = (row["lidar"] for row in map(json.loads, stream.stdout.splitlines()) if "lidar" in row)
    check(scan["profile"] == "reference-36" and scan["start_us"] == 0, "Wrong scan")
    # Project the nearest beam onto the normal of the actual V8 panel.
    cosines = [math.cos(a) * direction[0] + math.sin(a) * direction[1] for a in scan["azimuths_rad"]]
    i = cosines.index(max(cosines))
    distance = scan["ranges_m"][i]
    check(distance is not None and abs(distance * cosines[i] - expected) < 0.005, "Fence scan mismatch")
    return round(distance, 5)


def net_geometry(rows, meshes):
    """Measure projected openings from the authored rectangular strands.

    Each horizontal strand runs the full width and each vertical one the
    full height. Clip their spans to the panel. Their overlaps therefore
    count exactly once in the projected solid area.
    """

    def open_length(intervals, limit):
        start, total = -limit, 0.0
        for lo, hi in sorted(intervals):
            total += max(0, min(hi, limit) - max(start, lo))
            start = max(start, hi)
        check(0 < total < limit * 2, "Missing strands or opaque net")
        return 2 * limit - total

    net = {}
    geometry = Scene()
    for i in FENCE:
        panel = rows[i]
        w, d, h = panel["size"]
        radius, height = max(w, d) / 2, h / 2
        yaw = panel["yaw"] + (math.pi / 2 if d > w else 0.0)
        before = len(geometry.part("F_Netting").mesh.points)
        field(geometry, i)
        mesh = geometry.meshes["F_Netting"]
        pts = [local(pose(p), panel["center"], yaw) for p in mesh.points[before:]]
        check(len(pts) % 8 == 0, "Expected wire boxes")
        horizontal, vertical = [], []
        for k in range(0, len(pts), 8):
            xs, ys, zs = zip(*pts[k : k + 8])
            check(max(map(abs, ys)) <= min(w, d) / 2, "Net outside collision plane")
            if min(zs) <= -height + 1e-6 and max(zs) >= height - 1e-6:
                vertical.append((min(xs), max(xs)))
            else:
                check(min(xs) <= -radius + 1e-6 and max(xs) >= radius - 1e-6, "Short net strand")
                horizontal.append((min(zs), max(zs)))
        area = open_length(vertical, radius) * open_length(horizontal, height)
        net[panel["id"]] = dict(projectedOpenFraction=round(area / (4 * radius * height), 5))
    check(
        geometry.meshes["F_Netting"].points == meshes["F_Netting"].points,
        "Net in scene differs from the inspected panels",
    )
    check(
        {"turf", "grass"} <= set(meshes["F_Pitch"].finishes) and "lawn" in meshes["Landscaping"].finishes,
        "Pitch and lawn materials missing",
    )
    return net


def fence(engine, session, env, rows, ids):
    model = build_models()["ring"]
    model["flightStart"]["environment"] = env
    centre = pose((-26.99, 294.19, 0))
    probes = []
    for i in FENCE:
        panel = rows[i]
        w, d, _ = panel["size"]
        x, y, z = panel["center"]
        angle = panel["yaw"] + (math.pi / 2 if w > d else 0.0)
        nx, ny = math.cos(angle), math.sin(angle)
        if (centre[0] - x) * nx + (centre[1] - y) * ny < 0:
            nx, ny = -nx, -ny
        for sign, side in ((1, "inside"), (-1, "outside")):
            direction = (-sign * nx, -sign * ny)
            origin = (x - 1.3 * direction[0], y - 1.3 * direction[1], z)
            goal = (x + direction[0], y + direction[1], z)
            distance = scan_fence(engine, model, origin, direction, 1.3 - min(w, d) / 2)
            initial = session.start(env, origin)
            ix, iy = [initial["channels"].index("state.com." + a) for a in "xy"]
            hit = None
            for _ in range(70):
                r = session.step(goal, 1.5)
                for c in r["contacts"]:
                    check(c["with"] == "obstacle:" + ids[i], f"Wrong fence contact {c['with']}")
                    hit = hit or session.tick
                for row in r["samples"]["rows"]:
                    check((row[ix] - x) * direction[0] + (row[iy] - y) * direction[1] < 0, "Crossed fence")
                if hit and session.tick >= hit + 150:
                    break
            check(hit, f"No contact at {panel['id']} {side}")
            session.end()
            probes.append([panel["id"], side, distance, hit])
    return probes


def run(engine, portal_path=None):
    rows, ids = load_revision()
    env = scene([dict(r, id=i) for r, i in zip(rows, ids, strict=True)])
    report, targets = portal(rows, portal_path)
    vehicle = json.loads(FIXTURE.read_text())["vehicleLoad"]
    check(
        max(math.hypot(*m["position"]) for m in vehicle["vehicle"]["motors"]) + 0.20 <= RADIUS,
        "Review vehicle envelope",
    )
    meshes = create().meshes
    net = net_geometry(rows, meshes)
    with subprocess.Popen([engine], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as process:
        session = Session(process)
        session.request(vehicle)
        flight = fly(session, env, rows, targets, meshes)
        probes = fence(engine, session, env, rows, ids)
    return dict(
        schema="blaze.alamein.desktop-traversal/1",
        geometrySHA256=geometry_hash(),
        vehicleFixtureSHA256=digest(FIXTURE),
        obstacles=len(rows),
        portal=report,
        flight=flight,
        fence=probes,
        net=net,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=DEFAULT_ENGINE)
    parser.add_argument("--portal", type=Path, help="Optional V8 Checks/Portal_route.csv")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    text = json.dumps(run(args.engine, args.portal), indent=2, allow_nan=False) + "\n"
    if args.out:
        args.out.write_text(text, encoding="utf-8")
    else:
        print(text, end="")

"""P11.2–3. Probe exported Engineering triangles and the real desktop physics sidecar.

Blender -b --factory-startup --python-exit-code 1 -P scripts/alamein/world/engineering_probes.py -- --out REPORT.json
"""

import argparse
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from campus_mesh import ANGLE, geometry_hash, digest, load_revision, local, pose
from traverse_campus import BATCH, FIXTURE, Session, DEFAULT_ENGINE, build_models, scene, check
from verify_campus import DEFAULT, check as verify

LIMIT = 0.02
APPROACH_LIMIT = 0.8


def rays(rows):
    """(local origin, native scanner azimuth in degrees or down, segment length, expected V8 row)."""

    def aircraft(x, y, z):
        fuselage = rows[447]
        a, b, _ = local(pose((x, y, 0), fuselage["center"], fuselage["yaw"]))
        return a, b, z

    wing = rows[448]
    below_target = 448 if abs(1.19 - wing["center"][2]) <= wing["size"][2] / 2 else None
    return {
        "doorCentre": ((0, -1.3, 2.19), 150, 3.0, None),
        "leftGlass": ((-1.99, -1.3, 2.19), 150, 2.0, 329),
        "rightGlass": ((1.99, -1.3, 2.19), 150, 2.0, 334),
        "frame": ((1.03, -1.3, 2.19), 150, 2.0, 334),
        "doorLeft": ((0, -0.093, 2.19), 240, 1.5, 329),
        "doorRight": ((0, -0.127, 2.19), 60, 1.5, 334),
        "entryPier": ((5.71, -5.7, 2.19), 150, 3.0, 331),
        "hallGlass": ((-14, 29.32, 2.19), 240, 2.1, 417),
        "column": ((-6.5, 18.55, 2.19), 150, 2.6, 423),
        "columnLeft": ((-9.25, 20.58, 2.19), 240, 3.0, 422),
        "columnRight": ((-9.25, 20.58, 2.19), 60, 3.0, 423),
        "passageLeft": ((-6.1, 14.17, 2.19), 240, 3.0, 432),
        "passageRight": ((-6.1, 14.17, 2.19), 60, 4.0, 430),
        "floor": ((0.45, 1.25, 2.19), None, 2.0, 346),
        "wingLeadingEdge": (aircraft(2.0, 2.0, 1.46), 280, 2.0, 448),
        "wingUpperSurface": (aircraft(0.0, 2.0, 2.65), None, 1.6, 448),
        "belowWing": (aircraft(2.0, 2.0, 1.19), 280, 2.0, below_target),
    }


def direction(azimuth):
    if azimuth is None:
        return 0.0, 0.0, -1.0
    angle = math.radians(azimuth) - ANGLE
    return math.cos(angle), math.sin(angle), 0.0


def fbx_trees(folder, manifest):
    import bpy
    from mathutils.bvhtree import BVHTree

    bpy.ops.wm.read_factory_settings(use_empty=True)
    trees = {}
    for asset in manifest["assets"]:
        key = asset["name"]
        if not key.startswith("B1_"):
            continue
        status = bpy.ops.import_scene.fbx(filepath=str(folder / (key + ".fbx")), use_image_search=False)
        check(status == {"FINISHED"}, "Cannot open " + key)
        (obj,) = bpy.context.selected_objects
        mesh = obj.data
        pivot = local(asset["enu"])
        points = [tuple(a + b for a, b in zip(pivot, obj.matrix_world @ v.co)) for v in mesh.vertices]
        faces = [p.vertices[:] for p in mesh.polygons]
        check(
            len(faces) == asset["triangles"] and all(len(f) == 3 for f in faces), "Triangle mismatch " + key
        )
        trees[key] = BVHTree.FromPolygons(points, faces, all_triangles=True)
    return trees


def visual(trees, origin, azimuth, limit):
    hits = []
    for name, tree in trees.items():
        _, _, _, distance = tree.ray_cast(origin, direction(azimuth), limit)
        if distance is not None:
            hits.append((distance, name))
    return min(hits, default=(None, None))


def measure(engine, model, point, azimuth, path):
    model["flightStart"]["startPositionM"] = pose(point)
    path.write_text(json.dumps(model), encoding="utf-8")
    stream = subprocess.run(
        [engine, "--autopilot", "sensor-stream", "50" if azimuth is None else "1", path],
        check=True,
        capture_output=True,
        text=True,
        timeout=20,
    )
    events = [json.loads(line) for line in stream.stdout.splitlines()]
    if azimuth is None:
        (event,) = (e["event"] for e in events if e.get("event", {}).get("sensor") == "range")
        check(event["sample_ms"] == 40 and event["distance_m"] is not None, "Invalid downward range sample")
        return event["distance_m"]
    (scan,) = (e["lidar"] for e in events if "lidar" in e)
    i = azimuth // 10
    check(
        scan["profile"] == "reference-36"
        and scan["start_us"] == 0
        and scan["column_offset_us"][i] == 0
        and scan["elevations_rad"] == [0.0]
        and abs(scan["azimuths_rad"][i] - math.radians(azimuth)) < 1e-9
        and scan["mount"]["position_m"] == [0.0, 0.0, 0.0]
        and scan["mount"]["sensor_to_flu_xyzw"] == [0.0, 0.0, 0.0, 1.0],
        "Invalid zero-time beam",
    )
    check(scan["status"][i] == "H", "A missing or unreadable return cannot establish clearance")
    return scan["ranges_m"][i]


def compare(physical, rendered):
    for value in (physical, rendered):
        if value is not None:
            check(math.isfinite(value) and value >= 0, "Invalid reading")
    if physical is None or rendered is None:
        return dict(errorM=None, status="open" if physical is rendered else "occupancy mismatch")
    error = abs(physical - rendered)
    return dict(errorM=round(error, 6), status="within" if error <= LIMIT + 1e-12 else "outside")


def measurements(engine, env, trees, probes):
    model = build_models()["ring"]
    model["sensorSuite"]["mode"] = "ideal"
    out = {}
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / "probe.json"
        for name, (origin, azimuth, limit, expected) in probes.items():
            model["flightStart"]["environment"] = env
            reading = measure(engine, model, origin, azimuth, path)
            if azimuth is None:
                # The first range sample comes after 40 ms of free fall. Remove its
                # drop and mount offset by repeating above only the z=0 ground plane.
                model["flightStart"]["environment"] = scene([])
                reference = measure(engine, model, origin, None, path)
                reading = origin[2] - (reference - reading)
            check(
                0 < reading <= limit if expected is not None else math.isfinite(reading) and reading > limit,
                f"Unexpected physical hit or miss on {name} at {reading}",
            )
            physical = reading if reading <= limit else None
            rendered, group = visual(trees, origin, azimuth, limit)
            out[name] = dict(
                originM=[round(p, 6) for p in origin],
                azimuthDeg=azimuth,
                lengthM=limit,
                expectedRow=expected,
                physicalM=None if physical is None else round(physical, 6),
                visualM=None if rendered is None else round(rendered, 6),
                mesh=group,
                **compare(physical, rendered),
            )
    return out


def dimensions(data):
    def value(k, side, axis):
        row = data[k]
        return row["originM"][axis] + direction(row["azimuthDeg"])[axis] * row[side]

    def quantity(fn):
        physical, rendered = [fn(s) for s in ("physicalM", "visualM")]
        return dict(physicalM=round(physical, 6), visualM=round(rendered, 6), **compare(physical, rendered))

    result = {}
    for key in ("door", "column", "passage"):
        if any(data[key + k]["visualM"] is None for k in ("Left", "Right")):
            result[key + "Width"] = dict(status="occupancy mismatch")
        else:
            result[key + "Width"] = quantity(lambda s: value(key + "Right", s, 0) - value(key + "Left", s, 0))
    for key in ("floor", "wingUpperSurface"):
        result[key + "Height"] = (
            quantity(lambda s: value(key, s, 2))
            if data[key]["visualM"] is not None
            else dict(status="occupancy mismatch")
        )
    result["columnGap"] = result.pop("columnWidth")
    return result


def contacts(engine, env, ids, probes, data):
    out = {}
    with subprocess.Popen([engine], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as process:
        session = Session(process)
        session.request(json.loads(FIXTURE.read_text())["vehicleLoad"])
        for key in (
            "doorCentre",
            "leftGlass",
            "frame",
            "entryPier",
            "hallGlass",
            "column",
            "wingLeadingEdge",
        ):
            origin, azimuth, length, expected = probes[key]
            goal = pose(tuple(p + length * d for p, d in zip(origin, direction(azimuth))))
            start = pose(origin)
            initial = session.start(env, start)
            # Do not let regulator startup overshoot turn a horizontal probe into
            # a glancing overflight of the narrow wing. Check the achieved hover.
            while session.tick < 12000:
                check(not session.step(start, 1.5)["contacts"], "Contact during hover at " + key)
            check(math.dist(session.state["comM"], start) < 0.01, "Unsettled probe at " + key)
            indices = [initial["channels"].index("state.com." + axis) for axis in "xyz"]
            along = [(a - b) / length for a, b in zip(goal, start)]
            first = None
            maximum = 0.0
            for _ in range(125):
                result = session.step(goal, APPROACH_LIMIT)
                if result["contacts"]:
                    check(
                        expected is not None
                        and all(c["with"] == "obstacle:" + ids[expected] for c in result["contacts"]),
                        f"Unexpected obstacle at {key}",
                    )
                    first = first or session.tick
                if expected is not None:
                    for row in result["samples"]["rows"]:
                        progress = sum((row[i] - s) * d for i, s, d in zip(indices, start, along))
                        maximum = max(maximum, progress)
                        check(
                            maximum <= data[key]["physicalM"] + 0.002,
                            "Centre crossed the hit plane at " + key,
                        )
                    if first is not None and session.tick >= first + 150:
                        out[key] = dict(
                            contactRow=expected,
                            observedByMs=first,
                            checkedThroughMs=session.tick,
                            maxProgressM=round(maximum, 6),
                        )
                        break
                if math.dist(session.state["comM"], goal) < 0.12:
                    check(expected is None, "Passed through " + key)
                    out[key] = dict(contactRow=None, arrivedByMs=session.tick)
                    break
            else:
                raise ValueError("Contact probe timed out at " + key)
            session.end()
    return out


def wing_stress(engine, env, ids, probes, data, wing, *, abort=True, speed=1.5, travel=None):
    """Keep the original input until impact. Check every 1 ms physics sample."""
    key = "wingLeadingEdge"
    origin, azimuth, length, expected = probes[key]
    start = pose(origin)
    length = length if travel is None else travel
    goal = pose(tuple(p + length * d for p, d in zip(origin, direction(azimuth))))
    along = [(a - b) / length for a, b in zip(goal, start)]
    edge = data[key]["physicalM"]
    top = wing["center"][2] + wing["size"][2] / 2
    trace = []
    first_crossing = None
    observed = None
    first_hit = None
    maximum = 0.0
    reports = {}
    with subprocess.Popen([engine], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as process:
        session = Session(process)
        session.request(json.loads(FIXTURE.read_text())["vehicleLoad"])
        initial = session.start(env, start, sample_every=1)
        indices = [initial["channels"].index("state.com." + axis) for axis in "xyz"]
        velocities = [initial["channels"].index("state.velocity." + axis) for axis in "xyz"]
        while session.tick < 12000:
            check(not session.step(start, speed)["contacts"], "Contact during stress hover")
        check(math.dist(session.state["comM"], start) < 0.01, "Unsettled wing stress probe")
        for _ in range(45):
            # Cancel this leg at the first reported obstacle load and return
            # to its clear hover point. Never edit the rigid body or its speed.
            target = start if abort and observed is not None else goal
            result = session.step(target, speed)
            for c in result["contacts"]:
                check(c["with"] == "obstacle:" + ids[expected], "Unexpected stress obstacle")
                reports[c["partId"], c["startS"]] = c
                if observed is None and c["impulseNs"] > 0:
                    observed, first_hit = session.tick, c
            rows = result["samples"]["rows"]
            check(
                len(rows) == BATCH
                and result["samples"]["steps"] == list(range(session.tick - BATCH + 1, session.tick + 1)),
                "Missing high-speed flight samples",
            )
            for row in rows:
                progress = sum((row[i] - s) * d for i, s, d in zip(indices, start, along))
                maximum = max(maximum, progress)
                z = row[indices[2]]
                if progress > edge + 0.002:
                    check(z > top, "Centre entered wing solid in stress test")
                    if first_crossing is None:
                        first_crossing = round(z, 6)
            trace.append([session.tick, round(progress, 6), round(z, 6)])
        closing = sum(row[i] * d for i, d in zip(velocities, along))
        session.end()
    return dict(
        approachSpeedLimitMps=speed,
        targetDistanceM=length,
        abortOnImpact=abort,
        observedByMs=observed,
        firstImpact=first_hit,
        contactReports=len(reports),
        edgeM=edge,
        wingTopM=round(top, 6),
        firstCrossingHeightM=first_crossing,
        maxProgressM=round(maximum, 6),
        finalClosingSpeedMps=round(closing, 6),
        stopConfirmed=observed is not None and session.tick - observed >= 150 and first_crossing is None and closing <= 0,
        traceMsProgressMHeightM=trace,
    )


def wing_trials(engine, env, ids, probes, data, wing):
    args = engine, env, ids, probes, data, wing
    control = wing_stress(*args, abort=False)
    guarded = wing_stress(*args)
    # A speed *limit* of 1.5 m/s does not ensure a 1.5 m/s impact.
    # Move the goal farther through the same plane for a measured fast hit.
    fast = wing_stress(*args, speed=2.0, travel=4.0)
    tick = guarded["observedByMs"]
    check(tick is not None and guarded["firstImpact"] == control["firstImpact"], "Missing or altered impact")
    n = (tick - 12000) // BATCH
    check(
        guarded["traceMsProgressMHeightM"][:n] == control["traceMsProgressMHeightM"][:n],
        "Braking started before a reported impact",
    )
    check(guarded["stopConfirmed"] and fast["stopConfirmed"], "Wing stop failed")
    check(fast["firstImpact"]["normalSpeedMps"] >= 1.5, "Stress impact too slow")
    return dict(wingStress=guarded, wingUnassisted=control, wingFast=fast)


def run(engine, folder):
    manifest = verify(folder)
    rows, ids = load_revision()
    env = scene([dict(row, id=i) for row, i in zip(rows, ids, strict=True)])
    probes = rays(rows)
    trees = fbx_trees(folder, manifest)
    data = measurements(engine, env, trees, probes)
    size = dimensions(data)
    failures = [k for k, v in {**data, **size}.items() if v["status"] not in ("within", "open")]
    return dict(
        schema="blaze.alamein.engineering-probes/2",
        scope="Blender FBX versus desktop sidecar",
        unrealChecked=False,
        surveyChecked=False,
        toleranceM=LIMIT,
        geometrySHA256=geometry_hash(),
        stageSHA256=digest(folder / "scene.json"),
        groups=len(trees),
        rays=data,
        dimensions=size,
        hoverMs=12000,
        approachSpeedLimitMps=APPROACH_LIMIT,
        contacts=contacts(engine, env, ids, probes, data),
        **wing_trials(engine, env, ids, probes, data, rows[448]),
        failedComparisons=failures,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=DEFAULT_ENGINE)
    parser.add_argument("--stage", type=Path, default=DEFAULT)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument(
        "--report-only", action="store_true", help="Record mismatches without failing the process."
    )
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else [])
    result = run(args.engine.resolve(), args.stage.resolve())
    args.out.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print("Failed comparisons:", result["failedComparisons"])
    if not args.report_only and result["failedComparisons"]:
        raise ValueError("Surface registration outside tolerance")

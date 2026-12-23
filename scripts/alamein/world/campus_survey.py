"""T13.2. Measure V8 landmarks and, optionally, score independent horizontal survey points."""

import argparse
import csv
from itertools import combinations
import json
import math
from pathlib import Path
import statistics

from campus_mesh import geometry_hash, digest, load_revision

LIMIT_M = 2.0
# The fixed control/holdout split is part of the protocol. Never fit a held point.
CONTROL = {"gate_ne_pier": (979,), "engineering_tower": (342,), "medical_column": (1036,)}
HELD = {"gate": (980,), "engineering": (329, 334), "mosque": (973,), "pitch": (1189, 1192)}
HEADER = ["point", "east_m", "north_m", "horizontal_accuracy_m", "frame", "source"]


def centres():
    rows, _ = load_revision()
    return {
        name: tuple(statistics.mean(rows[i]["center"][axis] for i in indices) for axis in range(2))
        for name, indices in (CONTROL | HELD).items()
    }


def read_points(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        rows = csv.reader(stream, strict=True)
        if next(rows, None) != HEADER:
            raise ValueError("Expected " + ",".join(HEADER))
        points, accuracy, sources = {}, {}, {}
        frame = None
        for row in rows:
            name, east, north, uncertain, grid, source = (cell.strip() for cell in row)
            if name in points or name not in CONTROL | HELD:
                raise ValueError("Unknown or duplicate point " + name)
            e, n, u = map(float, (east, north, uncertain))
            if not all(map(math.isfinite, (e, n, u))) or u <= 0:
                raise ValueError("Invalid survey coordinates or accuracy at " + name)
            if not grid or not source or frame not in (None, grid):
                raise ValueError("Supply one common metric frame and a source for every point")
            frame = grid
            points[name], accuracy[name], sources[name] = (e, n), u, source
    if points.keys() != (CONTROL | HELD).keys() or len(set(points.values())) != len(points):
        raise ValueError("Require distinct observations for all controls and holdouts")
    return points, accuracy, sources, frame


def fit(model, measured):
    """Equal-weight least squares rigid transform on the three controls, no rescaling."""

    def centroid(points):
        return tuple(statistics.mean(points[k][i] for k in CONTROL) for i in range(2))

    def area2(points):
        a, b, c = [points[k] for k in CONTROL]
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

    if area2(model) * area2(measured) <= 0:
        raise ValueError("Degenerate or reflected controls")
    x, y = centroid(model)
    u, v = centroid(measured)
    dot = cross = 0.0
    for k in CONTROL:
        a, b = model[k][0] - x, model[k][1] - y
        c, d = measured[k][0] - u, measured[k][1] - v
        dot += a * c + b * d
        cross += a * d - b * c
    yaw = math.atan2(cross, dot)
    c, s = math.cos(yaw), math.sin(yaw)
    return yaw, (u - c * x + s * y, v - s * x - c * y)


def audit(path=None):
    model = centres()
    distances = []
    report = dict(
        schema="blaze.alamein.survey/1",
        geometrySHA256=geometry_hash(),
        targetM=LIMIT_M,
        status="model only",
        points={},
        distances=distances,
    )
    for name, ids in (CONTROL | HELD).items():
        report["points"][name] = dict(
            rows=ids,
            role="control" if name in CONTROL else "holdout",
            modelEnuM=model[name],
            horizontalErrorM=None,
        )
    for a, b in combinations(HELD, 2):
        distances.append(dict(points=[a, b], modelM=round(math.dist(model[a], model[b]), 6)))
    if path is None:
        return report

    measured, accuracy, sources, frame = read_points(path)
    yaw, (e, n) = fit(model, measured)
    c, s = math.cos(yaw), math.sin(yaw)
    report.update(surveySHA256=digest(path), frame=frame, fit=dict(yawRad=yaw, translationM=[e, n]))
    errors = {}
    for k, (x, y) in model.items():
        position = (e + c * x - s * y, n + s * x + c * y)
        errors[k] = math.dist(position, measured[k])
        report["points"][k].update(
            source=sources[k],
            referenceM=measured[k],
            transformedM=position,
            horizontalErrorM=errors[k],
            accuracyM=accuracy[k],
        )
    registration = all(accuracy[k] < LIMIT_M and errors[k] <= LIMIT_M for k in CONTROL)
    report["registrationWithinLimit"] = registration
    for name in HELD:
        status = "estimated"
        if registration and accuracy[name] < LIMIT_M:
            status = "within" if errors[name] <= LIMIT_M else "outside"
        report["points"][name]["status"] = status
    for item in distances:
        a, b = item["points"]
        distance = math.dist(measured[a], measured[b])
        item.update(referenceM=distance, modelMinusReferenceM=math.dist(model[a], model[b]) - distance)
    statuses = {report["points"][name]["status"] for name in HELD}
    report["status"] = (
        "outside" if "outside" in statuses else "estimated" if "estimated" in statuses else "within"
    )
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--survey", type=Path, help="Field observations in the documented metric CSV format")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    try:
        result = audit(args.survey)
        text = json.dumps(result, indent=2, allow_nan=False) + "\n"
    except (OSError, ValueError, csv.Error, OverflowError) as error:
        parser.error(str(error))
    if args.out:
        args.out.write_text(text, encoding="utf-8")
    else:
        print(text, end="")
    if args.survey and result["status"] != "within":
        raise SystemExit(1)

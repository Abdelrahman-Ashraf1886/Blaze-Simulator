"""T11.1. Fixed-frame photo marks and an exploratory orientation and focal length fit.

The correspondence list is a manual observation of the first seven Cycles
renders and the supplied photos, not a survey or an automated image matcher.
Use scipy and numpy in the bench environment for this optional diagnostic.
"""
import csv
import json
import math
from pathlib import Path

import numpy as np
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation

MARKS = Path(__file__).with_name("photo_marks.csv")
# The review cameras use a 36 mm sensor with auto fit in portrait framing.
LENS = dict(ENG1=16.8, ENG2=13.7, ENG3=17.8, ENG4=16.3, ENG5=13.7, ENG6=22, ENG7=21.5)
SIZE = (480, 640)
DIAGONAL = math.hypot(*SIZE)


def annotations(path=MARKS):
    groups = {view: {} for view in LENS}
    with path.open(encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f, strict=True):
            name = row["landmark"]
            marks = groups[row["view"]]
            points = np.array([[float(row[key + axis]) for axis in "xy"] for key in ("photo_", "render_")])
            if not name or name in marks or not np.all((points >= 0) & (points < SIZE)):
                raise ValueError("Invalid reference annotation")
            marks[name] = points
    if min(map(len, groups.values())) < 5:
        raise ValueError("Five marks per view required")
    return groups


def reproject(rays, parameter, f):
    # Right, down, forward camera axes. The camera centre and the scene stay
    # fixed. Constrain the change of lens and angle, with no crop or mirroring.
    rotated = Rotation.from_rotvec(parameter[:3]).apply(rays)
    if np.any(rotated[:, 2] <= 0):
        raise ValueError("Point behind the camera")
    return np.array(SIZE) / 2 + f * math.exp(parameter[3]) * rotated[:, :2] / rotated[:, 2:]


def evaluate(marks, lens):
    photo, render = np.array(list(marks.values())).transpose(1, 0, 2)
    focal = lens * max(SIZE) / 36
    rays = np.column_stack(((render - np.array(SIZE) / 2) / focal, np.ones(len(marks))))
    fixed = np.linalg.norm(photo - render, axis=1) * 100 / DIAGONAL

    def fit(mask):
        result = least_squares(
            lambda p: (reproject(rays[mask], p, focal) - photo[mask]).ravel(),
            np.zeros(4), bounds=(-.24, .24), loss="soft_l1", f_scale=12,
        )
        if not result.success:
            raise ValueError("Camera fit failed")
        return result.x

    held = []
    for i in range(len(marks)):
        parameter = fit(np.arange(len(marks)) != i)
        projected = reproject(rays[i:i+1], parameter, focal)[0]
        held.append(float(np.linalg.norm(projected - photo[i]) * 100 / DIAGONAL))
    camera = fit(slice(None))
    adjusted = np.linalg.norm(reproject(rays, camera, focal) - photo, axis=1) * 100 / DIAGONAL
    return {
        "marks": len(marks),
        "fixedMedianPct": round(float(np.median(fixed)), 3),
        "fixedWorstPct": round(float(np.max(fixed)), 3),
        "originalLensMm": lens,
        "studyLensMm": round(lens * math.exp(camera[3]), 7),
        "rightDownForwardRotvecRad": camera[:3].round(9).tolist(),
        "fitMedianPct": round(float(np.median(adjusted)), 3),
        "heldOutMedianPct": round(float(np.median(held)), 3),
        "worstFixedLandmark": list(marks)[int(np.argmax(fixed))],
        "calibrated": False,
    }


def report():
    return {
        "scope": "Estimated manual landmarks on original Cycles review frames. No calibrated or UE verdict.",
        "portraitPixels": SIZE,
        "targetPct": 3,
        "views": {key: evaluate(marks, LENS[key]) for key, marks in annotations().items()},
    }


if __name__ == "__main__":
    print(json.dumps(report(), indent=2, allow_nan=False))

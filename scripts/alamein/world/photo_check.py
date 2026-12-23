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
# The two views across the exhibits are treated as a common wide-angle rig.
# Quoted values use the 36 mm review sensor, not the phone's unknown optics.
EXHIBITS = ("ENG2", "ENG4")
PRESETS_MM = (12, 14, 16, 18, 20)
SENSITIVITY_MM = (10, 11, 13)
LIMIT = 0.24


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


def observations(marks, lens):
    photo, render = np.array(list(marks.values())).transpose(1, 0, 2)
    focal = lens * max(SIZE) / 36
    rays = np.column_stack(((render - np.array(SIZE) / 2) / focal, np.ones(len(marks))))
    return photo, render, focal, rays


def evaluate(marks, lens):
    photo, render, focal, rays = observations(marks, lens)
    fixed = np.linalg.norm(photo - render, axis=1) * 100 / DIAGONAL

    def fit(mask):
        result = least_squares(
            lambda p: (reproject(rays[mask], p, focal) - photo[mask]).ravel(),
            np.zeros(4), bounds=(-LIMIT, LIMIT), loss="soft_l1", f_scale=12,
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


def fit_preset(marks, lens, nominal):
    """Fit one camera orientation using training pairs only."""
    photo, render, focal, rays = observations(marks, lens)
    log_zoom = np.clip(math.log(nominal / lens), -LIMIT, LIMIT)
    # If all source marks sit in one half of the frame, a rotation about
    # the optic axis can mimic a pan. Limit the correction to a swing.
    twist = np.min(render[:, 1]) < SIZE[1] / 2 < np.max(render[:, 1])

    def expand(angles):
        return np.array([angles[0], angles[1], angles[2] if twist else 0., log_zoom])

    result = least_squares(
        lambda angles: (reproject(rays, expand(angles), focal) - photo).ravel(),
        np.zeros(3 if twist else 2), bounds=(-LIMIT, LIMIT), loss="soft_l1", f_scale=12,
    )
    if not result.success:
        raise ValueError("Exhibit camera fit failed")
    return result.cost, expand(result.x)


def preset_fits(marks, lens):
    return {n: fit_preset(marks, lens, n) for n in PRESETS_MM + SENSITIVITY_MM}


def choose_preset(training, companion):
    # The companion image contains no held-out point from this image.
    # Choose on the training objective, never on withheld errors.
    return min(PRESETS_MM, key=lambda n: training[n][0] + companion[n][0])


def camera_spec(lens, pose):
    return {
        "studyLensMm": round(lens * math.exp(pose[3]), 7),
        "rightDownForwardRotvecRad": pose[:3].round(9).tolist(),
    }


def exhibit_view(marks, lens, complete, companion):
    chosen = choose_preset(complete, companion)
    pose = complete[chosen][1]
    photo, _, focal, rays = observations(marks, lens)
    fitted = np.linalg.norm(reproject(rays, pose, focal) - photo, axis=1) * 100 / DIAGONAL
    folds = {}
    sensitivity = {n: [] for n in sorted(complete)}
    errors = []
    for i, name in enumerate(marks):
        # Recompute lens choice and twist eligibility in every fold.
        training = {k: v for k, v in marks.items() if k != name}
        poses = preset_fits(training, lens)
        pick = choose_preset(poses, companion)
        for n, (_, model) in poses.items():
            xy = reproject(rays[i:i + 1], model, focal)[0]
            sensitivity[n].append(float(np.linalg.norm(xy - photo[i]) * 100 / DIAGONAL))
        errors.append(sensitivity[pick][-1])
        folds[name] = {
            "nominalLensMm": pick,
            **camera_spec(lens, poses[pick][1]),
            "errorPct": round(errors[-1], 5),
        }
    return {
        "nominalLensMm": chosen,
        **camera_spec(lens, pose),
        "fitMedianPct": round(float(np.median(fitted)), 3),
        "heldOutMedianPct": round(float(np.median(errors)), 3),
        "heldOutWorstPct": round(max(errors), 3),
        "heldOutByLandmark": folds,
        "fixedPresetHeldOutMedianPct": {
            str(n): round(float(np.median(errors)), 3) for n, errors in sensitivity.items()
        },
    }


def report():
    groups = annotations()
    views = {key: evaluate(marks, LENS[key]) for key, marks in groups.items()}
    complete = {name: preset_fits(groups[name], LENS[name]) for name in EXHIBITS}
    for name, other in (EXHIBITS, EXHIBITS[::-1]):
        row = views[name]
        row["independentLensFit"] = {
            k: row[k] for k in ("studyLensMm", "rightDownForwardRotvecRad", "fitMedianPct", "heldOutMedianPct")
        }
        row.update(exhibit_view(groups[name], LENS[name], complete[name], complete[other]))
    return {
        "scope": "Estimated manual landmarks on original Cycles review frames. No calibrated or UE verdict.",
        "portraitPixels": SIZE,
        "targetPct": 3,
        "exhibitFit": {
            "pairedViews": EXHIBITS,
            "presetsMm": PRESETS_MM,
            "sensitivityOnlyMm": SENSITIVITY_MM,
            "jointTrainingCost": {
                str(n): round(sum(complete[k][n][0] for k in EXHIBITS), 3) for n in PRESETS_MM
            },
        },
        "views": views,
    }


if __name__ == "__main__":
    print(json.dumps(report(), indent=2, allow_nan=False))

"""Add seven optional comparison cameras to a copy of the Blender review scene."""

import argparse
import csv
import json
import math
from pathlib import Path
from statistics import median
import sys

HERE = Path(__file__).resolve().parent
REPORT = HERE.parents[2] / "documentation/alamein/evidence/photo-check.json"


def study(out, render):
    import bpy
    from bpy_extras.object_utils import world_to_camera_view
    from mathutils import Matrix, Vector

    report = json.loads(REPORT.read_text(encoding="utf-8"))
    with (HERE / "photo_marks.csv").open(encoding="utf-8", newline="") as f:
        marks = list(csv.DictReader(f))
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = w, h = report["portraitPixels"]
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 8
    scene.cycles.use_denoising = True
    out.mkdir(parents=True, exist_ok=False)
    original = scene.camera
    exposure = scene.view_settings.exposure
    # Map camera coordinates from Blender (right, up, backward) to the fit.
    flip = Matrix.Diagonal((1, -1, -1, 1))
    for name, fit in report["views"].items():
        src = bpy.data.objects[name]
        if abs(src.data.lens - fit["originalLensMm"]) > 1e-4 or src.data.sensor_width != 36:
            raise ValueError("Unexpected review camera " + name)
        cam = src.copy()
        cam.data = src.data.copy()
        cam.name = "Study_" + name
        scene.collection.objects.link(cam)
        scene.camera = cam

        def apply(spec):
            angle = Vector(spec["rightDownForwardRotvecRad"])
            correction = Matrix.Rotation(-angle.length, 4, angle.normalized()) if angle.length else Matrix.Identity(4)
            cam.matrix_world = src.matrix_world @ flip @ correction @ flip
            cam.data.lens = spec["studyLensMm"]
            bpy.context.view_layer.update()

        def project(mark):
            # Project a source ray through Blender, independently of scipy.
            ray = Vector((float(mark["render_x"]) - w / 2, h / 2 - float(mark["render_y"]), -src.data.lens * h / 36))
            point = world_to_camera_view(scene, cam, src.matrix_world @ ray)
            if point.z <= 0:
                raise ValueError("Landmark behind " + name)
            pixel = (w * point.x, h * (1 - point.y))
            target = tuple(float(mark["photo_" + a]) for a in "xy")
            return 100 * math.dist(pixel, target) / math.hypot(w, h)

        selected = {m["landmark"]: m for m in marks if m["view"] == name}
        if name in report["exhibitFit"]["pairedViews"]:
            folds = fit["heldOutByLandmark"]
            if selected.keys() != folds.keys():
                raise ValueError("Incomplete camera holdouts on " + name)
            held = []
            for label, spec in folds.items():
                apply(spec)
                error = project(selected[label])
                if abs(error - spec["errorPct"]) > 0.002:
                    raise ValueError(f"Holdout projection mismatch on {name} {label}")
                held.append(error)
            if abs(median(held) - fit["heldOutMedianPct"]) > 0.002:
                raise ValueError("Holdout median mismatch on " + name)
            print(f"{name} Blender held-out median {median(held):.4f}%")

        # Store and render the complete fit, never the final held-out pose.
        apply(fit)
        errors = [project(mark) for mark in selected.values()]
        if len(errors) != fit["marks"] or abs(median(errors) - fit["fitMedianPct"]) > 0.002:
            raise ValueError("Camera projection mismatch on " + name)
        print(f"{name} Blender fit median {median(errors):.4f}%")
        if render:
            scene.view_settings.exposure = -0.14 if name in ("ENG6", "ENG7") else 0.57
            scene.render.filepath = str(out / (cam.name + ".png"))
            bpy.ops.render.render(write_still=True)
    scene.view_settings.exposure = exposure
    scene.camera = original
    scene.render.filepath = "//"
    bpy.ops.wm.save_as_mainfile(filepath=str(out / "Alamein-study.blend"), compress=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--render", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    study(args.out.resolve(), args.render)

"""T11.4. Repeatable Cycles sun-to-lobby, floor and glass lighting comparison."""

import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile

WIDTH, HEIGHT = 256, 144
STAGE = Path(__file__).resolve().parents[3] / "unreal-renderer/Intermediate/Alamein/Alamein.blend"


def path():
    # Metres in the Engineering frame, angle right of +Y and depression in degrees.
    for i in range(27):
        y = round(-8.8 + 0.4 * i, 3)
        yield [y, 0, 7, round(-0.14 + 0.71 * min(1, max(0, (y + 4.4) / 5.6)), 4)]
    for i in range(1, 20):
        yield [1.6, 8 * i, round(7 + 18 * math.sin(i * math.pi / 19), 3), 0.57]


def render(folder):
    import bpy
    import numpy as np
    from mathutils import Vector

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 4
    scene.cycles.seed = 31
    scene.cycles.use_denoising = True
    scene.render.use_persistent_data = True
    scene.render.resolution_percentage = 100
    scene.render.resolution_x, scene.render.resolution_y = WIDTH, HEIGHT
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_depth = "8"
    scene.view_settings.view_transform = "AgX"
    layer = scene.view_layers[0]
    layer.use_pass_z = True
    layer.use_pass_object_index = True
    # Include entry walls, hall walls and gallery envelope in the coverage pass.
    for obj in scene.objects:
        obj.pass_index = int(obj.name in {"B1_Entrance", "B1_Envelope", "B1_Reception", "B1_Hall"})
    scene.use_nodes = True
    nodes = scene.node_tree.nodes
    nodes.clear()
    source = nodes.new("CompositorNodeRLayers")
    final = nodes.new("CompositorNodeComposite")
    scene.node_tree.links.new(source.outputs["Image"], final.inputs["Image"])
    for label in ("Depth", "IndexOB"):
        node = nodes.new("CompositorNodeOutputFile")
        node.base_path = str(folder)
        node.format.file_format = "OPEN_EXR"
        node.format.color_depth = "32"
        node.file_slots[0].path = label
        scene.node_tree.links.new(source.outputs[label], node.inputs[0])
    scene.frame_set(1)
    cam = scene.camera
    cam.data.lens = 17.8
    cam.data.sensor_width = 36
    cam.data.clip_start = 0.05
    cam.data.clip_end = 3000
    stats = []
    for i, (y, yaw, pitch, ev) in enumerate(path()):
        a, b = math.radians(yaw), math.radians(pitch)
        cam.location = (0, y, 2.19)
        cam.rotation_euler = (
            Vector((math.sin(a), math.cos(a), -math.tan(b))).to_track_quat("-Z", "Y").to_euler()
        )
        scene.view_settings.exposure = -0.14
        bpy.ops.render.render()
        for name, offset in (("before", -0.14), ("after", ev)):
            scene.view_settings.exposure = offset
            bpy.data.images["Render Result"].save_render(str(folder / f"{name}{i}.png"), scene=scene)

        def channel(name):
            file = folder / (name + "0001.exr")
            image = bpy.data.images.load(str(file), check_existing=False)
            values = np.array(image.pixels[:], dtype=np.float32)[:: image.channels]
            bpy.data.images.remove(image)
            file.unlink()
            if len(values) != WIDTH * HEIGHT:
                raise ValueError("Pass resolution mismatch")
            return values

        depth = channel("Depth")
        walls = channel("IndexOB")
        invalid = int(np.sum(~np.isfinite(depth) | (depth < 0.05) | (depth > 3000)))
        wall_count = int(np.sum(walls > 0.5))
        if wall_count == 0:
            raise ValueError(f"No wall pixels in frame {i}")
        stats.append([invalid, wall_count])
    (folder / "frames.json").write_text(json.dumps(stats), encoding="utf-8")


if __name__ == "__main__" and "--render-pass" in sys.argv:
    render(Path(sys.argv[-1]))


def tracks(a, b):
    import cv2
    import numpy as np

    points = cv2.goodFeaturesToTrack(a, 120, 0.01, 4)
    if points is None:
        return 0, 0
    params = dict(winSize=(15, 15), maxLevel=3)
    nxt, valid, _ = cv2.calcOpticalFlowPyrLK(a, b, points, None, **params)
    back, reverse, _ = cv2.calcOpticalFlowPyrLK(b, a, nxt, None, **params)
    x, y = nxt[:, :, 0], nxt[:, :, 1]
    good = (
        (valid > 0)
        & (reverse > 0)
        & (np.linalg.norm(back - points, axis=2) <= 1)
        & (x >= 0)
        & (x < WIDTH)
        & (y >= 0)
        & (y < HEIGHT)
    )
    return len(points), int(good.sum())


def score(folder, stage):
    import numpy as np
    import cv2

    cv2.setNumThreads(1)
    poses = list(path())
    depth = json.loads((folder / "frames.json").read_text())
    total = WIDTH * HEIGHT * len(poses)
    result = dict(
        schema="blaze.alamein.lighting/1",
        renderer="Blender Cycles",
        stageSHA256=sha256(stage.read_bytes()).hexdigest(),
        unrealChecked=False,
        surveyChecked=False,
        opencv=cv2.__version__,
        resolution=[WIDTH, HEIGHT],
        frames=len(poses),
        samples=4,
        minimumWallPixels=min(row[1] for row in depth),
    )
    for name in ["before", "after"]:
        previous = None
        values = []
        for i, (pose, (invalid, walls)) in enumerate(zip(poses, depth, strict=True)):
            image = cv2.imread(str(folder / f"{name}{i}.png"))
            if image is None or image.shape != (HEIGHT, WIDTH, 3):
                raise ValueError("Corrupt or missing image")
            saturated = int((image.max(axis=2) == 255).sum())
            gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
            count, good = (0, 0) if previous is None else tracks(previous, gray)
            values.append([saturated, invalid, walls, count, good])
            previous = gray
        sat, inv, _, attempts, passed = map(sum, zip(*values))
        result[name] = dict(
            saturatedFraction=round(sat / total, 8),
            invalidDepthFraction=round(inv / total, 8),
            attempted=attempts,
            tracked=passed,
            retention=round(passed / attempts, 6) if attempts else None,
            values=values,
        )
    result["columns"] = [
        "saturatedPixels",
        "invalidDepthPixels",
        "wallPixels",
        "featuresFromPrevious",
        "tracked",
    ]
    return result


if __name__ == "__main__" and "--render-pass" not in sys.argv:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--blender", default="blender")
    parser.add_argument("--stage", type=Path, default=STAGE)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    initial = sha256(args.stage.read_bytes()).hexdigest()
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(
            [
                args.blender,
                "--factory-startup",
                "-b",
                args.stage.resolve(),
                "-t",
                "3",
                "--python-exit-code",
                "1",
                "-P",
                Path(__file__).resolve(),
                "--",
                "--render-pass",
                tmp,
            ],
            check=True,
            timeout=900,
        )
        report = score(Path(tmp), args.stage)
        if report["stageSHA256"] != initial:
            raise ValueError("Source changed during rendering")
        args.out.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")

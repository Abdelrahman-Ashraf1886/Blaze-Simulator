"""Export Rapier collision proxies from the authored Town10HD level."""
import json
import math
from collections import Counter
from pathlib import Path

import unreal

import runpy
builder = runpy.run_path(str(Path(__file__).with_name("build_carla_town.py")))
export_terrain = builder["export_terrain"]
mesh_actor = builder["mesh_actor"]

ROOT = Path(__file__).resolve().parent.parent
DOMAIN = ROOT / "src/domain"


def category(path):
    path = path.lower()
    if "/building/" in path:
        return "building"
    if any(part in path for part in ("/pole/", "/streetlight/", "/trafficlight/", "sm_lightpost.")):
        return "streetlight"
    if "/parked/" in path:
        return "parked-vehicle"
    if any(part in path for part in ("/car/", "/truck/", "/bus/", "/motorcycle/", "/bicycle/")):
        return "vehicle"
    return None


def placements(component):
    if isinstance(component, unreal.InstancedStaticMeshComponent):
        for index in range(component.get_instance_count()):
            yield component.get_instance_transform(index, world_space=True)
    else:
        yield component.get_world_transform()


def collision_box(kind, lower, upper, pose, origin):
    # Keep yaw-aligned local bounds. Project tilted parts into that oriented box.
    yaw = pose.rotation.rotator().yaw
    radians = math.radians(yaw)
    c, s = math.cos(radians), math.sin(radians)
    points = []
    for x in (lower.x, upper.x):
        for y in (lower.y, upper.y):
            for z in (lower.z, upper.z):
                point = pose.transform_location(unreal.Vector(x, y, z)) - origin
                points.append((c * point.x + s * point.y, -s * point.x + c * point.y, point.z))
    axes = list(zip(*points))
    middle = [(min(axis) + max(axis)) / 2 for axis in axes]
    size = [max(0.025, (max(axis) - min(axis)) / 100) for axis in axes]
    x, y, z = middle
    center = [(c * x - s * y) / 100, -(s * x + c * y) / 100, z / 100]
    return dict(kind=kind, center=[round(value, 4) for value in center],
                size=[round(value, 4) for value in size], yaw=round(-radians, 7))


def export():
    levels = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    if not levels.load_level("/Game/Blaze/Worlds/CarlaTown10"):
        raise RuntimeError("Cannot load authored Town10HD")
    records = []
    for actor in actors.get_all_level_actors():
        if actor.get_editor_property("hidden"):
            continue
        for component in actor.get_components_by_class(unreal.StaticMeshComponent):
            mesh = component.get_editor_property("static_mesh")
            if not mesh or not component.is_visible() or component.get_editor_property("hidden_in_game"):
                continue
            path = mesh.get_path_name()
            kind = category(path)
            if not kind:
                continue
            if kind == "building" and isinstance(component, unreal.InstancedStaticMeshComponent):
                continue  # Town10 stores its dense decorative scatter as instances.
            lower, upper = component.get_local_bounds()
            for pose in placements(component):
                if pose is None:
                    continue
                record = collision_box(kind, lower, upper, pose, unreal.Vector())
                if max(record["size"]) < .35 or "/materials/" in path.lower():
                    continue
                records.append(record)
    records = sorted({json.dumps(record, sort_keys=True) for record in records})
    output = [json.loads(record) for record in records]
    counts = Counter(record["kind"] for record in output)
    if not all(counts[kind] for kind in ("building", "streetlight", "vehicle", "parked-vehicle")):
        raise RuntimeError(f"Incomplete Town10HD collision geometry: {counts}")
    (DOMAIN / "carla-town10-colliders.json").write_text(json.dumps(output, separators=(",", ":")) + "\n", encoding="utf-8")
    unreal.log(f"Exported Town10HD collision proxies: {counts}")


if __name__ == "__main__":
    export()

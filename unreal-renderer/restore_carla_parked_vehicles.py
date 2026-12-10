"""Restore the original static parked vans and bus in the authored Town10HD map."""
import json
import runpy
from pathlib import Path

import unreal

directory = Path(__file__).resolve().parent
builder = runpy.run_path(str(directory / "build_carla_town.py"))
exporter = runpy.run_path(str(directory / "export_carla_colliders.py"))
levels = builder["LEVELS"]
actors = builder["ACTORS"]
source = directory.parent / "src/domain/carla-town10-terrain.json"
origin = unreal.Vector(*json.loads(source.read_text(encoding="utf-8"))["sourceOriginCm"])
if not levels.load_level(builder["SOURCE"]):
    raise RuntimeError("Cannot load original Town10HD")
vehicles = []
for actor in actors.get_all_level_actors():
    for component in actor.get_components_by_class(unreal.StaticMeshComponent):
        mesh = component.get_editor_property("static_mesh")
        if not mesh or "/Parked/" not in mesh.get_path_name():
            continue
        for pose in exporter["placements"](component):
            if pose is not None:
                pose.translation -= origin
                overrides = [(slot, component.get_material(slot)) for slot in range(component.get_num_materials())]
                vehicles.append((mesh, pose, [(slot, material) for slot, material in overrides if material]))
if not vehicles or not levels.load_level(builder["DESTINATION"]):
    raise RuntimeError("Cannot restore Town10HD parked vehicles")
for actor in actors.get_all_level_actors():
    if actor.get_actor_label().startswith("Blaze Parked Vehicle "):
        actors.destroy_actor(actor)
for index, (mesh, pose, overrides) in enumerate(vehicles):
    actor = builder["mesh_actor"](mesh, pose, overrides, False)
    actor.set_actor_label(f"Blaze Parked Vehicle {index}")
if not levels.save_current_level():
    raise RuntimeError("Cannot save parked vehicles")
unreal.log(f"Restored {len(vehicles)} parked-vehicle mesh components")
exporter["export"]()

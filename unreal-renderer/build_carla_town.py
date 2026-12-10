"""Adapt CARLA Town10HD's environment geometry for the offline Blaze renderer."""
import json
import math
from pathlib import Path

import unreal

SOURCE = "/Game/Carla/Maps/Town10HD_Opt"
DESTINATION = "/Game/Blaze/Worlds/CarlaTown10"
LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
EDITOR = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem)
ASSETS = unreal.EditorAssetLibrary
TOOLS = unreal.AssetToolsHelpers.get_asset_tools()
ROOT = Path(__file__).resolve().parent.parent
STEP = 1.5
RADIUS = 110


def collect_geometry():
    meshes, groups, decals = [], [], []
    for actor in ACTORS.get_all_level_actors():
        for comp in actor.get_components_by_class(unreal.StaticMeshComponent):
            mesh = comp.get_editor_property("static_mesh")
            if not mesh or not comp.is_visible():
                continue
            path = mesh.get_path_name()
            if not path.startswith("/Game/Carla/") or path.startswith("/Game/Carla/Static/Car/"):
                continue
            hidden = comp.get_editor_property("hidden_in_game") or "collision" in mesh.get_name().lower()
            overrides = tuple(
                (slot, material) for slot in range(comp.get_num_materials())
                if (material := comp.get_material(slot)) is not None and material != mesh.get_material(slot)
            )
            if isinstance(comp, unreal.InstancedStaticMeshComponent) and not hidden:
                count = comp.get_instance_count()
                stride = max(1, math.ceil(count / 750))
                placements = [comp.get_instance_transform(i, world_space=True) for i in range(0, count, stride)]
                groups.append((mesh, overrides, [pose for pose in placements if pose]))
            elif not isinstance(comp, unreal.InstancedStaticMeshComponent):
                meshes.append((mesh, comp.get_world_transform(), overrides, hidden))
        for comp in actor.get_components_by_class(unreal.DecalComponent):
            material = comp.get_decal_material()
            if material and comp.is_visible():
                decals.append((material, comp.get_world_transform(), comp.get_editor_property("decal_size")))
    if len(meshes) < 200:
        raise RuntimeError(f"Town 10 source is incomplete: only {len(meshes)} meshes")
    unreal.log(f"Read {len(meshes)} Town 10 meshes, {sum(len(group[2]) for group in groups)} instances and {len(decals)} decals")
    return meshes, groups, decals


def mesh_actor(mesh, pose, overrides, hidden):
    actor = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, pose.translation, pose.rotation.rotator())
    actor.set_actor_scale3d(pose.scale3d)
    actor.set_actor_label(mesh.get_name())
    component = actor.static_mesh_component
    component.set_static_mesh(mesh)
    for slot, material in overrides:
        component.set_material(slot, material)
    component.set_collision_profile_name("BlockAll")
    if "lanemarking" in mesh.get_name().lower():
        component.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
    if hidden:
        actor.set_actor_hidden_in_game(True)
    return actor


def ray(x, y):
    hit = unreal.SystemLibrary.line_trace_single(
        EDITOR.get_editor_world(), unreal.Vector(x * 100, y * 100, 18000),
        unreal.Vector(x * 100, y * 100, -6000), unreal.TraceTypeQuery.TRACE_TYPE_QUERY1,
        True, [], unreal.DrawDebugTrace.NONE, False,
    )
    if hit is None:
        return None
    blocking, _, _, _, _, point, _, normal, _, actor, *_ = hit.to_tuple()
    return (point, normal, actor) if blocking else None


def road_origin():
    # Sample in map coordinates and favor a flat, unobstructed patch of authored roadway.
    matches = []
    for x in range(-110, 111, 4):
        for y in range(-135, 81, 4):
            hit = ray(x, y)
            if not hit:
                continue
            point, normal, actor = hit
            if not actor:
                continue
            name = actor.get_actor_label().lower()
            if "town10hd_road_" not in name and "collision_town10hd_road" not in name:
                continue
            if not -1000 < point.z < 1200 or normal.z < .97:
                continue
            corners = [ray(x + dx, y + dy) for dx in (-3, 3) for dy in (-3, 3)]
            if all(item is not None and abs(item[0].z - point.z) < 24 for item in corners):
                matches.append(((x - 10) ** 2 + (y + 30) ** 2, x, y, point.z))
    if not matches:
        raise RuntimeError("Could not find a street-level launch point")
    _, x, y, z = min(matches)
    return unreal.Vector(x * 100, y * 100, z)


def export_terrain(origin):
    size = RADIUS * 2 + 1
    heights = []
    hits = 0
    for row in range(size):
        y = origin.y / 100 + (row - RADIUS) * STEP
        for column in range(size):
            x = origin.x / 100 + (column - RADIUS) * STEP
            hit = ray(x, y)
            if hit:
                heights.append(round((hit[0].z - origin.z) / 100, 3))
                hits += 1
            else:
                heights.append(None)
    if hits < size * size * .6:
        raise RuntimeError(f"Town 10 collision coverage too low ({hits} of {size * size})")
    # Approximate the sparse outer boundary at the nearest measured elevation.
    queue = [index for index, value in enumerate(heights) if value is not None]
    for index in queue:
        row, col = divmod(index, size)
        for iy, ix in ((row - 1, col), (row + 1, col), (row, col - 1), (row, col + 1)):
            if 0 <= iy < size and 0 <= ix < size:
                neighbor = iy * size + ix
                if heights[neighbor] is None:
                    heights[neighbor] = heights[index]
                    queue.append(neighbor)
    heights[RADIUS * size + RADIUS] = 0
    return dict(rows=size, columns=size, cellSizeM=STEP,
                cornerM=[-(RADIUS + .5) * STEP] * 2, heightsM=heights,
                sourceOriginCm=[origin.x, origin.y, origin.z])


def light_map():
    sun = ACTORS.spawn_actor_from_class(unreal.DirectionalLight, unreal.Vector(), unreal.Rotator(0, -43, -30))
    component = sun.get_component_by_class(unreal.DirectionalLightComponent)
    component.set_mobility(unreal.ComponentMobility.MOVABLE)
    component.set_editor_property("atmosphere_sun_light", True)
    component.set_intensity(4.0)
    fill = ACTORS.spawn_actor_from_class(unreal.DirectionalLight, unreal.Vector(), unreal.Rotator(0, -35, 135))
    light = fill.get_component_by_class(unreal.DirectionalLightComponent)
    light.set_mobility(unreal.ComponentMobility.MOVABLE)
    light.set_editor_property("atmosphere_sun_light", False)
    light.set_intensity(1.4)
    light.set_cast_shadows(False)
    ACTORS.spawn_actor_from_class(unreal.SkyAtmosphere, unreal.Vector())
    sky = ACTORS.spawn_actor_from_class(unreal.SkyLight, unreal.Vector())
    component = sky.get_component_by_class(unreal.SkyLightComponent)
    component.set_mobility(unreal.ComponentMobility.MOVABLE)
    component.set_editor_property("real_time_capture", True)


def place_instances(groups, origin):
    grouped = {}
    for mesh, overrides, poses in groups:
        key = (mesh.get_path_name(), tuple((slot, material.get_path_name()) for slot, material in overrides))
        record = grouped.setdefault(key, (mesh, overrides, []))
        record[2].extend(poses)
    folder = "/Game/Blaze/CarlaFoliage"
    for index, (mesh, overrides, poses) in enumerate(grouped.values()):
        if not poses:
            continue
        name = f"FT_Town10_{index:04}"
        path = f"{folder}/{name}"
        foliage = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset(
            name, folder, unreal.FoliageType_InstancedStaticMesh, unreal.FoliageType_InstancedStaticMeshFactory()
        )
        if not foliage:
            raise RuntimeError(f"Could not create {path}")
        foliage.set_editor_property("mesh", mesh)
        foliage.set_editor_property("cull_distance", unreal.Int32Interval(4500, 10500))
        if overrides:
            materials = [mesh.get_material(slot) for slot in range(len(mesh.static_materials))]
            for slot, material in overrides:
                if slot < len(materials):
                    materials[slot] = material
            foliage.set_editor_property("override_materials", materials)
        ASSETS.save_loaded_asset(foliage)
        for pose in poses:
            pose.translation -= origin
        unreal.InstancedFoliageActor.add_instances(EDITOR.get_editor_world(), foliage, poses)


def build():
    # Town 10 has several large Nanite buildings. Serial mesh compilation
    # bounds the authoring peak on machines with limited system RAM.
    unreal.SystemLibrary.execute_console_command(EDITOR.get_editor_world(), "Editor.AsyncStaticMeshCompilation 0")
    if not LEVELS.load_level(SOURCE):
        raise RuntimeError(f"Cannot load {SOURCE}")
    meshes, groups, decals = collect_geometry()
    if ASSETS.does_asset_exist(DESTINATION):
        if not LEVELS.load_level(DESTINATION) or any(
            isinstance(actor, unreal.StaticMeshActor) for actor in ACTORS.get_all_level_actors()
        ):
            raise RuntimeError(f"{DESTINATION} is already populated")
    elif not LEVELS.new_level(DESTINATION):
        raise RuntimeError(f"Cannot create {DESTINATION}")
    buildings = [mesh_actor(*entry) for entry in meshes]
    origin = road_origin()
    terrain = export_terrain(origin)
    for actor in buildings:
        actor.set_actor_location(actor.get_actor_location() - origin, False, False)
    place_instances(groups, origin)
    for material, pose, size in decals:
        actor = ACTORS.spawn_actor_from_class(unreal.DecalActor, pose.translation - origin, pose.rotation.rotator())
        actor.set_actor_scale3d(pose.scale3d)
        component = actor.get_component_by_class(unreal.DecalComponent)
        component.set_decal_material(material)
        component.set_editor_property("decal_size", size)
    light_map()
    if not LEVELS.save_current_level():
        raise RuntimeError(f"Cannot save {DESTINATION}")
    (ROOT / "src/domain/carla-town10-terrain.json").write_text(
        json.dumps(terrain, separators=(",", ":")) + "\n", encoding="utf-8")
    unreal.log(f"Built {DESTINATION} with launch {origin}")


if __name__ == "__main__":
    build()

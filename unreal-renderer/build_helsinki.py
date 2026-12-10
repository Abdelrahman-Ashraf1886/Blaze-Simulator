"""Import the four contiguous Helsinki L17 meshes into an editable UE level."""

import json
import os
from pathlib import Path
import tempfile

import unreal

SOURCE = Path(os.environ["BLAZE_HELSINKI_SOURCE"])
MAP = "/Game/Blaze/Worlds/HelsinkiCity"
CONTENT = "/Game/Blaze/Helsinki"
GRID = Path(__file__).resolve().parent.parent / "src/domain/helsinki-terrain.json"
LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
ASSETS = unreal.EditorAssetLibrary
TOOLS = unreal.AssetToolsHelpers.get_asset_tools()
MATERIALS = unreal.MaterialEditingLibrary


def import_file(path, name, options=None):
    existing = ASSETS.load_asset(f"{CONTENT}/{name}") if ASSETS.does_asset_exist(f"{CONTENT}/{name}") else None
    if existing:
        return [existing]
    task = unreal.AssetImportTask()
    task.filename = str(path)
    task.destination_path = CONTENT
    task.destination_name = name
    task.automated = True
    task.save = True
    if options is not None:
        task.options = options
    TOOLS.import_asset_tasks([task])
    objects = task.get_objects()
    if not objects:
        raise RuntimeError(f"Unreal could not import {path}")
    return objects


def material(name, texture):
    path = f"{CONTENT}/{name}"
    asset = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset(
        name, CONTENT, unreal.Material, unreal.MaterialFactoryNew()
    )
    MATERIALS.delete_all_material_expressions(asset)
    if texture:
        color = MATERIALS.create_material_expression(asset, unreal.MaterialExpressionTextureSample)
        color.texture = texture
        output = "RGB"
    else:
        color = MATERIALS.create_material_expression(asset, unreal.MaterialExpressionConstant3Vector)
        color.constant = unreal.LinearColor(0.35, 0.35, 0.35, 1)
        output = ""
    MATERIALS.connect_material_property(color, output, unreal.MaterialProperty.MP_BASE_COLOR)
    roughness = MATERIALS.create_material_expression(asset, unreal.MaterialExpressionConstant)
    roughness.r = 0.9
    MATERIALS.connect_material_property(roughness, "", unreal.MaterialProperty.MP_ROUGHNESS)
    MATERIALS.recompile_material(asset)
    ASSETS.save_loaded_asset(asset)
    return asset


def prepare(src, dest):
    with src.open(encoding="utf-8") as inp, dest.open("w", encoding="utf-8") as out:
        for line in inp:
            if line.startswith("v "):
                east, north, height = map(float, line.split()[1:4])
                out.write(f"v {(east - 7125) * 100:.5f} {(north - 4375) * 100:.5f} {(height - 12) * 100:.5f}\n")
            elif line.startswith("mtllib "):
                continue
            else:
                out.write(line)


def build():
    meshes = sorted(SOURCE.glob("*_L17_*.obj"))
    if len(meshes) != 4:
        raise RuntimeError(f"Expected four city meshes under {SOURCE}, found {len(meshes)}")
    fallback = material("M_HelsinkiUntextured", None)
    load_level = LEVELS.load_level if ASSETS.does_asset_exist(MAP) else LEVELS.new_level
    if not load_level(MAP):
        raise RuntimeError(f"Cannot open {MAP}")
    actors = {actor.get_actor_label(): actor for actor in ACTORS.get_all_level_actors()}
    east, north, elevation = json.loads(GRID.read_text(encoding="utf-8"))["sourceOriginM"]
    # OBJ importer flips Y. The local mesh origin stays fixed so reimports can reuse it.
    origin = unreal.Vector((7125 - east) * 100, (north - 4375) * 100, (12 - elevation) * 100)
    with tempfile.TemporaryDirectory(prefix="blaze-helsinki-") as tmp:
        for i, src in enumerate(meshes):
            name = f"HelsinkiTile{i}"
            mesh_path = Path(tmp) / f"{name}.obj"
            prepare(src, mesh_path)
            texture_path = src.with_name(f"{src.stem}_0.jpg")
            texture = import_file(texture_path, f"T_{name}")[0]
            finish = material(f"M_{name}", texture)
            options = unreal.FbxImportUI()
            options.import_mesh = True
            options.import_materials = False
            options.import_textures = False
            options.automated_import_should_detect_type = False
            options.mesh_type_to_import = unreal.FBXImportType.FBXIT_STATIC_MESH
            options.static_mesh_import_data.combine_meshes = True
            options.static_mesh_import_data.auto_generate_collision = False
            imported = import_file(mesh_path, name, options)
            mesh = next(asset for asset in imported if isinstance(asset, unreal.StaticMesh))
            for slot, entry in enumerate(mesh.static_materials):
                mesh.set_material(slot, fallback if "untextured" in str(entry.material_slot_name) else finish)
            ASSETS.save_loaded_asset(mesh)
            actor = actors.get(name) or ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector())
            actor.set_actor_label(name)
            actor.set_actor_location(origin, False, False)
            actor.static_mesh_component.set_static_mesh(mesh)
            actor.static_mesh_component.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
            unreal.log(f"{name} bounds: {actor.get_actor_bounds(False)}")
    if "Helsinki Sun" not in actors:
        sun = ACTORS.spawn_actor_from_class(unreal.DirectionalLight, unreal.Vector(), unreal.Rotator(0, -45, -32))
        sun.set_actor_label("Helsinki Sun")
        light = sun.get_component_by_class(unreal.DirectionalLightComponent)
        light.set_mobility(unreal.ComponentMobility.MOVABLE)
        light.set_intensity(4)
        sky_light = ACTORS.spawn_actor_from_class(unreal.SkyLight, unreal.Vector())
        light = sky_light.get_component_by_class(unreal.SkyLightComponent)
        light.set_mobility(unreal.ComponentMobility.MOVABLE)
        light.set_editor_property("real_time_capture", True)
        ACTORS.spawn_actor_from_class(unreal.SkyAtmosphere, unreal.Vector())
    if not LEVELS.save_current_level():
        raise RuntimeError(f"Cannot save {MAP}")
    unreal.log(f"Built {MAP}")


build()

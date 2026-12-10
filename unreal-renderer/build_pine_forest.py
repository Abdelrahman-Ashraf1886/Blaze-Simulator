"""Build the packaged Pine Forest level from the Blender export."""
import json
import math
import os
from pathlib import Path

import unreal

SOURCE = Path(os.environ["BLAZE_FOREST_EXPORT"])
MAP = "/Game/Blaze/Worlds/PineForest"
CONTENT = "/Game/Blaze/PineForest"
TOOLS = unreal.AssetToolsHelpers.get_asset_tools()
ASSETS = unreal.EditorAssetLibrary
MATERIALS = unreal.MaterialEditingLibrary
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
EDITOR = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem)
MATERIAL_KEYS = (
    ("fir_sapling_branches", "fir_bark"), ("fir_dead_branches", "fir_bark"),
    ("pine_dead_branches", "pine_bark"), ("forest_ground", "forest_ground_04"),
    ("pine_twig", "pine_twig"), ("fir_twig", "fir_twig"),
    ("pine_trunk_01", "pine_trunk_01"), ("pine_trunk_02", "pine_trunk_02"),
    ("fir_trunk_03", "fir_trunk_03"),
    ("pine_bark", "pine_bark"), ("fir_bark", "fir_bark"),
    ("grass", "grass_medium_01"), ("fern", "fern_02"),
    ("rock", "rock_moss_set_01"), ("moss", "rock_moss_set_01"),
)
MODELS = {
    "Grass": "grass_medium_01", "Fern": "fern_02",
    "Rock": "rock_moss_set_01", "Moss": "rock_moss_set_01",
}
CACHE = {}


def import_asset(filename, folder, name):
    asset_path = f"{folder}/{name}"
    if ASSETS.does_asset_exist(asset_path):
        return ASSETS.load_asset(asset_path)
    task = unreal.AssetImportTask()
    task.filename = str(filename)
    task.destination_path = folder
    task.destination_name = name
    task.automated = True
    task.save = True
    if filename.suffix.lower() == ".obj":
        options = unreal.FbxImportUI()
        options.import_materials = False
        options.import_textures = False
        options.automated_import_should_detect_type = False
        options.mesh_type_to_import = unreal.FBXImportType.FBXIT_STATIC_MESH
        options.static_mesh_import_data.auto_generate_collision = False
        task.options = options
    TOOLS.import_asset_tasks([task])
    expected = unreal.StaticMesh if filename.suffix.lower() == ".obj" else unreal.Texture2D
    asset = next((item for item in task.get_objects() if isinstance(item, expected)), None)
    if not asset:
        raise RuntimeError(f"No {expected.__name__} imported from {filename}")
    return asset


def get_material(raw_name, model, texture_folder):
    key = MODELS.get(model) or next((key for prefix, key in MATERIAL_KEYS if raw_name.startswith(prefix)), "forest_ground_04")
    if key in CACHE:
        return CACHE[key]
    name = f"M_{key}"
    folder = f"{CONTENT}/Materials"
    path = f"{folder}/{name}"
    asset = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset(
        name, folder, unreal.Material, unreal.MaterialFactoryNew()
    )
    MATERIALS.delete_all_material_expressions(asset)
    maps = [
        ("diff", unreal.MaterialProperty.MP_BASE_COLOR, "RGB", unreal.MaterialSamplerType.SAMPLERTYPE_COLOR),
        ("nor_gl", unreal.MaterialProperty.MP_NORMAL, "RGB", unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL),
        ("rough", unreal.MaterialProperty.MP_ROUGHNESS, "R", unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR),
        ("alpha", unreal.MaterialProperty.MP_OPACITY_MASK, "R", unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR),
    ]
    for index, (suffix, prop, output, sampler) in enumerate(maps):
        filename = texture_folder / f"{key}_{suffix}.png"
        if not filename.is_file():
            if suffix == "diff":
                raise RuntimeError(f"Missing source color texture {filename}")
            continue
        texture = import_asset(filename, f"{CONTENT}/Textures", filename.stem)
        if suffix != "diff":
            texture.set_editor_property("srgb", False)
        if suffix == "nor_gl":
            texture.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_NORMALMAP)
            texture.set_editor_property("flip_green_channel", True)
        texture.set_editor_property("max_texture_size", 2048)
        ASSETS.save_loaded_asset(texture)
        node = MATERIALS.create_material_expression(asset, unreal.MaterialExpressionTextureSample, -400, index * 220)
        node.set_editor_property("texture", texture)
        node.set_editor_property("sampler_type", sampler)
        if suffix == "alpha":
            asset.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
            asset.set_editor_property("two_sided", True)
        if not MATERIALS.connect_material_property(node, output, prop):
            raise RuntimeError(f"Could not connect {filename} to {prop}")
    MATERIALS.recompile_material(asset)
    ASSETS.save_loaded_asset(asset)
    CACHE[key] = asset
    return asset


def add_foliage(name, mesh, records):
    folder = f"{CONTENT}/Foliage"
    path = f"{folder}/FT_{name}"
    foliage = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset(
        f"FT_{name}", folder, unreal.FoliageType_InstancedStaticMesh, unreal.FoliageType_InstancedStaticMeshFactory()
    )
    if not foliage:
        raise RuntimeError(f"Cannot create foliage type {name}")
    foliage.set_editor_property("mesh", mesh)
    foliage.set_editor_property("cull_distance", unreal.Int32Interval(8000, 16000) if "Pine" in name or "Fir" in name
                                else unreal.Int32Interval(3500, 6500))
    ASSETS.save_loaded_asset(foliage)
    transforms = [
        unreal.Transform(location=unreal.Vector(100 * x, -100 * y, 100 * z),
                         rotation=unreal.Rotator(yaw=-math.degrees(heading)), scale=unreal.Vector(*scale))
        for (x, y, z), heading, scale in records
    ]
    unreal.InstancedFoliageActor.add_instances(EDITOR.get_editor_world(), foliage, transforms)
    unreal.log(f"Placed {len(transforms)} {name} instances")


def build():
    load_level = LEVELS.load_level if ASSETS.does_asset_exist(MAP) else LEVELS.new_level
    if not load_level(MAP):
        raise RuntimeError(f"Cannot open {MAP}")
    if any(actor.get_actor_label() == "Poly Haven terrain" for actor in ACTORS.get_all_level_actors()):
        raise RuntimeError(f"{MAP} is already built")
    manifest = json.loads((SOURCE / "forest.json").read_text(encoding="utf-8"))
    textures = Path(manifest["textures"])
    imported = {}
    for entry in manifest["meshes"]:
        name = entry["name"]
        mesh = import_asset(SOURCE / f"{name}.obj", f"{CONTENT}/Meshes", name)
        materials = entry["materials"]
        for slot, material in enumerate(mesh.static_materials):
            key = str(material.material_slot_name)
            value = materials.get(key, list(materials.values())[min(slot, len(materials) - 1)])
            mesh.set_material(slot, get_material(value, name, textures))
        ASSETS.save_loaded_asset(mesh)
        imported[name] = mesh
    ground = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector())
    ground.set_actor_label("Poly Haven terrain")
    ground.static_mesh_component.set_static_mesh(imported["Ground"])
    ground.static_mesh_component.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
    for name, records in manifest["placement"].items():
        if records:
            add_foliage(name, imported[name], records)
    sun = ACTORS.spawn_actor_from_class(unreal.DirectionalLight, unreal.Vector(), unreal.Rotator(0, -28, -58))
    sun_light = sun.get_component_by_class(unreal.DirectionalLightComponent)
    sun_light.set_mobility(unreal.ComponentMobility.MOVABLE)
    sun_light.set_intensity(5.2)
    sun_light.set_editor_property("atmosphere_sun_light", True)
    sky = ACTORS.spawn_actor_from_class(unreal.SkyLight, unreal.Vector())
    sky_light = sky.get_component_by_class(unreal.SkyLightComponent)
    sky_light.set_mobility(unreal.ComponentMobility.MOVABLE)
    sky_light.set_editor_property("real_time_capture", True)
    ACTORS.spawn_actor_from_class(unreal.SkyAtmosphere, unreal.Vector())
    fog = ACTORS.spawn_actor_from_class(unreal.ExponentialHeightFog, unreal.Vector())
    fog.get_component_by_class(unreal.ExponentialHeightFogComponent).set_fog_density(0.009)
    if not LEVELS.save_current_level():
        raise RuntimeError(f"Cannot save {MAP}")
    unreal.log(f"Built {MAP}")


build()

"""UE 5.6 Python commandlet. Assemble a streaming level from the Blender stage."""

import math
from pathlib import Path
import sys

import unreal

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts/alamein/world"))
from campus_mesh import pose
from verify_campus import DEFAULT, check, check_bounds, ue_location

MAP = "/Game/Blaze/Worlds/Alamein"
ART = "/Game/Blaze/Alamein"
OWNER = "BlazeCampusGenerated"
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
ASSETS = unreal.EditorAssetLibrary
TOOLS = unreal.AssetToolsHelpers.get_asset_tools()
SHADER = unreal.MaterialEditingLibrary


def settings(obj, **values):
    for prop, value in values.items():
        obj.set_editor_property(prop, value)
    return obj


def save(asset):
    if not ASSETS.save_loaded_asset(asset, only_if_is_dirty=False):
        raise RuntimeError("Failed to save " + asset.get_path_name())


def imported(filename, folder, kind, options=None):
    task = settings(
        unreal.AssetImportTask(),
        filename=str(DEFAULT / filename),
        destination_path=ART + "/" + folder,
        automated=True,
        replace_existing=True,
        replace_existing_settings=True,
        save=False,
    )
    if options:
        settings(task, options=options)
    TOOLS.import_asset_tasks([task])
    found = [asset for asset in task.get_objects() if isinstance(asset, kind)]
    if len(found) != 1:
        raise RuntimeError("Expected one imported asset from " + filename)
    return found[0]


def surface(name, values):
    folder = ART + "/Materials"
    path = folder + "/M_" + name
    mat = (
        ASSETS.load_asset(path)
        if ASSETS.does_asset_exist(path)
        else TOOLS.create_asset("M_" + name, folder, unreal.Material, unreal.MaterialFactoryNew())
    )
    SHADER.delete_all_material_expressions(mat)
    clear = values["opacity"] < 1
    settings(
        mat,
        blend_mode=unreal.BlendMode.BLEND_TRANSLUCENT if clear else unreal.BlendMode.BLEND_OPAQUE,
        two_sided=clear,
    )

    def connect(prop, expr, pos, **params):
        node = SHADER.create_material_expression(mat, expr, -360, 220 * pos)
        settings(node, **params)
        if not SHADER.connect_material_property(node, "", getattr(unreal.MaterialProperty, "MP_" + prop)):
            raise RuntimeError(name + " " + prop)

    for n, channel in enumerate(("Color", "Normal")):
        if channel not in values:
            continue
        tex = imported(name + "_" + channel + ".png", "Textures", unreal.Texture2D)
        normal = channel == "Normal"
        settings(
            tex,
            srgb=not normal,
            flip_green_channel=normal,
            compression_settings=(
                unreal.TextureCompressionSettings.TC_NORMALMAP
                if normal
                else unreal.TextureCompressionSettings.TC_DEFAULT
            ),
        )
        save(tex)
        connect(
            "NORMAL" if normal else "BASE_COLOR",
            unreal.MaterialExpressionTextureSample,
            n,
            texture=tex,
            sampler_type=(
                unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
                if normal
                else unreal.MaterialSamplerType.SAMPLERTYPE_COLOR
            ),
        )
    if "Color" not in values:
        connect(
            "BASE_COLOR",
            unreal.MaterialExpressionConstant3Vector,
            0,
            constant=unreal.LinearColor(*values["linear"], 1),
        )
    connect("ROUGHNESS", unreal.MaterialExpressionConstant, 2, r=values["roughness"])
    connect("METALLIC", unreal.MaterialExpressionConstant, 3, r=values["metal"])
    if clear:
        connect("OPACITY", unreal.MaterialExpressionConstant, 4, r=values["opacity"])
    if values["emission"]:
        connect(
            "EMISSIVE_COLOR",
            unreal.MaterialExpressionConstant3Vector,
            5,
            constant=unreal.LinearColor(*(c * values["emission"] for c in values["linear"]), 1),
        )
    SHADER.recompile_material(mat)
    save(mat)
    return mat


def geometry(record, materials):
    name = record["name"]
    opts = settings(
        unreal.FbxImportUI(),
        automated_import_should_detect_type=False,
        mesh_type_to_import=unreal.FBXImportType.FBXIT_STATIC_MESH,
        import_as_skeletal=False,
        import_mesh=True,
        import_materials=False,
        import_textures=False,
        import_animations=False,
    )
    settings(
        opts.get_editor_property("static_mesh_import_data"),
        combine_meshes=True,
        auto_generate_collision=False,
        generate_lightmap_u_vs=False,
        build_nanite=False,
        convert_scene=False,
        convert_scene_unit=False,
        transform_vertex_to_absolute=True,
    )
    mesh = imported(name + ".fbx", "Meshes", unreal.StaticMesh, opts)
    bounds = mesh.get_bounding_box()

    def xyz(v):
        return (v.x, v.y, v.z)

    check_bounds(record, xyz(bounds.min), xyz(bounds.max))
    # Slot order is importer-dependent. Never paint a pane or a wing by index.
    wanted = set(record["slots"])
    for index, slot in enumerate(mesh.get_editor_property("static_materials")):
        original = str(slot.get_editor_property("imported_material_slot_name"))
        if original not in wanted:
            original = str(slot.get_editor_property("material_slot_name"))
        if original not in wanted:
            raise RuntimeError(f"{name}: unexpected material {original}")
        mesh.set_material(index, materials[original])
        wanted.remove(original)
    if wanted:
        raise RuntimeError(f"{name}: missing slots {wanted}")
    save(mesh)
    return mesh


def actor(cls, name, location, rotation=None, tags=()):
    obj = ACTORS.spawn_actor_from_class(cls, unreal.Vector(*location), rotation or unreal.Rotator())
    obj.set_actor_label(name)
    settings(obj, tags=[unreal.Name(tag) for tag in (OWNER, *tags)])
    return obj


def lighting(marker):
    sun = actor(
        unreal.DirectionalLight,
        "Alamein daylight",
        (0, 0, 8000),
        unreal.Rotator(0, -46, -107),
        tags=(marker,),
    )
    light = sun.get_component_by_class(unreal.DirectionalLightComponent)
    light.set_mobility(unreal.ComponentMobility.MOVABLE)
    light.set_intensity(4.2)
    settings(light, atmosphere_sun_light=True, dynamic_shadow_distance_movable_light=30000)
    actor(unreal.SkyAtmosphere, "Coastal atmosphere", (0, 0, 0))
    sky = actor(unreal.SkyLight, "Sky bounce", (0, 0, 3000))
    skylight = sky.get_component_by_class(unreal.SkyLightComponent)
    skylight.set_mobility(unreal.ComponentMobility.MOVABLE)
    skylight.set_intensity(1.15)
    settings(skylight, real_time_capture=True)
    fog = actor(unreal.ExponentialHeightFog, "Coastal haze", (0, 0, 0))
    haze = fog.get_component_by_class(unreal.ExponentialHeightFogComponent)
    haze.set_fog_density(0.004)
    haze.set_start_distance(8500)
    for i, (x, y, z, size, intensity) in enumerate(
        (
            (0, 3, 4.45, 520, 850),
            (2, 12, 4.49, 680, 1340),
            (-6, 18, 4.49, 550, 920),
            (-7, 29, 23.8, 950, 3600),
            (0, 10, 23.7, 640, 2800),
        )
    ):
        obj = actor(
            unreal.RectLight, "B1 light " + str(i), ue_location(pose((x, y, z))), unreal.Rotator(0, -90, 0)
        )
        component = obj.get_component_by_class(unreal.RectLightComponent)
        component.set_mobility(unreal.ComponentMobility.MOVABLE)
        component.set_intensity(intensity)
        settings(
            component, source_width=float(size), source_height=float(size) * 0.67, attenuation_radius=2600.0
        )


def main():
    stage = check()
    # Use the legacy static-mesh importer, whose per-task axis flags are set
    # above. Validate every asset before replacing any actors on an existing map.
    world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
    unreal.SystemLibrary.execute_console_command(world, "Interchange.FeatureFlags.Import.FBX 0")
    mats = {k: surface(k, v) for k, v in stage["materials"].items()}
    assets = [(rec, geometry(rec, mats)) for rec in stage["assets"]]
    if ASSETS.does_asset_exist(MAP):
        if not LEVELS.load_level(MAP):
            raise RuntimeError("Cannot load " + MAP)
        generated = [
            a for a in ACTORS.get_all_level_actors() if unreal.Name(OWNER) in a.get_editor_property("tags")
        ]
        if not generated:
            raise RuntimeError("Refusing to overwrite an unrelated Alamein level")
        for obj in generated:
            if not ACTORS.destroy_actor(obj):
                raise RuntimeError("Could not remove a prior generated actor")
    elif not LEVELS.new_level(MAP, False):
        raise RuntimeError("Cannot create " + MAP)
    for rec, mesh in assets:
        moving = rec["name"] == "Coach1237"
        obj = actor(
            unreal.StaticMeshActor,
            rec["name"],
            ue_location(rec["enu"]),
            unreal.Rotator(0, 0, -math.degrees(rec["yaw"])),
            ("BlazeCoach1237",) if moving else (),
        )
        comp = obj.get_component_by_class(unreal.StaticMeshComponent)
        if moving:
            comp.set_mobility(unreal.ComponentMobility.MOVABLE)
        comp.set_static_mesh(mesh)
        comp.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
        comp.set_simulate_physics(False)
        if comp.get_editor_property("static_mesh") != mesh:
            raise RuntimeError("Mesh assignment failed: " + rec["name"])
    lighting("BlazeCampusV8_" + stage["digest"])
    if not LEVELS.save_current_level():
        raise RuntimeError("Cannot save " + MAP)
    unreal.log(f'Built {MAP}, {len(assets)} visual groups, source {stage["digest"]}')


if __name__ == "__main__":
    main()

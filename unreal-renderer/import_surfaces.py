"""Build the tiled surface materials from Poly Haven CC0 texture maps."""
import os
import unreal

ROOT = "/Game/Blaze/Surfaces"
SOURCES = os.environ["BLAZE_SURFACE_SOURCES"]
LIB = unreal.MaterialEditingLibrary
TOOLS = unreal.AssetToolsHelpers.get_asset_tools()

for name, source, tile_cm in (
    ("Concrete", "concrete_floor_01", 200.0),
    ("Asphalt", "asphalt_track", 350.0),
    ("ForestSoil", "forest_ground_04", 200.0),
):
    folder = f"{ROOT}/{name}"
    material_path = f"{folder}/M_{name}"
    material = unreal.EditorAssetLibrary.load_asset(material_path) if unreal.EditorAssetLibrary.does_asset_exist(material_path) else TOOLS.create_asset(f"M_{name}", folder, unreal.Material, unreal.MaterialFactoryNew())
    LIB.delete_all_material_expressions(material)
    position = LIB.create_material_expression(material, unreal.MaterialExpressionWorldPosition, -1100, 0)
    xy = LIB.create_material_expression(material, unreal.MaterialExpressionComponentMask, -900, 0)
    xy.set_editor_property("r", True)
    xy.set_editor_property("g", True)
    mask_input = LIB.get_material_expression_input_names(xy)[0]
    if not LIB.connect_material_expressions(position, "XYZ", xy, mask_input):
        if not LIB.connect_material_expressions(position, "", xy, mask_input):
            raise RuntimeError("Could not connect absolute world position to XY mask")
    tile = LIB.create_material_expression(material, unreal.MaterialExpressionDivide, -680, 0)
    tile.set_editor_property("const_b", tile_cm)
    if not LIB.connect_material_expressions(xy, "", tile, "A"):
        raise RuntimeError("Could not connect the material tile size")


    for index, (suffix, prop, sampler, compression, srgb) in enumerate((
        ("Diffuse", unreal.MaterialProperty.MP_BASE_COLOR, unreal.MaterialSamplerType.SAMPLERTYPE_COLOR, unreal.TextureCompressionSettings.TC_DEFAULT, True),
        ("nor_dx", unreal.MaterialProperty.MP_NORMAL, unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL, unreal.TextureCompressionSettings.TC_NORMALMAP, False),
        ("Rough", unreal.MaterialProperty.MP_ROUGHNESS, unreal.MaterialSamplerType.SAMPLERTYPE_MASKS, unreal.TextureCompressionSettings.TC_MASKS, False),
    )):
        task = unreal.AssetImportTask()
        task.set_editor_property("filename", os.path.join(SOURCES, f"{source}_{suffix}.jpg"))
        task.set_editor_property("destination_path", folder)
        task.set_editor_property("automated", True)
        task.set_editor_property("replace_existing", True)
        TOOLS.import_asset_tasks([task])
        paths = task.get_editor_property("imported_object_paths")
        if len(paths) != 1:
            raise RuntimeError(f"Import failed for {source}/{suffix}")
        texture = unreal.EditorAssetLibrary.load_asset(paths[0])
        texture.set_editor_property("compression_settings", compression)
        texture.set_editor_property("srgb", srgb)
        unreal.EditorAssetLibrary.save_loaded_asset(texture)
        sample = LIB.create_material_expression(material, unreal.MaterialExpressionTextureSample, -400, index * 280)
        sample.set_editor_property("texture", texture)
        sample.set_editor_property("sampler_type", sampler)
        if not LIB.connect_material_expressions(tile, "", sample, "UVs"):
            raise RuntimeError(f"Could not connect UVs for {source}/{suffix}")
        if not LIB.connect_material_property(sample, "R" if suffix == "Rough" else "RGB", prop):
            raise RuntimeError(f"Could not connect material output for {source}/{suffix}")
    LIB.recompile_material(material)
    unreal.EditorAssetLibrary.save_loaded_asset(material)

"""Create the parameterized Unreal materials used by the Workshop mesh bridge."""
import unreal

LIB = unreal.MaterialEditingLibrary
ASSETS = unreal.EditorAssetLibrary
TOOLS = unreal.AssetToolsHelpers.get_asset_tools()
FOLDER = "/Game/Blaze/Aircraft"
DEFAULT_TEXTURE = ASSETS.load_asset("/Engine/EngineResources/WhiteSquareTexture")

for name, transparent in (("M_ProjectAircraft", False), ("M_ProjectAircraftTranslucent", True)):
    asset_path = f"{FOLDER}/{name}"
    material = ASSETS.load_asset(asset_path) if ASSETS.does_asset_exist(asset_path) else TOOLS.create_asset(
        name, FOLDER, unreal.Material, unreal.MaterialFactoryNew())
    LIB.delete_all_material_expressions(material)
    material.set_editor_property("two_sided", True)
    if transparent:
        material.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT)
        material.set_editor_property("translucency_lighting_mode", unreal.TranslucencyLightingMode.TLM_SURFACE_PER_PIXEL_LIGHTING)

    color = LIB.create_material_expression(material, unreal.MaterialExpressionVectorParameter, -620, 0)
    color.set_editor_property("parameter_name", "Tint")
    color.set_editor_property("default_value", unreal.LinearColor(1, 1, 1, 1))
    texture = LIB.create_material_expression(material, unreal.MaterialExpressionTextureSampleParameter2D, -620, 250)
    texture.set_editor_property("parameter_name", "Albedo")
    texture.set_editor_property("texture", DEFAULT_TEXTURE)
    multiply = LIB.create_material_expression(material, unreal.MaterialExpressionMultiply, -280, 0)
    if not LIB.connect_material_expressions(color, "", multiply, "A"):
        raise RuntimeError("Tint input")
    if not LIB.connect_material_expressions(texture, "RGB", multiply, "B"):
        raise RuntimeError("Albedo input")
    if not LIB.connect_material_property(multiply, "", unreal.MaterialProperty.MP_BASE_COLOR):
        raise RuntimeError("Base color output")

    for y, (parameter, default, prop) in enumerate((
        ("Roughness", 0.6, unreal.MaterialProperty.MP_ROUGHNESS),
        ("Metallic", 0.0, unreal.MaterialProperty.MP_METALLIC),
        *((("Opacity", 1.0, unreal.MaterialProperty.MP_OPACITY),) if transparent else ()),
    )):
        node = LIB.create_material_expression(material, unreal.MaterialExpressionScalarParameter, -300, 230 + y * 120)
        node.set_editor_property("parameter_name", parameter)
        node.set_editor_property("default_value", default)
        if not LIB.connect_material_property(node, "", prop):
            raise RuntimeError(parameter)
    LIB.recompile_material(material)
    if not ASSETS.save_loaded_asset(material):
        raise RuntimeError(f"Cannot save {name}")

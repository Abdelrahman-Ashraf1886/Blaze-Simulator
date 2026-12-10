"""Build an editable Warehouse map and export the collider transforms used by Blaze."""
import json
import os
from pathlib import Path
import random

import unreal

MAP = "/Game/Blaze/Worlds/WarehouseHangar"
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
ASSETS = unreal.EditorAssetLibrary
TOOLS = unreal.AssetToolsHelpers.get_asset_tools()
SHADER = unreal.MaterialEditingLibrary
CUBE = ASSETS.load_asset("/Engine/BasicShapes/Cube.Cube")
CONCRETE = ASSETS.load_asset("/Game/Blaze/Surfaces/Concrete/M_Concrete")
ROOT = Path(__file__).resolve().parents[1]
COLLIDER = unreal.Name("BlazeCollider")
PALETTE = {}


def material(name, color, emissive=False):
    folder = "/Game/Blaze/Worlds/Materials"
    asset = ASSETS.load_asset(f"{folder}/{name}") if ASSETS.does_asset_exist(f"{folder}/{name}") else TOOLS.create_asset(
        name, folder, unreal.Material, unreal.MaterialFactoryNew()
    )
    SHADER.delete_all_material_expressions(asset)
    node = SHADER.create_material_expression(asset, unreal.MaterialExpressionConstant3Vector)
    node.set_editor_property("constant", unreal.LinearColor(*color, 1))
    surface = unreal.MaterialProperty.MP_EMISSIVE_COLOR if emissive else unreal.MaterialProperty.MP_BASE_COLOR
    if not SHADER.connect_material_property(node, "", surface):
        raise RuntimeError(name)
    SHADER.recompile_material(asset)
    ASSETS.save_loaded_asset(asset)
    return asset


def box(name, position, size, finish, collider=False):
    actor = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector(*position))
    actor.set_actor_label(name)
    actor.set_actor_scale3d(unreal.Vector(*(n / 100 for n in size)))
    mesh = actor.get_component_by_class(unreal.StaticMeshComponent)
    mesh.set_static_mesh(CUBE)
    mesh.set_material(0, finish)
    mesh.set_collision_enabled(unreal.CollisionEnabled.QUERY_AND_PHYSICS if collider else unreal.CollisionEnabled.NO_COLLISION)
    if collider:
        actor.set_editor_property("tags", [COLLIDER])
    return actor


def export_colliders():
    obstacles = []
    for actor in ACTORS.get_all_level_actors():
        if COLLIDER not in actor.get_editor_property("tags"):
            continue
        p = actor.get_actor_location()
        s = actor.get_actor_scale3d()
        if actor.get_actor_rotation() != unreal.Rotator():
            raise ValueError(f"Expected an axis-aligned box: {actor.get_actor_label()}")
        obstacles.append({
            "id": actor.get_actor_label(),
            "center": [round(p.x / 100, 6), round(-p.y / 100, 6), round(p.z / 100, 6)],
            "size": [round(s.x, 6), round(s.y, 6), round(s.z, 6)],
        })
    obstacles.sort(key=lambda obstacle: obstacle["id"])
    if len({o["id"] for o in obstacles}) != len(obstacles):
        raise ValueError("Duplicate warehouse collider IDs")
    if not obstacles:
        raise ValueError("Warehouse has no tagged collision geometry")
    (ROOT / "src/domain/warehouse-colliders.json").write_text(json.dumps(obstacles, indent=2) + "\n", encoding="utf-8")


def build():
    if ASSETS.does_asset_exist(MAP):
        raise RuntimeError("Warehouse already exists. Open it and run this script with BLAZE_WAREHOUSE_EXPORT_ONLY=1 to update the colliders.")
    if not LEVELS.new_level(MAP):
        raise RuntimeError(f"Cannot create {MAP}")
    for name, color in (
        ("Steel", (.028, .07, .21)), ("Beam", (.75, .24, .024)),
        ("Deck", (.22, .25, .26)), ("Carton", (.36, .198, .075)),
        ("Wall", (.27, .32, .35)), ("Paint", (.91, .67, .08)),
    ):
        PALETTE[name] = material(name, color)
    PALETTE["Lamp"] = material("Lamp", (3.1, 2.9, 2.7), True)
    box("Concrete slab", (0, 0, -20), (26000, 26000, 40), CONCRETE)
    box("North wall", (0, -4500, 510), (12060, 55, 1020), PALETTE["Wall"], True)
    box("South wall", (0, 4500, 510), (12060, 55, 1020), PALETTE["Wall"], True)
    box("Back wall", (-6000, 0, 510), (55, 9000, 1020), PALETTE["Wall"], True)
    box("Loading bay boundary", (6000, 0, 510), (55, 9000, 1020), PALETTE["Wall"], True)
    for side in (-1, 1):
        box(f"Aisle line {side}", (0, side * 525, .35), (11700, 13, .7), PALETTE["Paint"])
    box("Roof", (0, 0, 1025), (12060, 9040, 32), PALETTE["Wall"], True)
    randomizer = random.Random(19)
    for row, y in enumerate((-3430, -2250, -1100, 1100, 2250, 3430)):
        for bay, x in enumerate((-4700, -3100, -1500, 100, 1700, 3300, 4900)):
            name = f"Rack {row}-{bay}"
            for sx in (-1, 1):
                for sy in (-1, 1):
                    box(f"{name} upright {sx},{sy}", (x + sx * 343, y + sy * 110, 255),
                        (14, 10, 510), PALETTE["Steel"], True)
            for tier in range(4):
                z = 32 + tier * 148
                box(f"{name} shelf {tier}", (x, y, z), (700, 230, 12), PALETTE["Deck"], True)
                for side in (-1, 1):
                    box(f"{name} rail {tier},{side}", (x, y + side * 109, z), (700, 10, 13), PALETTE["Beam"])
                for slot in range(-2, 3):
                    if randomizer.random() > .8:
                        continue
                    h = randomizer.randint(35, 80)
                    box(f"{name} carton {tier},{slot}", (x + slot * 128, y, z + 6 + h / 2),
                        (105, randomizer.randint(55, 128), h), PALETTE["Carton"], True)
    for index, y in enumerate((-3600, -2100, 2100, 3600)):
        box(f"Loading crate {index}", (5480, y, 85), (290, 250, 170), PALETTE["Carton"], True)

    for x in (-5100, -3400, -1700, 0, 1700, 3400, 5100):
        box(f"Roof truss {x}", (x, 0, 985), (26, 8970, 45), PALETTE["Steel"])
        for y in (-3750, -2250, -750, 750, 2250, 3750):
            box(f"Luminaire {x},{y}", (x, y, 945), (245, 75, 12), PALETTE["Lamp"])
            light = ACTORS.spawn_actor_from_class(unreal.RectLight, unreal.Vector(x, y, 930), unreal.Rotator(0, -90, 0))
            component = light.get_component_by_class(unreal.RectLightComponent)
            component.set_mobility(unreal.ComponentMobility.MOVABLE)
            component.set_intensity(155)
            component.set_attenuation_radius(2400)
            component.set_source_width(240)
            component.set_source_height(65)
            component.set_editor_property("cast_shadows", False)
    if not LEVELS.save_current_level():
        raise RuntimeError(f"Could not save {MAP}")


if os.environ.get("BLAZE_WAREHOUSE_EXPORT_ONLY") == "1":
    if not LEVELS.load_level(MAP):
        raise RuntimeError(f"Cannot load {MAP}")
else:
    build()
export_colliders()

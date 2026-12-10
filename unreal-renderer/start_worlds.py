"""Author a modular City Streets blockout and a matching Forest Landscape source grid."""
from pathlib import Path
import json
import math
import struct
import unreal

ROOT = Path(__file__).resolve().parent
LEVEL = "/Game/Blaze/WorldDrafts/CityStreets"
LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
ASSETS = unreal.EditorAssetLibrary
CUBE = ASSETS.load_asset("/Engine/BasicShapes/Cube.Cube")
ASPHALT = ASSETS.load_asset("/Game/Blaze/Surfaces/Asphalt/M_Asphalt")
CONCRETE = ASSETS.load_asset("/Game/Blaze/Surfaces/Concrete/M_Concrete")
WALL = ASSETS.load_asset("/Game/Blaze/Worlds/Materials/Wall")
GLASS = ASSETS.load_asset("/Game/Blaze/Worlds/Materials/Steel")
PAINT = ASSETS.load_asset("/Game/Blaze/Worlds/Materials/Paint")


def block(name, center, size, material, collides=False):
    actor = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector(*center))
    actor.set_actor_label(name)
    actor.set_actor_scale3d(unreal.Vector(*(length / 100 for length in size)))
    mesh = actor.get_component_by_class(unreal.StaticMeshComponent)
    mesh.set_static_mesh(CUBE)
    mesh.set_material(0, material)
    mesh.set_collision_enabled(unreal.CollisionEnabled.QUERY_AND_PHYSICS if collides else unreal.CollisionEnabled.NO_COLLISION)
    if collides:
        actor.set_editor_property("tags", [unreal.Name("BlazeCollider")])
    return actor


if not ASSETS.does_asset_exist(LEVEL):
    if not LEVELS.new_level(LEVEL):
        raise RuntimeError(f"Cannot create {LEVEL}")
    block("Asphalt grid", (0, 0, -30), (24000, 20000, 60), ASPHALT)
    for ix, x in enumerate((-8500, -3000, 3000, 8500)):
        for iy, y in enumerate((-6400, 0, 6400)):
            block(f"Sidewalk block {ix}-{iy}", (x, y, 7), (4100, 4800, 14), CONCRETE, True)
            for sx in (-1, 1):
                name = f"Building {ix}-{iy}-{sx}"
                px = x + sx * 940
                floors = 3 + (ix * 3 + iy + sx) % 5
                height = floors * 330
                block(name, (px, y, height / 2 + 14), (1670, 3450, height), WALL, True)
                for side in (-1, 1):
                    for floor in range(floors):
                        z = 210 + floor * 330
                        for window in (-2, -1, 0, 1, 2):
                            block(f"{name} glazing {side},{floor},{window}", (px + window * 271, y + side * 1727, z),
                                  (156, 7, 182), GLASS)
    for y in (-3200, 3200):
        for x in range(-11200, 11500, 690):
            if abs(x) < 1000:
                continue
            block(f"Lane stripe {x},{y}", (x, y, .5), (300, 12, 1), PAINT)
    sun = ACTORS.spawn_actor_from_class(unreal.DirectionalLight, unreal.Vector(), unreal.Rotator(0, -53, -37))
    light = sun.get_component_by_class(unreal.DirectionalLightComponent)
    light.set_mobility(unreal.ComponentMobility.MOVABLE)
    light.set_intensity(3.0)
    ACTORS.spawn_actor_from_class(unreal.SkyAtmosphere, unreal.Vector())
    if not LEVELS.save_current_level():
        raise RuntimeError(f"Cannot save {LEVEL}")

out = ROOT / "WorldSources" / "Forest"
out.mkdir(parents=True, exist_ok=True)
samples, heights = [], []
for row in range(127):
    y = (63 - row) * 2
    for column in range(127):
        x = (column - 63) * 2
        clearing = max(0.0, min(1.0, (math.hypot(x, y) - 12) / 38))
        height = clearing**2 * (3.6 + 2.0 * math.sin(x * .073 + y * .086) + 1.4 * math.cos(y * .094))
        sample = round(32768 + height * 128)
        samples.append(sample)
        heights.append((sample - 32768) / 128)
(out / "Forest.r16").write_bytes(struct.pack(f"<{len(samples)}H", *samples))
(out / "heightfield.json").write_text(json.dumps({
    "rows": 127, "columns": 127, "cellSizeM": 2, "cornerM": [-127, -127],
    "heightsM": heights, "friction": 0.65, "restitution": 0.05,
}, separators=(",", ":")) + "\n", encoding="utf-8")

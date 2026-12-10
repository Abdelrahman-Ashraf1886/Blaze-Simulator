"""Apply daylight and shadow fill to the two packaged outdoor levels."""
import unreal

LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
MAPS = (
    ("/Game/Blaze/Worlds/HelsinkiCity", 3.2, 0.004, 3200),
    ("/Game/Blaze/Worlds/PineForest", 3.6, 0.008, 1800),
)
FILLS = (
    ("Blaze sky fill", -54, 116, 1.35, (197, 218, 255)),
    ("Blaze bounce fill", -25, 33, .7, (255, 237, 218)),
)


def light_outdoors(sun_intensity, fog_density, fog_start):
    actors = ACTORS.get_all_level_actors()
    labeled = {actor.get_actor_label(): actor for actor in actors}
    sun = next(actor for actor in actors
               if isinstance(actor, unreal.DirectionalLight) and actor.get_actor_label() not in {fill[0] for fill in FILLS})
    component = sun.get_component_by_class(unreal.DirectionalLightComponent)
    component.set_intensity(sun_intensity)
    component.set_editor_property("atmosphere_sun_light", True)

    for label, pitch, yaw, intensity, color in FILLS:
        fill = labeled.get(label)
        if not fill:
            fill = ACTORS.spawn_actor_from_class(unreal.DirectionalLight, unreal.Vector(), unreal.Rotator(0, pitch, yaw))
            fill.set_actor_label(label)
        light = fill.get_component_by_class(unreal.DirectionalLightComponent)
        light.set_mobility(unreal.ComponentMobility.MOVABLE)
        light.set_cast_shadows(False)
        light.set_intensity(intensity)
        light.set_editor_property("light_color", unreal.Color(*color, 255))
        light.set_editor_property("atmosphere_sun_light", False)

    fog = next((actor for actor in actors if isinstance(actor, unreal.ExponentialHeightFog)), None)
    if not fog:
        fog = ACTORS.spawn_actor_from_class(unreal.ExponentialHeightFog, unreal.Vector())
    fog_light = fog.get_component_by_class(unreal.ExponentialHeightFogComponent)
    fog_light.set_fog_density(fog_density)
    fog_light.set_start_distance(fog_start)
    fog_light.set_fog_inscattering_color(unreal.LinearColor(.55, .63, .68, 1))


if __name__ == "__main__":
    for path, sun, fog, start in MAPS:
        if not LEVELS.load_level(path):
            raise RuntimeError(f"Cannot open {path}")
        light_outdoors(sun, fog, start)
        if not LEVELS.save_current_level():
            raise RuntimeError(f"Cannot save {path}")
        unreal.log(f"Lit {path}")

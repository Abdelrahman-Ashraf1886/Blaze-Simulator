"""Step 14: the campus at night, as a level of its own: CampusV9_Night. Run in the editor when CampusV9_All is finished:

    py "<repo>/unreal-renderer/campus_v9/build_night.py"            copies CampusV9_All anew every time, so run it again after a change there

The materials of windows, lamps and sky read how bright the sun or moon is, so nothing is made twice. CampusV9_All stays as it is.
"""
import importlib, json, math, sys
from pathlib import Path
import unreal
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE)) if str(HERE) not in sys.path else None
import build_campus as C; importlib.reload(C)
DAY, NIGHT = '/Game/Blaze/Worlds/CampusV9_All', '/Game/Blaze/Worlds/CampusV9_Night'; TAG = 'BlazeCampusV9Night'


def light(name, x, y, z, pitch=-90.0, yaw=0.0, candela=900.0, reach=2300, cone=72.0, warm=3300.0):
    a = C.ACTORS.spawn_actor_from_class(unreal.SpotLight, unreal.Vector(x * 100, -y * 100, z * 100), unreal.Rotator(roll=0, pitch=pitch, yaw=-yaw)); c = a.spot_light_component; c.set_mobility(unreal.ComponentMobility.MOVABLE)
    for k, v in dict(intensity_units=unreal.LightUnits.CANDELAS, intensity=candela, attenuation_radius=reach, outer_cone_angle=cone, inner_cone_angle=cone * .45, use_temperature=True, temperature=warm, cast_shadows=False, max_draw_distance=45000.0, max_distance_fade_range=8000.0, volumetric_scattering_intensity=0.0).items(): c.set_editor_property(k, v)
    a.set_actor_label(name); a.tags = [TAG]; a.set_folder_path('CampusV9/Night')


def main():
    C.LEVELS.load_level(DAY); C.ASSETS.does_asset_exist(NIGHT) and C.ASSETS.delete_asset(NIGHT)
    if not C.LEVELS.new_level_from_template(NIGHT, DAY): raise RuntimeError('The night level could not be made')
    by = {a.get_actor_label(): a for a in C.ACTORS.get_all_level_actors()}; moon = by['V9_Sun']; m = moon.light_component; [m.set_editor_property(k, v) for k, v in dict(intensity=.2, use_temperature=True, temperature=8200.0).items()]; moon.set_actor_rotation(unreal.Rotator(roll=0, pitch=-38, yaw=-60), False)
    by['V9_SkyLight'].light_component.set_editor_property('intensity', 1.6); by['V9_Haze'].component.set_editor_property('fog_inscattering_luminance', unreal.LinearColor(.004, .005, .008, 1))
    for a in by.values():
        if isinstance(a, unreal.PostProcessVolume): s = a.get_editor_property('settings'); s.set_editor_property('override_auto_exposure_bias', True); s.set_editor_property('auto_exposure_bias', 1.9); s.set_editor_property('override_bloom_intensity', True); s.set_editor_property('bloom_intensity', .7); a.set_editor_property('settings', s)
    P = C.DOC['placements']; n = 0
    for x, y, z, *_ in P['street_light']: light('lamp', x, y, z + 8.3, candela=75.0, reach=3200, cone=78.0); n += 1
    for x, y, z, w, *_ in P['entrance']: c, k = math.cos(math.radians(w)), math.sin(math.radians(w)); light('porch', x + k * -1.3, y + c * 1.3, z + 2.85, candela=20.0, reach=1100, cone=80.0, warm=4000.0); n += 1
    for x, y in ((173, 14.5), (185.5, 27), (164, 14.5), (149.5, 29)): d = math.degrees(math.atan2(32.4 - y, 167.3 - x)); light('mosque', x, y, .3, pitch=52.0, yaw=d, candela=42.0, reach=3500, cone=50.0, warm=3000.0); n += 1
    C.LEVELS.save_current_level(); unreal.log(f'V9 night: {n} lights')


if __name__ == '__main__': main()

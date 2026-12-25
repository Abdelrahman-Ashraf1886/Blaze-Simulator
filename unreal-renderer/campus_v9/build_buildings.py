"""Step 13: rooms behind the glass, air conditioners, pipes, stone feet, doors and roof clutter. Run in the editor after build_ground.py:

    py "<repo>/unreal-renderer/campus_v9/build_buildings.py"                       safe to run again: it replaces only its own actors
    py "<repo>/unreal-renderer/campus_v9/build_buildings.py" fresh=glass,meshes    make these again after a change

Shapes and places come from make_buildings.py. None of it has collision, and every V9 position stays as it is.
"""
import importlib, json, sys
from pathlib import Path
import unreal
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE)) if str(HERE) not in sys.path else None
import build_campus as C; importlib.reload(C)
import build_details as D; importlib.reload(D)
NEW = json.loads((HERE / 'fittings/fittings.json').read_text(encoding='utf8')); TAG = 'BlazeCampusV9Fittings'; C.DOC['meshes'].update(NEW['meshes'])
SEEN = dict(ac_split=26000, down_pipe=30000, plinth=30000, plinth_round=30000, entrance_doors=20000, shop_doors=15000, roof_pack=70000, roof_tank=70000, roof_pipes=30000, roof_tray=25000, roof_vent=25000, roof_hatch=40000, roof_dish=35000)          # cm from the camera at which they stop being drawn


def main():
    [C.ACTORS.destroy_actor(a) for a in C.ACTORS.get_all_level_actors() if TAG in [str(t) for t in a.tags]]; shared = {k: C.material(k, v) for k, v in C.DOC['materials'].items() if k in {'glass', 'white', 'dark', 'louvre', 'metal', 'trim', 'kerb', 'frame', 'silver', 'rubber', 'navy', 'concrete'}}; n = 0
    [C.ASSETS.delete_directory(f'{C.ART}/Meshes/{k}') for k in NEW['meshes'] if ('meshes' in C.FRESH or k in C.FRESH) and C.ASSETS.does_directory_exist(f'{C.ART}/Meshes/{k}')]
    for name, rows in NEW['placements'].items(): a, c = C.instances(name, C.mesh(name, shared), rows); a.tags = [TAG]; a.set_folder_path('CampusV9/Fittings'); c.set_cull_distances(int(SEEN[name] * .85), SEEN[name]); c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION); n += len(rows)
    look = D.decal('stain')
    for x, y, z, yaw, long, wide, strength in NEW['stains']:
        a = C.ACTORS.spawn_actor_from_class(unreal.DecalActor, unreal.Vector(x * 100, -y * 100, z * 100), unreal.Rotator(roll=0, pitch=-90, yaw=-(yaw + 90))); d = a.decal; d.set_editor_property('decal_size', unreal.Vector(10, long * 50, wide * 50)); d.set_decal_material(look); d.set_decal_color(unreal.LinearColor(1, 1, 1, strength)); d.set_fade_screen_size(.01); a.set_actor_label('roof_stain'); a.tags = [TAG]; a.set_folder_path('CampusV9/Fittings')
    C.LEVELS.save_current_level(); unreal.log(f'V9 fittings: {n} parts, {len(NEW["stains"])} roof stains')


if __name__ == '__main__': main()

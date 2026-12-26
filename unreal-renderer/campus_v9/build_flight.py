"""The V9 campus as the level that Blaze flights and SITL open: /Game/Blaze/Worlds/AlameinV9. Run in the editor when CampusV9_All is finished:

    py "<repo>/unreal-renderer/campus_v9/build_flight.py"            copies CampusV9_All anew every time, so run it again after a change there

CampusV9_All stays as it is. In the copy the sequence Traffic is gone: the viewer (BlazeCampusTraffic.cpp) moves the same buses and students from the
flight's own paths and clock, so what you see is what the drone can hit. Tags tell the viewer who is who, and which collision file the level belongs to:
it refuses a flight with another one. Build the C++ viewer and cook it afterwards, see README.md.
"""
import hashlib, json, math, sys
from pathlib import Path
HERE = Path(__file__).resolve().parent; ROOT = HERE.parents[1]
SOURCE, MAP = '/Game/Blaze/Worlds/CampusV9_All', '/Game/Blaze/Worlds/AlameinV9'


def digest():
    """SHA-1 of the collision shapes, the same as colliderDigest in electron/main/renderer-control.ts."""
    q = lambda v, scale: math.floor(v * scale + .5); lines = []
    for r in json.loads((ROOT / 'src/domain/campus-v9-colliders.json').read_text(encoding='utf8')):
        x, y, z = r['center']; high = r['size'][2] if r['type'] == 'box' else r['height']; z = (z - high / 2) + high / 2          # as twin-worlds.ts places it
        half = r.get('yaw', 0) / 2; turn = [0, 0, q(math.sin(half), 1e6), q(math.cos(half), 1e6)]; sign = -1 if next(v for v in reversed(turn) if v) < 0 else 1
        size = [v / 2 for v in r['size']] if r['type'] == 'box' else [r['radius'], r['height']]
        lines.append('|'.join(map(str, [r['type'], *(q(v, 1e4) for v in (x, y, z)), *(v * sign for v in turn), *(q(v, 1e4) for v in size)])))
    return hashlib.sha1('\n'.join(sorted(lines)).encode()).hexdigest(), len(lines)


def cook_list():
    """Level and people go into the packaged viewer. Added here, because cooking fails on a level that does not exist yet."""
    ini = HERE.parent / 'Config/DefaultGame.ini'; text = ini.read_text(encoding='utf8'); add = [f'+MapsToCook=(FilePath="{MAP}")', '+DirectoriesToAlwaysCook=(Path="/Game/Blaze/CampusV9/People")']; add = [a for a in add if a not in text]
    if add: ini.write_text(text.rstrip('\n') + '\n' + '\n'.join(add) + '\n', encoding='utf8', newline='\n')
    return len(add)


def main():
    import unreal
    sys.path.insert(0, str(HERE)) if str(HERE) not in sys.path else None; import build_campus as C, build_people as P
    traffic = json.loads((ROOT / 'src/domain/campus-traffic-v9.json').read_text(encoding='utf8'))['levels']; need = {m['id'] for ms in traffic.values() for m in ms}; mark, count = digest()
    unreal.LevelSequenceEditorBlueprintLibrary.close_level_sequence(); C.LEVELS.load_level(SOURCE); C.ASSETS.does_asset_exist(MAP) and C.ASSETS.delete_asset(MAP)
    if not C.LEVELS.new_level_from_template(MAP, SOURCE): raise RuntimeError('The flight level could not be made')
    everyone = C.ACTORS.get_all_level_actors(); by = {a.get_actor_label(): a for a in everyone}; gone = [a for a in everyone if isinstance(a, unreal.LevelSequenceActor)]
    missing = sorted(need - set(by)); wheels = 0
    if missing: raise RuntimeError(f'No body for {missing}. Run build_people.py 30 move and build_life.py on CampusV9_All first')
    for a in gone: C.ACTORS.destroy_actor(a)
    for name in sorted(need):
        a = by[name]; tags = [t for t in a.tags]; tags.append(f'BlazeMover_{name}')
        if name.startswith('student'):
            kind = f"student_{(int(name.split('-')[1]) - 1) % 8 + 1}"; clips = [x for x in (C.ASSETS.load_asset(p) for p in C.ASSETS.list_assets(f'{P.ART}/{kind}', True)) if isinstance(x, unreal.AnimSequence)]
            walk, idle = ([c for c in clips if (c.get_play_length() > 2) == long] for long in (False, True))
            if len(walk) != 1 or len(idle) != 1: raise RuntimeError(f'{kind}: expected one walk and one idle clip, found {[c.get_name() for c in clips]}')
            tags += [f'BlazeWalk_{walk[0].get_path_name()}', f'BlazeIdle_{idle[0].get_path_name()}', f"BlazePace_{round(P.PEOPLE[kind]['walk_speed'] * 1000)}"]
        else:
            for end in ('FL', 'FR', 'RL', 'RR'): w = by[f'{name}_wheel_{end}']; w.tags = [*w.tags, f'BlazeWheel_{end}']; wheels += 1
        a.tags = tags
    sun = by['V9_Sun']; sun.tags = [*[t for t in sun.tags if not str(t).startswith('BlazeCampusV9_')], f'BlazeCampusV9_{mark}']; C.LEVELS.save_current_level()
    marked = [t for a in C.ACTORS.get_all_level_actors() for t in map(str, a.tags) if t.startswith('BlazeCampusV9_')]
    if marked != [f'BlazeCampusV9_{mark}']: raise RuntimeError(f'Source tags: {marked}')
    unreal.log(f'V9 flight level: PASS, {len(need)} movers, {wheels} wheels, {len(gone)} sequence removed, {count} collision shapes, source {mark}, {cook_list()} lines added to DefaultGame.ini')


if __name__ == '__main__': main()

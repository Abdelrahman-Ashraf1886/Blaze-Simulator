"""Compare the Traffic sequence in the editor with src/domain/campus-traffic.json at several moments. Run after build_people.py ... move:

    py "<repo>/unreal-renderer/campus_v9/check_traffic.py"
"""
import math, sys
from pathlib import Path
import unreal
HERE = str(Path(__file__).resolve().parent); sys.path.insert(0, HERE) if HERE not in sys.path else None
import importlib, build_people as B; importlib.reload(B)
E = unreal.LevelSequenceEditorBlueprintLibrary; E.open_level_sequence(unreal.load_asset(B.SEQUENCE)); actors = {a.get_actor_label(): a for a in B.ACTORS.get_all_level_actors() if B.TAG in [str(t) for t in a.tags]}; far = turn = 0; worst = ''; n = 0
for second in (0, 3.4, 30, 40, 75.6, 111.3, 187.7, 279):
    E.set_current_time(round(second * B.FPS)); E.force_update(); exact = round(second * B.FPS) / B.FPS
    for m in B.MOVERS:
        want, yaw = B.place(m, exact); got = actors[m['id']].get_actor_location(); d = math.hypot(got.x - want.x, got.y - want.y); n += 1
        if d > far: far, worst = d, f"{m['id']} at {second} s"
        if m['type'] == 'box': turn = max(turn, abs(math.remainder(actors[m['id']].get_actor_rotation().yaw - yaw.yaw, 360)))
E.close_level_sequence(); unreal.log(f'V9 traffic check: {"PASS" if far < 5 and turn < 2 else "FAIL"}, {n} places compared, worst {far:.1f} cm ({worst}), bus heading within {turn:.2f} degrees')

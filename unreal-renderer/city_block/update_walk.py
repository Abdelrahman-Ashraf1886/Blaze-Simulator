"""Tell Old Town that its people take the steps of a new walk clip, without building the town again. Run in the editor after ../campus_v9/build_people.py 30 walk:

    py "<repo>/unreal-renderer/city_block/update_walk.py"

The people share bodies and clips with the V9 campus. Their tag BlazePace_, the speed of the old clip, becomes BlazeStride_. Animals keep theirs.
"""
import json
from pathlib import Path
import unreal
STRIDE = {k: v['stride_m'] for k, v in json.loads((Path(__file__).resolve().parents[1] / 'campus_v9/people/people.json').read_text(encoding='utf8')).items()}; LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem); ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
LEVELS.load_level('/Game/Blaze/Worlds/OldTown'); people = animals = 0
for a in ACTORS.get_all_level_actors():
    tags = [str(t) for t in a.tags]; walk = next((t for t in tags if t.startswith('BlazeWalk_')), None)
    if not walk: continue
    if '/CampusV9/People/' not in walk: animals += 1; continue
    a.tags = [*[t for t in tags if not t.startswith(('BlazePace_', 'BlazeStride_'))], f"BlazeStride_{round(STRIDE[walk.split('/People/')[1].split('/')[0]] * 1000)}"]; a.modify(); people += 1
LEVELS.save_current_level(); unreal.log(f'Old Town walk: {"PASS" if people else "FAIL"}, {people} people, {animals} animals left as they were')

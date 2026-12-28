"""Measure the walk clips of the eight students as Unreal plays them, after import and compression. Run in the editor after build_people.py 30 walk:

    py "<repo>/unreal-renderer/campus_v9/check_walk.py"

The ball of the foot has to stay in place on the ground from the flat foot until the toes lift. test_walk.py measures the whole shoe, in Blender.
"""
import json, math
from pathlib import Path
import unreal
FLAT, TIP, LONG = .10, .52, 32 / 30          # as in people_walk.py, which only works in Blender
PEOPLE = json.loads((Path(__file__).resolve().parent / 'people/people.json').read_text(encoding='utf8')); A = unreal.EditorAssetLibrary; worst = 0; bad = []
for name, row in PEOPLE.items():
    clip = A.load_asset(f'/Game/Blaze/CampusV9/People/{name}/{name}_Anim'); long = clip.get_play_length(); options = unreal.AnimPoseEvaluationOptions(evaluation_type=unreal.AnimDataEvalType.COMPRESSED); stride = row['stride_m'] * 100
    for side, shift in (('l', 0), ('r', .5)):
        seen = []
        for i in range(61):
            p = FLAT + (TIP - FLAT) * i / 60; pose = unreal.AnimPoseExtensions.get_anim_pose_at_time(clip, (p + shift) % 1 * long, options); q = unreal.AnimPoseExtensions.get_bone_pose(pose, f'ball_{side}', unreal.AnimPoseSpaces.WORLD).translation; seen.append((q.x, q.y + stride * p, q.z))
        slip = max(math.dist(a[:2], seen[0][:2]) for a in seen); high = max(a[2] for a in seen) - min(a[2] for a in seen); worst = max(worst, slip)
        if slip > 1 or high > 1 or abs(long - LONG) > .001: bad.append(f'{name}_{side}: slips {slip:.2f} cm, rises {high:.2f} cm, {long:.3f} s')
[unreal.log_error(b) for b in bad]; unreal.log(f'V9 walk check: {"FAIL" if bad else "PASS"}, {len(PEOPLE)} students, a planted foot moves at most {worst:.2f} cm')

"""Measure the walk of the eight students on their real shoes: how far a planted foot moves over the ground, steps, knees and height.

    python test_walk.py [--blender <blender.exe>]        BLENDER may name it too; about 40 s
    python test_walk.py --before <folder>                the student_N.fbx of version 1.0.0, which held their walk, played as its viewer did

The students walk at 0.9, 1.3 and 1.5 m/s, seen 60 times a second, with the pose set from the distance walked as BlazeCampusTraffic.cpp does. A piece of the
sole counts as planted while it is within 3 mm of the ground.
"""
import json, os, shutil, subprocess, sys
from pathlib import Path
HERE = Path(__file__).resolve().parent; SPEEDS = .9, 1.3, 1.5


def measure():
    import bpy, math, numpy as np
    from mathutils import Matrix
    sys.path.insert(0, str(HERE)); before = Path(sys.argv[sys.argv.index('--before') + 1]) if '--before' in sys.argv else None; doc = json.loads((HERE / 'people/people.json').read_text(encoding='utf8')); bad = []; rows = []
    def check(ok, text): None if ok else bad.append(text)
    for name, row in doc.items():
        bpy.ops.wm.read_factory_settings(use_empty=True); scene = bpy.context.scene; scene.render.fps = 30; file = (before or HERE / 'people') / f'{name}.fbx'; bpy.ops.import_scene.fbx(filepath=str(file))
        rig, body = (next(o for o in scene.objects if o.type == t) for t in ('ARMATURE', 'MESH'))
        if not before:
            bpy.ops.import_scene.fbx(filepath=str(HERE / 'people' / f'{name}_walk.fbx')); other = next(o for o in scene.objects if o.type == 'ARMATURE' and o is not rig)
        else: other = rig
        # A file with bones only has no resting pose, so that comes from the body and the poses from the walk.
        length = lambda o: {b.name: (b.head_local - b.parent.head_local).length for b in o.data.bones if b.parent and b.parent.parent}; a, b = length(rig), length(other); check(set(a) == set(b) and max(abs(a[k] - b[k]) for k in a) < .01, f'{name}: the walk has another skeleton')
        first, last = other.animation_data.action.frame_range; clip = last - first; scale = rig.matrix_world.to_scale().x; W = rig.matrix_world.copy()
        stride = OLD[name] if before else row['stride_m']
        # The shoes with their bone weights, in resting place.
        names = {g.index: g.name for g in body.vertex_groups}; use = [v for v in body.data.vertices if (body.matrix_world @ v.co).z < .11]; rest = np.array([[*(W.inverted() @ body.matrix_world @ v.co), 1] for v in use]); left = np.array([(body.matrix_world @ v.co).x > 0 for v in use]); sole = np.array([(body.matrix_world @ v.co).z < .006 for v in use])
        used = sorted({names[g.group] for v in use for g in v.groups if g.weight > 0}); weight = np.zeros((len(use), len(used)))
        for i, v in enumerate(use):
            for g in v.groups: weight[i, used.index(names[g.group])] = g.weight
        weight /= weight.sum(1, keepdims=True); bind = {b: rig.data.bones[b].matrix_local.inverted() for b in used}
        def pose(phase):
            f = first + phase % 1 * clip; scene.frame_set(int(f), subframe=f - int(f)); M = np.array([np.array(W @ other.pose.bones[b].matrix @ bind[b]) for b in used]); knees = []
            for s in 'lr': up, low = (other.pose.bones[f'{b}_{s}'] for b in ('calf', 'foot')); hip = other.pose.bones[f'thigh_{s}'].head; a, b = up.head - hip, low.head - up.head; knees.append(math.degrees(a.angle(b)) * (1 if (W.to_3x3() @ a.cross(b)).x > 0 else -1))
            return np.einsum('ij,jkl,il->ik', weight, M, rest)[:, :3], knees
        check(np.abs(pose(0)[0] - pose(.99999)[0]).max() < .002, f'{name}: the loop jumps')
        for speed in SPEEDS:
            n = math.ceil(stride / speed * 60 * 1.7); seen = []; knee = []
            for i in range(n): go = speed * i / 60; p, k = pose(go / stride); p[:, 1] -= go; seen.append(p); knee += k
            P = np.array(seen); z = P[..., 2]; planted = (z < .003) & sole; slip = 0; time = []
            for v in np.flatnonzero(planted.any(0)):
                c = np.flatnonzero(np.diff(np.concatenate([[0], planted[:, v].astype(int), [0]])))
                for a, b in zip(c[::2], c[1::2]): q = P[a:b, v, :2]; slip = max(slip, float(np.linalg.norm(q - q[0], axis=1).max()))
            for side in (left, ~left): time.append(float((z[:, side].min(1) < .003)[:round(stride / speed * 60)].mean()))
            r = dict(student=name, speed=speed, slip_cm=round(slip * 100, 2), steps_per_min=round(speed / stride * 120, 1), on_ground=round(sum(time) / 2, 2), lowest_mm=round(float(z.min()) * 1000, 1), knee_deg=[round(min(knee)), round(max(knee))]); rows.append(r); at = f'{name} at {speed} m/s'
            check(slip < .03, f'{at}: a planted foot moves {slip * 100:.1f} cm'); check(z.min() > -.01, f'{at}: {-z.min() * 1000:.0f} mm under the ground'); check(min(knee) > 0 and max(knee) < 75, f'{at}: knee {min(knee):.0f} to {max(knee):.0f} degrees'); check(.52 < r['on_ground'] < .69, f"{at}: {r['on_ground']:.2f} of the cycle on the ground")
            if speed == 1.3: check(105 <= r['steps_per_min'] <= 120, f"{at}: {r['steps_per_min']} steps per minute")
    for r in rows: print('ROW', json.dumps(r))
    print(f'RESULT {"PASS" if not bad else "FAIL"}: {len(doc)} students, planted foot at most {max(r["slip_cm"] for r in rows)} cm'); [print('BAD', b) for b in bad]
    sys.stdout.flush(); os._exit(bool(bad))


# Metres per cycle of the clip of version 1.0.0: its walk_speed times 32 / 30 s.
OLD = {f'student_{i + 1}': v * 32 / 30 for i, v in enumerate((.958, .961, .95, .97, .932, .932, .952, .929))}


def main():
    args = sys.argv[1:]; found = args[args.index('--blender') + 1] if '--blender' in args else os.environ.get('BLENDER') or shutil.which('blender')
    if not found: raise SystemExit('Blender was not found: use --blender <path>')
    out = subprocess.run([found, '-b', '--factory-startup', '--python-exit-code', '1', '-P', __file__, '--', *(args[args.index('--before'):][:2] if '--before' in args else [])], capture_output=True, text=True, encoding='utf8', errors='replace'); lines = [l for l in out.stdout.splitlines() if l.startswith(('ROW', 'RESULT', 'BAD', 'Error', 'Trace'))]; print(*lines, sep='\n')
    if not any(l.startswith('RESULT') for l in lines): print(out.stdout[-1500:], out.stderr[-2500:])
    raise SystemExit(out.returncode)


if __name__ == '__main__':
    try: import bpy
    except ImportError: main()
    else: measure()

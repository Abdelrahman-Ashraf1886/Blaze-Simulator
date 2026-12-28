"""Make the walk of the eight students anew on their own skeletons, without MPFB. Bodies, clothes and the quiet stand stay as they are, only the shoes follow the foot better.

    blender -b --factory-startup --python-exit-code 1 -P make_walk.py

Reads people/student_N.fbx and writes it back with the shoes tied to the feet, people/student_N_walk.fbx (bones and walk) and the exact stride in people.json. test_walk.py measures the result.
"""
import json, sys
from pathlib import Path
import bpy
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE)); import people_walk as W; OUT = HERE / 'people'; store = OUT / 'people.json'; doc = json.loads(store.read_text(encoding='utf8'))
for name, row in doc.items():
    bpy.ops.wm.read_factory_settings(use_empty=True); scene = bpy.context.scene; scene.unit_settings.scale_length = .01; scene.render.fps = W.FPS; bpy.ops.import_scene.fbx(filepath=str(OUT / f'{name}.fbx'), use_anim=False)
    rig, body = (next(o for o in scene.objects if o.type == t) for t in ('ARMATURE', 'MESH')); bpy.context.view_layer.update(); r = W.Rig(rig, .01); W.fit_shoes(body, r)
    bpy.ops.object.select_all(action='DESELECT'); rig.select_set(True); body.select_set(True); bpy.context.view_layer.objects.active = rig; bpy.ops.export_scene.fbx(filepath=str(OUT / f'{name}.fbx'), object_types={'ARMATURE', 'MESH'}, **{**W.EXPORT, 'bake_anim': False})
    scene.frame_start, scene.frame_end = 0, W.WALK; feet = W.animate(r, 'walk', W.WALK, 'walk', W.soles(body, r))
    bpy.ops.object.select_all(action='DESELECT'); rig.select_set(True); bpy.context.view_layer.objects.active = rig; bpy.ops.export_scene.fbx(filepath=str(OUT / f'{name}_walk.fbx'), object_types={'ARMATURE'}, **W.EXPORT)
    row.pop('walk_speed', None); row['stride_m'] = W.STRIDE; print('WALK', name, W.STRIDE, 'm, lift', round(feet['l'].lift, 3))
store.write_text(json.dumps(doc, indent=1) + '\n', encoding='utf8', newline='\n')

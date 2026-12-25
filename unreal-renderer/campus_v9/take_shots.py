"""Save the same four views every time, so progress can be compared. Run in the editor after build_campus.py:

    py "<repo>/unreal-renderer/campus_v9/take_shots.py" 01-first-import

Pictures go to <project>/Saved/CampusV9/<name>/. Keep the editor window open and unminimised until all four exist.
"""
import math, sys
import unreal
NAME = sys.argv[1] if len(sys.argv) > 1 else 'shot'; OUT = unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_saved_dir()) + f'CampusV9/{NAME}/'
VIEWS = dict(garden=((287, 101, 2.6), (243, 146, 7.2), 74), engineering=((473, 86, 2.6), (440, 109, 6.6), 76), plaza=((300, 52, 9), (205, 125, 9), 74), air=((345, 20, 62), (255, 140, 0), 69))
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem); queue = []; wait = [0]
for label, (eye, at, fov) in VIEWS.items():
    d = [b - a for a, b in zip(eye, at)]; cam = ACTORS.spawn_actor_from_class(unreal.CameraActor, unreal.Vector(eye[0] * 100, -eye[1] * 100, eye[2] * 100), unreal.Rotator(roll=0, pitch=math.degrees(math.atan2(d[2], math.hypot(d[0], d[1]))), yaw=math.degrees(math.atan2(-d[1], d[0]))), True)
    cam.camera_component.set_editor_property('field_of_view', float(fov)); queue.append((label, cam))
job = [None, None]


def tick(_):
    """One picture at a time: the next starts only when the last is on disk."""
    wait[0] += 1
    if job[0] and not job[0].is_task_done(): return
    if job[1]: ACTORS.destroy_actor(job[1]); job[:] = [None, None]; wait[0] = 0
    if wait[0] < 60: return
    if not queue: unreal.unregister_slate_post_tick_callback(handle); unreal.log(f'Pictures saved in {OUT}'); return
    label, cam = queue.pop(0); job[:] = [unreal.AutomationLibrary.take_high_res_screenshot(1920, 1080, OUT + label + '.png', cam), cam]


handle = unreal.register_slate_post_tick_callback(tick)

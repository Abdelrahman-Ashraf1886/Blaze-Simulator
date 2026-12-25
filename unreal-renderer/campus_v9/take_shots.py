"""Save the same six views every time, so progress can be compared. Run in the editor after build_campus.py:

    py "<repo>/unreal-renderer/campus_v9/take_shots.py" 01-first-import

Pictures go to <project>/Saved/CampusV9/<name>/. Keep the editor window open and unminimised until all six exist; it may be behind other windows.
"""
import math, sys
import unreal
NAME = sys.argv[1] if len(sys.argv) > 1 else 'shot'; OUT = unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_saved_dir()) + f'CampusV9/{NAME}/'
VIEWS = dict(garden=((287, 101, 2.6), (243, 146, 7.2), 74), engineering=((473, 86, 2.6), (440, 109, 6.6), 76), plaza=((300, 52, 9), (205, 125, 9), 74), air=((345, 20, 62), (255, 140, 0), 69), over=((165, -105, 60), (285, 100, 0), 74), campus=((-70, -330, 200), (190, 40, 0), 60))
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem); queue = []; wait = [0]
# The first picture of a new editor session shows black, half-missing leaves, so the first view is taken twice and the second picture stays.
for label, (eye, at, fov) in [next(iter(VIEWS.items())), *VIEWS.items()]:
    d = [b - a for a, b in zip(eye, at)]; cam = ACTORS.spawn_actor_from_class(unreal.CameraActor, unreal.Vector(eye[0] * 100, -eye[1] * 100, eye[2] * 100), unreal.Rotator(roll=0, pitch=math.degrees(math.atan2(d[2], math.hypot(d[0], d[1]))), yaw=math.degrees(math.atan2(-d[1], d[0]))), True)
    cam.camera_component.set_editor_property('field_of_view', float(fov)); queue.append((label, cam))
# In the background the editor drops to 3 frames a second and stops drawing, so no picture would ever finish. Changed for this session only.
unreal.get_default_object(unreal.load_class(None, '/Script/UnrealEd.EditorPerformanceSettings')).set_editor_property('bThrottleCPUWhenNotForeground', False); unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).editor_set_viewport_realtime(True)
job = [None, None]
# From step 06 the level has a Traffic sequence. Each picture then shows the second that look.py uses for its target picture.
SECONDS = dict(garden=30, engineering=75.6, plaza=40, air=3.4, over=3.4, campus=3.4); TRAFFIC = '/Game/Blaze/CampusV9/Traffic'; SEQUENCER = unreal.LevelSequenceEditorBlueprintLibrary
EDITOR = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem)
# Pictures get no smoothing over time, so window bars came out wavy and signs unreadable. They are drawn larger and shrunk by compare.py.
# 4K does not fit in 4 GB of graphics memory: 1440p already peaks at 3.8 GB.
def console(*commands): [unreal.SystemLibrary.execute_console_command(EDITOR.get_editor_world(), c) for c in commands]
console('r.HighResScreenshotDelay 12', 'r.Editor.Viewport.ScreenPercentageMode.RealTime 0')
moving = unreal.EditorAssetLibrary.does_asset_exist(TRAFFIC) and SEQUENCER.open_level_sequence(unreal.load_asset(TRAFFIC))
def seek(label):
    """Look through the view first: that makes Unreal load the shaders and textures it needs, which a fresh editor does not have yet."""
    cam = queue[0][1]; EDITOR.set_level_viewport_camera_info(cam.get_actor_location(), cam.get_actor_rotation())
    if moving: SEQUENCER.set_current_time(round(SECONDS[label] * 30)); SEQUENCER.force_update()
seek(queue[0][0])


def tick(_):
    """One picture at a time: the next starts only when the last is on disk."""
    wait[0] += 1
    if job[0] and not job[0].is_task_done(): return
    if job[1]: ACTORS.destroy_actor(job[1]); job[:] = [None, None]; wait[0] = 0; queue and seek(queue[0][0])
    if wait[0] < 60: return
    if not queue:
        if moving: SEQUENCER.close_level_sequence()
        console('r.HighResScreenshotDelay 4', 'r.Editor.Viewport.ScreenPercentageMode.RealTime 1')
        unreal.unregister_slate_post_tick_callback(handle); unreal.log(f'Pictures saved in {OUT}'); return
    if wait[0] == 60: unreal.AutomationLibrary.finish_loading_before_screenshot(); return
    if wait[0] < 120: return
    label, cam = queue.pop(0); job[:] = [unreal.AutomationLibrary.take_high_res_screenshot(2560, 1440, OUT + label + '.png', cam), cam]


handle = unreal.register_slate_post_tick_callback(tick)

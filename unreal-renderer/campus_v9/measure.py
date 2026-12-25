"""Read frame rate and graphics memory at the six take_shots.py views. Run in the editor, after shaders have finished compiling:

    py "<repo>/unreal-renderer/campus_v9/measure.py" 01-first-import

Takes about 50 seconds. The result goes to the log and to <project>/Saved/CampusV9/<name>/speed.json.
Memory is what nvidia-smi reports for the whole graphics card, so other open programs count too.
"""
import json, math, os, subprocess, sys
import unreal
NAME = sys.argv[1] if len(sys.argv) > 1 else 'shot'; OUT = unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_saved_dir()) + f'CampusV9/{NAME}/'
# Same eye and target points as VIEWS in take_shots.py. The editor viewport keeps its own field of view.
VIEWS = dict(garden=((287, 101, 2.6), (243, 146, 7.2)), engineering=((473, 86, 2.6), (440, 109, 6.6)), plaza=((300, 52, 9), (205, 125, 9)), air=((345, 20, 62), (255, 140, 0)), over=((165, -105, 60), (285, 100, 0)), campus=((-70, -330, 200), (190, 40, 0)))
WARM, SAMPLE = 3.0, 5.0
EDITOR = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem); LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)


def console(command): unreal.SystemLibrary.execute_console_command(EDITOR.get_editor_world(), command)


def memory():
    """Used and total graphics memory in MiB."""
    try:
        text = subprocess.run(['nvidia-smi', '--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=10, creationflags=0x08000000).stdout
        return [int(v) for v in text.splitlines()[0].split(',')]
    except (OSError, ValueError, IndexError, subprocess.TimeoutExpired) as why: unreal.log_warning(f'No graphics memory reading: {why}'); return None


def look(label):
    eye, at = VIEWS[label]; d = [b - a for a, b in zip(eye, at)]
    EDITOR.set_level_viewport_camera_info(unreal.Vector(eye[0] * 100, -eye[1] * 100, eye[2] * 100), unreal.Rotator(roll=0, pitch=math.degrees(math.atan2(d[2], math.hypot(d[0], d[1]))), yaw=math.degrees(math.atan2(-d[1], d[0]))))


# Without these the editor caps or throttles itself and the numbers mean nothing.
unreal.get_default_object(unreal.load_class(None, '/Script/UnrealEd.EditorPerformanceSettings')).set_editor_property('bThrottleCPUWhenNotForeground', False)
unreal.find_object(None, '/Engine/Transient.UnrealEdEngine_0').set_editor_property('bSmoothFrameRate', False)    # caps at 62 otherwise
console('t.MaxFPS 0'); console('r.VSync 0'); console('r.VSyncEditor 0'); LEVELS.editor_set_viewport_realtime(True)
TRAFFIC = '/Game/Blaze/CampusV9/Traffic'; SEQUENCER = unreal.LevelSequenceEditorBlueprintLibrary
moving = unreal.EditorAssetLibrary.does_asset_exist(TRAFFIC) and SEQUENCER.open_level_sequence(unreal.load_asset(TRAFFIC))      # from step 06: measure with the traffic running
if moving: SEQUENCER.set_current_time(900); SEQUENCER.play()
todo = list(VIEWS); state = dict(clock=0.0, frames=[]); result = {}; look(todo[0])


def tick(delta):
    state['clock'] += delta
    if state['clock'] < WARM: return
    state['frames'].append(delta)
    if state['clock'] < WARM + SAMPLE: return
    frames = sorted(state['frames']); label = todo.pop(0); average = sum(frames) / len(frames)
    result[label] = dict(fps=round(1 / average, 1), worst_5_percent_ms=round(frames[int(len(frames) * .95)] * 1000, 1), frames=len(frames), memory_mib=memory())
    state.update(clock=0.0, frames=[])
    if todo: look(todo[0]); return
    if moving: result['traffic_ran_to_second'] = SEQUENCER.get_current_time() / 30; SEQUENCER.pause(); SEQUENCER.close_level_sequence()
    unreal.unregister_slate_post_tick_callback(handle); os.makedirs(OUT, exist_ok=True)
    with open(OUT + 'speed.json', 'w', encoding='utf8') as f: json.dump(result, f, indent=2)
    unreal.log(f'V9 speed {NAME}: {json.dumps(result)}')


handle = unreal.register_slate_post_tick_callback(tick)

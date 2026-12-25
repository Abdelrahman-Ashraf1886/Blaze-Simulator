"""Render a short clip of each effect with Movie Render Queue, frames exact in time. Run in the editor after build_effects.py on:

    py "<repo>/unreal-renderer/campus_v9/take_clips.py" 11-effects day              frames go to Saved/CampusV9/<name>/clips/<clip>/
    py "<repo>/unreal-renderer/campus_v9/take_clips.py" 11-effects day only=bus

Then, outside the editor:  python unreal-renderer/campus_v9/pack_clips.py 11-effects
"night" dims the sun and lights the lamps for its clips only; the level is loaded again afterwards, so nothing of this is saved.
"""
import json, math, shutil, sys
from pathlib import Path
import unreal
NAME = sys.argv[1] if len(sys.argv) > 1 else 'clips'; NIGHT = 'night' in sys.argv; ONLY = next((a[5:].split(',') for a in sys.argv if a.startswith('only=')), None); FPS = 24; LEAD = 2.0
# eye, target in Blaze metres (east, north, up); field of view; second of the traffic loop; seconds shown
DAY = dict(bus_dirt=((424, 43, 2.3), (405, 39, 1.3), 62, 126, 4), bus_road=((276, 262, 2.4), (258, 246, 1.2), 60, 23.4, 3), sand=((118, 175, 1.5), (104, 130, .8), 65, 44, 4), motes=((280.4, 124, 1.7), (284.2, 117.4, 4.6), 60, 40, 3), leaves=((264.2, 92.6, 1.6), (269.3, 95.6, 1.5), 62, 40, 4), pool=((275, 87, 1.8), (284, 66, .1), 60, 40, 4), drone=((299, 97, 1.8), (293, 103, .7), 60, 40, 4))
DARK = dict(insects=((223.0, 39.0, 5.6), (224.9, 34.1, 7.6), 40, 40, 4)); CLIPS = {k: v for k, v in (DARK if NIGHT else DAY).items() if ONLY is None or k in ONLY}
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem); ASSETS = unreal.EditorAssetLibrary; TEMP = '/Game/Blaze/CampusV9/_Clips'; OUT = unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_saved_dir()) + f'CampusV9/{NAME}/clips'
spot = lambda p: unreal.Vector(p[0] * 100, -p[1] * 100, p[2] * 100); extra = []


def film():
    [ACTORS.destroy_actor(a) for a in ACTORS.get_all_level_actors() if a.get_actor_label().startswith('clip_')]
    if ASSETS.does_asset_exist(TEMP): ASSETS.delete_asset(TEMP)
    s = unreal.AssetToolsHelpers.get_asset_tools().create_asset('_Clips', '/Game/Blaze/CampusV9', unreal.LevelSequence, unreal.LevelSequenceFactoryNew()); s.set_display_rate(unreal.FrameRate(FPS, 1)); cuts = s.add_track(unreal.MovieSceneCameraCutTrack); traffic = s.add_track(unreal.MovieSceneSubTrack); at = 0; tick = s.get_tick_resolution()
    for label, (eye, look, fov, second, long) in CLIPS.items():
        d = [b - a for a, b in zip(eye, look)]; cam = ACTORS.spawn_actor_from_class(unreal.CameraActor, spot(eye), unreal.Rotator(roll=0, pitch=math.degrees(math.atan2(d[2], math.hypot(d[0], d[1]))), yaw=math.degrees(math.atan2(-d[1], d[0])))); cam.camera_component.set_editor_property('field_of_view', float(fov)); cam.camera_component.set_editor_property('constrain_aspect_ratio', False); cam.set_actor_label(f'clip_{label}'); extra.append(cam)
        end = at + round((LEAD + long) * FPS); b = s.add_possessable(cam); cut = cuts.add_section(); cut.set_range(at, end); cut.set_camera_binding_id(s.get_binding_id(b))
        t = traffic.add_section(); t.set_range(at, end); t.set_sequence(unreal.load_asset('/Game/Blaze/CampusV9/Traffic')); p = t.get_editor_property('parameters'); p.set_editor_property('start_frame_offset', unreal.FrameNumber(round((second - LEAD) * tick.numerator / tick.denominator))); t.set_editor_property('parameters', p)
        if label == 'drone':        # no drone model yet: the dust alone, from 4 m down to 0.5 m and up again
            a = ACTORS.spawn_actor_from_class(unreal.NiagaraActor, spot((293, 103, 4))); a.niagara_component.set_asset(unreal.load_asset('/Game/Blaze/CampusV9/Effects/NS_DroneDust')); a.set_actor_label('clip_dust'); a.niagara_component.set_editor_property('auto_activate', True); extra.append(a); track = s.add_possessable(a).add_track(unreal.MovieScene3DTransformTrack); sec = track.add_section(); sec.set_range(at, end); ch = sec.get_all_channels()
            for i, v in ((0, 29300), (1, -10300), (6, 1), (7, 1), (8, 1)): ch[i].set_default(v)
            for f, z in ((0, 400), (LEAD + .3, 300), (LEAD + 1.6, 50), (LEAD + 2.8, 50), (LEAD + long, 320)): ch[2].add_key(unreal.FrameNumber(at + round(f * FPS)), z)
        at = end
    s.set_playback_start(0); s.set_playback_end(at); ASSETS.save_loaded_asset(s, False); return s


def night():
    for a in ACTORS.get_all_level_actors():
        name = a.get_actor_label()
        if name == 'V9_Sun': a.root_component.set_editor_property('intensity', .03); a.root_component.set_editor_property('temperature', 9500.0)
        elif name == 'V9_SkyLight': a.root_component.set_editor_property('intensity', .5)
        elif name == 'V9_Atmosphere': a.root_component.set_editor_property('sky_luminance_factor', unreal.LinearColor(.02, .03, .06, 1))
        elif name == 'FX_Insects': a.niagara_component.set_variable_float('Night', 1.0)
    lamp = ACTORS.spawn_actor_from_class(unreal.PointLight, spot((224.9, 34.1, 7.3))); lamp.point_light_component.set_editor_property('intensity', 900.0); lamp.point_light_component.set_editor_property('light_color', unreal.Color(r=255, g=196, b=128, a=255)); lamp.set_actor_label('clip_lamp'); extra.append(lamp)


def render(s):
    q = unreal.get_editor_subsystem(unreal.MoviePipelineQueueSubsystem); queue = q.get_queue(); [queue.delete_job(j) for j in list(queue.get_jobs())]; job = queue.allocate_new_job(unreal.MoviePipelineExecutorJob); job.map = unreal.SoftObjectPath(unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world().get_path_name()); job.sequence = unreal.SoftObjectPath(s.get_path_name()); c = job.get_configuration()
    o = c.find_or_add_setting_by_class(unreal.MoviePipelineOutputSetting); [o.set_editor_property(k, v) for k, v in dict(output_directory=unreal.DirectoryPath(OUT), file_name_format='{camera_name}/{frame_number_shot}', output_resolution=unreal.IntPoint(1280, 720), override_existing_output=True, flush_disk_writes_per_shot=False).items()]
    c.find_or_add_setting_by_class(unreal.MoviePipelineDeferredPassBase); c.find_or_add_setting_by_class(unreal.MoviePipelineImageSequenceOutput_JPG); a = c.find_or_add_setting_by_class(unreal.MoviePipelineAntiAliasingSetting); [a.set_editor_property(k, v) for k, v in dict(engine_warm_up_count=0, render_warm_up_count=24, spatial_sample_count=1, temporal_sample_count=1).items()]
    ex = q.render_queue_with_executor(unreal.MoviePipelinePIEExecutor)
    def done(e, ok):
        [ACTORS.destroy_actor(x) for x in ACTORS.get_all_level_actors() if x.get_actor_label().startswith('clip_')]; unreal.log(f'CLIPS DONE {"ok" if ok else "FAILED"}: {", ".join(CLIPS)}')
        if NIGHT: unreal.EditorLoadingAndSavingUtils.load_map(level)
    ex.on_executor_finished_delegate.add_callable_unique(done); sys._clips = (ex, done)


level = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world().get_path_name().split('.')[0]
[shutil.rmtree(f'{OUT}/clip_{k}', ignore_errors=True) for k in CLIPS]          # frames are numbered over the whole take, so old ones would stay mixed in
if NIGHT: night()
render(film())

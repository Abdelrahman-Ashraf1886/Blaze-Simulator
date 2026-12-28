"""Bring the eight animated students into the open campus level and stand them where the traffic file has them. Run in the editor after build_campus.py:

    py "<repo>/unreal-renderer/campus_v9/build_people.py" 30          step 05, students at second 30
    py "<repo>/unreal-renderer/campus_v9/build_people.py" 30 move     step 06, buses too, and the sequence Traffic that moves them all in a 280 s loop
    py "<repo>/unreal-renderer/campus_v9/build_people.py" 30 walk     after make_walk.py: bring in the new walk and shoes and time Traffic to them. Everybody stays where they are

The number is the second of the traffic cycle to show. Students that walk at that moment play their walk, one clip for every stride_m of
their path so feet do not slide; the others stand. Running it again replaces only its own actors. The students come from make_people.py and make_walk.py.
"""
import importlib, json, math, sys
from pathlib import Path
import unreal
HERE = Path(__file__).resolve().parent; ART = '/Game/Blaze/CampusV9/People'; TAG = 'BlazeCampusV9People'; CORNER = (195, 0, 480, 230)
SECOND = float(sys.argv[1]) if len(sys.argv) > 1 else 30.0; WALK = 'walk' in sys.argv; MOVE = 'move' in sys.argv or WALK; LEVEL = 'busy'         # the level the target pictures use
PEOPLE = json.loads((HERE / 'people/people.json').read_text(encoding='utf8')); MOVERS = json.loads((HERE.parents[1] / 'src/domain/campus-traffic.json').read_text(encoding='utf8'))['levels'][LEVEL]
ASSETS = unreal.EditorAssetLibrary; TOOLS = unreal.AssetToolsHelpers.get_asset_tools(); SHADER = unreal.MaterialEditingLibrary; ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem); LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)


def ghost(c): c.set_editor_property('use_default_collision', False); c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)      # see build_campus.ghost


def linear(color): return [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in (int(color[i:i + 2], 16) / 255 for i in (0, 2, 4))]


def bring(file, folder, options=None, name=''):
    t = unreal.AssetImportTask(); [t.set_editor_property(k, v) for k, v in dict(filename=str(file), destination_path=folder, destination_name=name, automated=True, replace_existing=True, save=False).items()]
    if options: t.set_editor_property('options', options)
    TOOLS.import_asset_tasks([t]); return [ASSETS.load_asset(str(p)) for p in t.get_editor_property('imported_object_paths')]


def texture(name):
    path = f'{ART}/Textures/{name}'
    if ASSETS.does_asset_exist(path): return ASSETS.load_asset(path)
    bring(next(iter((HERE / 'people/textures').glob(f'{name}.*'))), f'{ART}/Textures'); x = ASSETS.load_asset(path)
    if not x: raise RuntimeError(f'Texture not imported: {name}')
    if name.endswith('_normal'): x.set_editor_property('compression_settings', unreal.TextureCompressionSettings.TC_NORMALMAP); x.set_editor_property('srgb', False); x.set_editor_property('flip_green_channel', True)      # MakeHuman pictures point the other way
    ASSETS.save_loaded_asset(x, False); return x


def parent(kind):
    """M_Person: picture times tint, relief, roughness. M_PersonHair: the same with see-through strands, two-sided."""
    name = 'M_PersonHair' if kind == 'hair' else 'M_Person'; path = f'{ART}/{name}'
    if ASSETS.does_asset_exist(path): return ASSETS.load_asset(path)
    m = TOOLS.create_asset(name, ART, unreal.Material, unreal.MaterialFactoryNew()); P = unreal.MaterialProperty; S = unreal.MaterialSamplerType
    def node(cls, y, **v): e = SHADER.create_material_expression(m, cls, -700, y); [e.set_editor_property(k, x) for k, x in v.items()]; return e
    white = ASSETS.load_asset('/Engine/EngineResources/WhiteSquareTexture'); flat = ASSETS.load_asset('/Engine/EngineMaterials/DefaultNormal')
    pic = node(unreal.MaterialExpressionTextureSampleParameter2D, 0, parameter_name='Picture', texture=white); tint = node(unreal.MaterialExpressionVectorParameter, 250, parameter_name='Tint', default_value=unreal.LinearColor(1, 1, 1, 1)); rough = node(unreal.MaterialExpressionScalarParameter, 450, parameter_name='Roughness', default_value=.8); mul = SHADER.create_material_expression(m, unreal.MaterialExpressionMultiply, -300, 0)
    links = [SHADER.connect_material_expressions(pic, 'RGB', mul, 'A'), SHADER.connect_material_expressions(tint, '', mul, 'B'), SHADER.connect_material_property(mul, '', P.MP_BASE_COLOR), SHADER.connect_material_property(rough, '', P.MP_ROUGHNESS)]
    if kind == 'hair': m.set_editor_property('blend_mode', unreal.BlendMode.BLEND_MASKED); m.set_editor_property('two_sided', True); m.set_editor_property('opacity_mask_clip_value', .35); links.append(SHADER.connect_material_property(pic, 'A', P.MP_OPACITY_MASK))
    else: relief = node(unreal.MaterialExpressionTextureSampleParameter2D, 600, parameter_name='Relief', texture=flat, sampler_type=S.SAMPLERTYPE_NORMAL); links.append(SHADER.connect_material_property(relief, 'RGB', P.MP_NORMAL)); m.set_editor_property('two_sided', True)      # skirts and scarves are single sheets
    if not all(links): raise RuntimeError(f'{name}: a node is not connected')
    m.set_editor_property('used_with_skeletal_mesh', True); SHADER.recompile_material(m); ASSETS.save_loaded_asset(m, False); return m


# Step 14. Other clothes for the same eight bodies: a tint over a picture, a new colour where there is no picture. The first eight students keep their own.
TINTS = dict(cloth=((.62, .74, 1), (1, .74, .58), (.55, .56, .58), (.70, .95, .72), (1, .93, .70)), skin=((.80, .72, .66), (.92, .86, .80), (.68, .58, .52), (1, .96, .92), (.86, .79, .73)), hair=((.7, .6, .5), (.4, .4, .4), (1.2, .9, .7), (.6, .5, .45), (.3, .3, .3)))
DYES = dict(dress=('35566b', '6a3b46', '4b5a3a', '8c7a60', '2f3140'), scarf=('b9a07c', '5a6c80', 'd9c6c0', '3a3338', '9c5a58'), trousers=('24252a',) * 5)


def look(key, info, other=0):
    """other 0 is the student as made; 1 to 5 are the same clothes in other colours."""
    if other:
        if key in ('eyes', 'eyebrows'): other = 0
        elif info.get('texture'): info = {**info, 'color': None, 'tint': TINTS[info['kind']][other - 1]}
        else: info = {**info, 'color': DYES[key.split('_')[0]][other - 1]}
        key = f'{key}_{other}' if other else key
    path = f'{ART}/Materials/MI_{key}'; i = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset(f'MI_{key}', f'{ART}/Materials', unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew()); SHADER.set_material_instance_parent(i, parent(info['kind']))
    if info.get('texture'): SHADER.set_material_instance_texture_parameter_value(i, 'Picture', texture(info['texture']))
    if info.get('normal'): SHADER.set_material_instance_texture_parameter_value(i, 'Relief', texture(info['normal']))
    if info.get('color'): SHADER.set_material_instance_vector_parameter_value(i, 'Tint', unreal.LinearColor(*linear(info['color']), 1))
    if info.get('tint'): SHADER.set_material_instance_vector_parameter_value(i, 'Tint', unreal.LinearColor(*info['tint'], 1))
    SHADER.set_material_instance_scalar_parameter_value(i, 'Roughness', info['roughness']); SHADER.update_material_instance(i); ASSETS.save_loaded_asset(i, False); return i


def fbx(skeleton=None):
    """Skeletal mesh, or only an animation for a skeleton that exists."""
    o = unreal.FbxImportUI(); [o.set_editor_property(k, v) for k, v in dict(automated_import_should_detect_type=False, import_materials=False, import_textures=False, import_animations=bool(skeleton), import_as_skeletal=True, import_mesh=not skeleton, create_physics_asset=False, mesh_type_to_import=unreal.FBXImportType.FBXIT_ANIMATION if skeleton else unreal.FBXImportType.FBXIT_SKELETAL_MESH).items()]
    if skeleton: o.set_editor_property('skeleton', skeleton)
    return o


# Every save says False (= also if Unreal does not see a change): the slots below were otherwise lost when the editor closed.
def person(name):
    """Mesh, walk and idle. Checks the size, so a wrong unit or axis cannot slip through."""
    row = PEOPLE[name]; folder = f'{ART}/{name}'; found = lambda cls: [a for a in (ASSETS.load_asset(p) for p in ASSETS.list_assets(folder)) if isinstance(a, cls)]
    if WALK or not found(unreal.SkeletalMesh): bring(HERE / f'people/{name}.fbx', folder, fbx())
    mesh = found(unreal.SkeletalMesh)[0]; bones = mesh.get_editor_property('skeleton')
    if not ASSETS.does_asset_exist(f'{folder}/{name}_idle'): bring(HERE / f'people/{name}_idle.fbx', folder, fbx(bones))
    if WALK or not ASSETS.does_asset_exist(f'{folder}/{name}_Anim'): bring(HERE / f'people/{name}_walk.fbx', folder, fbx(bones), f'{name}_Anim')
    if WALK:              # as build_speed.py makes them
        S = unreal.get_editor_subsystem(unreal.SkeletalMeshEditorSubsystem)
        if not S.regenerate_lod(mesh, 4, False, False) or S.get_lod_count(mesh) != 4: raise RuntimeError(f'{name}: LODs were not made')
    clips = {('idle' if a.get_play_length() > 2 else 'walk'): a for a in found(unreal.AnimSequence)}
    if set(clips) != {'idle', 'walk'}: raise RuntimeError(f'{name}: clips are {[(a.get_name(), a.get_play_length()) for a in found(unreal.AnimSequence)]}')
    b = mesh.get_bounds(); high = 2 * b.box_extent.z
    if not 165 < high < 200 or abs(b.origin.z - b.box_extent.z) > 12: raise RuntimeError(f'{name}: is {high:.1f} cm high, middle at {b.origin.z:.1f}')
    slots = mesh.get_editor_property('materials')
    for i in range(len(slots)):
        s = slots[i]            # a copy, so it has to go back into the list
        key = str(s.get_editor_property('material_slot_name'))
        if key not in row['materials']: raise RuntimeError(f'{name}: unknown material {key}')
        s.set_editor_property('material_interface', look(key, row['materials'][key])); slots[i] = s
    mesh.set_editor_property('materials', slots); wrong = [str(s.get_editor_property('material_slot_name')) for s in mesh.get_editor_property('materials') if not s.get_editor_property('material_interface') or not s.get_editor_property('material_interface').get_name().startswith('MI_')]
    if wrong: raise RuntimeError(f'{name}: no material on {wrong}')
    [ASSETS.save_loaded_asset(a, False) for a in (mesh, mesh.get_editor_property('skeleton'), *clips.values())]; return mesh, clips, row['stride_m']


def sample(m, second):
    """Position on the ground, heading and speed in m/s, as in sample() of campus_kit.py."""
    P = m['path']; ms = second * 1000 % P[-1]['timeMs']; i = next(i for i in range(len(P) - 1) if ms <= P[i + 1]['timeMs']); a, b = P[i], P[i + 1]; f = (ms - a['timeMs']) / (b['timeMs'] - a['timeMs']); at = [x + f * (y - x) for x, y in zip(a['positionM'], b['positionM'])]; speed = math.dist(a['positionM'], b['positionM']) / (b['timeMs'] - a['timeMs']) * 1000; j = i
    while math.dist(P[j]['positionM'], P[j + 1]['positionM']) < .01: j = (j - 1) % (len(P) - 1)
    u, v = P[j]['positionM'], P[j + 1]['positionM']; return at, math.atan2(v[1] - u[1], v[0] - u[0]), speed


GROUND = json.loads((HERE.parents[1] / 'scripts/alamein/world/v9/campus_v9.json').read_text(encoding='utf8'))['ground']; LAYOUT = json.loads((HERE / 'layout.json').read_text(encoding='utf8'))
FLAT = [(q['outline'], LAYOUT['meshes'][q['id']]['max'][2], *[f(p[i] for p in q['outline']) for i in (0, 1) for f in (min, max)]) for q in GROUND if q['kind'] != 'water' and q['id'] in LAYOUT['meshes']]; LIVERY = ['bus_academy', 'bus_white', 'bus_academy', 'bus_striped']; SEQUENCE = '/Game/Blaze/CampusV9/Traffic'; FPS = 30


def height(x, y):
    """Top of the highest ground sheet at a point, in metres."""
    best = 0.0
    for o, z, west, east, south, north in FLAT:
        if z <= best or not (west <= x <= east and south <= y <= north): continue
        hit = False
        for a, b in zip(o, o[1:] + o[:1]):
            if (a[1] > y) != (b[1] > y) and x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]: hit = not hit
        if hit: best = z
    return best


def near(angle, last): return last + math.remainder(angle - last, math.tau)


def keys(m):
    """Key lists (second, value) for x, y, z in cm and yaw in degrees, and stretches (from, to, speed) of steady movement."""
    P = [(p['timeMs'] / 1000, p['positionM'], p['yawRad']) for p in m['path']]; end = P[-1][0]; x, y, z, yaw, runs = [], [], [], [], []; person = m['type'] == 'cylinder'; heading = None if person else P[0][2]
    if person: heading = sample(m, 0)[1]
    for (a, p, r), (b, q, _) in zip(P, P[1:]):
        speed = math.dist(p, q) / (b - a); x.append((a, p[0] * 100)); y.append((a, -p[1] * 100)); n = max(1, math.ceil((b - a) * 2)) if speed > .05 else 1
        z += [(a + (b - a) * i / n, height(*[u + (v - u) * i / n for u, v in zip(p[:2], q[:2])]) * 100) for i in range(n)]
        if person:
            if speed > .05: heading = near(math.atan2(q[1] - p[1], q[0] - p[0]), heading)
            t = min(.25, (b - a) / 3); yaw += [(a + t, heading), (b - t, heading)]
        else: heading = near(r, heading); yaw.append((a, heading))
        if runs and (abs(runs[-1][2] - speed) < .02 or b - a < .4): runs[-1][1] = b
        else: runs.append([a, b, speed])
    x.append((end, P[-1][1][0] * 100)); y.append((end, -P[-1][1][1] * 100)); z.append((end, height(*P[-1][1][:2]) * 100))
    if not person: yaw.append((end, near(P[-1][2], heading)))
    return x, y, z, [(t, -math.degrees(v) - (90 if person else 0)) for t, v in yaw], runs, end


KIT = {}; BUS = ('livery_academy', 'livery_white', 'livery_striped', 'white', 'navy', 'dark', 'glass_bus', 'lamp', 'amber', 'red', 'frame', 'rubber', 'silver', 'metal', 'bag')


def bus(name):
    """The kit's coach with its own livery, imported and size-checked by build_campus.py."""
    if not KIT:          # the materials once, not again for every part
        if str(HERE) not in sys.path: sys.path.insert(0, str(HERE))
        import build_campus as C; importlib.reload(C); C.DOC['meshes'].update(LIFE['meshes']); KIT.update(C=C, shared={k: C.material(k, C.DOC['materials'].get(k) or dict(color='2a3038', roughness=.9, metallic=0)) for k in BUS})
    return KIT['C'].mesh(name, KIT['shared'])


LIFE = json.loads((HERE / 'life/life.json').read_text(encoding='utf8')); WHEELS = LIFE['wheels']


def wheels(parent, label, mesh):
    """Four wheels that hang on the bus. The mesh is a left wheel, so right ones are turned round."""
    out = []
    for x, y, z in WHEELS['at']:
        w = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector(0, 0, 0)); c = w.static_mesh_component; c.set_mobility(unreal.ComponentMobility.MOVABLE); c.set_static_mesh(mesh); ghost(c); w.attach_to_actor(parent, '', unreal.AttachmentRule.KEEP_RELATIVE, unreal.AttachmentRule.KEEP_RELATIVE, unreal.AttachmentRule.KEEP_WORLD, False)
        w.set_actor_relative_location(unreal.Vector(x * 100, -y * 100, z * 100), False, False); w.set_actor_relative_rotation(unreal.Rotator(roll=0, pitch=0, yaw=0 if y > 0 else 180), False, False); w.set_actor_label(f'{label}_wheel_{"F" if x > 0 else "R"}{"L" if y > 0 else "R"}'); w.tags = [TAG]; out.append((w, x, y, z))
    return out


def roll(m):
    """Key lists for the wheels of a bus: turned so far, and the angle of the front wheels, in degrees. A whole number of turns, so the loop has no jump."""
    P = m['path']; t = [p['timeMs'] / 1000 for p in P]; go = [0.0]
    for p, q in zip(P, P[1:]): go.append(go[-1] + math.dist(p['positionM'][:2], q['positionM'][:2]))
    turns = go[-1] / (math.tau * WHEELS['radius']); fit = 360 * round(turns) / go[-1]; steer = []; last = 0.0
    for i, p in enumerate(P[:-1]):
        d = go[i + 1] - go[i]
        if d > .2: last = max(-38, min(38, math.degrees(math.atan(WHEELS['base'] * math.remainder(P[i + 1]['yawRad'] - p['yawRad'], math.tau) / d))))
        steer.append((t[i], -last))
    return [(a, b * fit) for a, b in zip(t, go)], steer + [(t[-1], steer[0][1])]


def direct(actors, rims):
    """One level sequence that moves every actor along its path, with walk and idle clips. The walk goes with the distance: one clip for every stride."""
    if ASSETS.does_asset_exist(SEQUENCE): ASSETS.delete_asset(SEQUENCE)            # only this script makes it
    s = TOOLS.create_asset('Traffic', SEQUENCE.rsplit('/', 1)[0], unreal.LevelSequence, unreal.LevelSequenceFactoryNew()); s.set_display_rate(unreal.FrameRate(FPS, 1)); last = 0; I = unreal.MovieSceneKeyInterpolation.LINEAR; U = unreal.MovieSceneTimeUnit.DISPLAY_RATE
    for a, m, clips, stride, size in actors:
        x, y, z, yaw, runs, end = keys(m); last = max(last, round(end * FPS)); b = s.add_possessable(a); sec = b.add_track(unreal.MovieScene3DTransformTrack).add_section(); sec.set_range(0, round(end * FPS)); channel = {str(c.get_name()).split('_')[0]: c for c in sec.get_all_channels()}
        for name, rows in {'Location.X': x, 'Location.Y': y, 'Location.Z': z, 'Rotation.Z': yaw, 'Rotation.X': [(0, 0)], 'Rotation.Y': [(0, 0)], 'Scale.X': [(0, size)], 'Scale.Y': [(0, size)], 'Scale.Z': [(0, size)]}.items():
            for t, v in rows: f = t * FPS; channel[name].add_key(unreal.FrameNumber(int(f)), v, f - int(f), U, I)
        if not clips:
            spin, steer = roll(m)
            for w, wx, wy, wz in rims.get(m['id'], []):
                side = 1 if wy > 0 else -1; b = s.add_possessable(w); sec = b.add_track(unreal.MovieScene3DTransformTrack).add_section(); sec.set_range(0, round(end * FPS)); channel = {str(c.get_name()).split('_')[0]: c for c in sec.get_all_channels()}
                for name, rows in {'Location.X': [(0, wx * 100)], 'Location.Y': [(0, -wy * 100)], 'Location.Z': [(0, wz * 100)], 'Rotation.X': [(0, 0)], 'Rotation.Y': [(t, -side * v) for t, v in spin], 'Rotation.Z': [(t, v + (0 if side > 0 else 180)) for t, v in (steer if wx > 0 else [(0, 0)])], 'Scale.X': [(0, 1)], 'Scale.Y': [(0, 1)], 'Scale.Z': [(0, 1)]}.items():
                    for t, v in rows: f = t * FPS; channel[name].add_key(unreal.FrameNumber(int(f)), v, f - int(f), U, I)
            continue
        track = b.add_track(unreal.MovieSceneSkeletalAnimationTrack); steps = int(m['id'].split('-')[1]) * .618; tick = s.get_tick_resolution()
        for t0, t1, speed in runs:
            c = track.add_section(); c.set_range(round(t0 * FPS), max(round(t0 * FPS) + 1, round(t1 * FPS))); q = c.get_editor_property('params'); q.set_editor_property('animation', clips['walk' if speed > .05 else 'idle']); long = clips['walk'].get_play_length(); rate = speed / (size * stride) * long if speed > .05 else 1.0; w = q.get_editor_property('play_rate')
            if isinstance(w, float): w = rate
            else: w.set_fixed_play_rate(rate)
            q.set_editor_property('play_rate', w)
            if speed > .05: q.set_editor_property('first_loop_start_frame_offset', unreal.FrameNumber(round(steps % 1 * long * tick.numerator / tick.denominator))); steps += speed * (t1 - t0) / (size * stride)
            c.set_editor_property('params', q)
    s.set_playback_start(0); s.set_playback_end(last); ASSETS.save_loaded_asset(s, False); p = ACTORS.spawn_actor_from_class(unreal.LevelSequenceActor, unreal.Vector(0, 0, 0)); p.set_sequence(s); p.set_actor_label('Traffic'); p.tags = [TAG]; o = p.get_editor_property('playback_settings'); o.set_editor_property('auto_play', True); loop = o.get_editor_property('loop_count'); loop.set_editor_property('value', -1); o.set_editor_property('loop_count', loop); p.set_editor_property('playback_settings', o); return last / FPS


def renew():
    """New walk for the actors that stand in the level already."""
    unreal.LevelSequenceEditorBlueprintLibrary.close_level_sequence(); by = {a.get_actor_label(): a for a in ACTORS.get_all_level_actors() if TAG in [str(t) for t in a.tags]}; ready = {}; cast = []; rims = {}
    for m in MOVERS:
        a = by[m['id']]; k = int(m['id'].split('-')[1]) - 1
        if m['type'] != 'cylinder': rims[m['id']] = [(by[f'{m["id"]}_wheel_{"F" if x > 0 else "R"}{"L" if y > 0 else "R"}'], x, y, z) for x, y, z in WHEELS['at']]; cast.append((a, m, None, 1, 1.0)); continue
        name = f'student_{k % 8 + 1}'; ready[name] = ready.get(name) or person(name); mesh, clips, stride = ready[name]; size = m['height'] / 1.75; c = a.skeletal_mesh_component; c.set_skinned_asset_and_update(mesh); pose(c, clips, sample(m, SECOND)[2], size, stride, k); cast.append((a, m, clips, stride, size))
    ACTORS.destroy_actor(by['Traffic']); long = direct(cast, rims); LEVELS.save_current_level(); unreal.log(f'V9 walk: PASS, {len(ready)} students with a new walk, {len(cast)} actors kept, sequence {long:g} s')


def pose(c, clips, speed, size, stride, k):
    """What the student does while Traffic does not run."""
    moving = speed > .05; clip = clips['walk' if moving else 'idle']; d = unreal.SingleAnimationPlayData(); [d.set_editor_property(p, v) for p, v in dict(anim_to_play=clip, saved_looping=True, saved_playing=True, saved_position=(k * .37) % clip.get_play_length(), saved_play_rate=speed / (size * stride) * clip.get_play_length() if moving else 1.0).items()]
    c.set_editor_property('animation_mode', unreal.AnimationMode.ANIMATION_SINGLE_NODE); c.set_editor_property('animation_data', d)


def main():
    if WALK: return renew()
    unreal.LevelSequenceEditorBlueprintLibrary.close_level_sequence(); [ACTORS.destroy_actor(a) for a in ACTORS.get_all_level_actors() if TAG in [str(t) for t in a.tags]]; ready = {}; walking = bags = 0; cast = []; rims = {}
    for m in MOVERS:
        k = int(m['id'].split('-')[1]) - 1
        if m['type'] != 'cylinder':
            if not MOVE: continue
            name = LIVERY[k % 4] + '_body'; ready[name] = ready.get(name) or bus(name); at, yaw = place(m, SECOND)
            a = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, at, yaw); c = a.static_mesh_component; c.set_mobility(unreal.ComponentMobility.MOVABLE); c.set_static_mesh(ready[name]); ghost(c); a.set_actor_label(m['id']); a.tags = [TAG]; ready['wheel'] = ready.get('wheel') or bus('bus_wheel'); rims[m['id']] = wheels(a, m['id'], ready['wheel']); cast.append((a, m, None, 1, 1.0)); continue
        name = f'student_{k % 8 + 1}'; ready[name] = ready.get(name) or person(name); mesh, clips, stride = ready[name]; size = m['height'] / 1.75; speed = sample(m, SECOND)[2]; moving = speed > .05
        a = ACTORS.spawn_actor_from_class(unreal.SkeletalMeshActor, *place(m, SECOND)); a.set_actor_scale3d(unreal.Vector(size, size, size)); a.set_actor_label(m['id']); a.tags = [TAG]; c = a.skeletal_mesh_component; c.set_skinned_asset_and_update(mesh); c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
        pose(c, clips, speed, size, stride, k); c.set_editor_property('visibility_based_anim_tick_option', unreal.VisibilityBasedAnimTickOption.ONLY_TICK_POSE_WHEN_RENDERED); c.set_update_animation_in_editor(True); walking += moving; cast.append((a, m, clips, stride, size))
        if k >= 8: other = 1 + (k // 8 * 2 + k) % 5; rows = PEOPLE[name]['materials']; [c.set_material(i, look(str(s.get_editor_property('material_slot_name')), rows[str(s.get_editor_property('material_slot_name'))], other)) for i, s in enumerate(mesh.get_editor_property('materials'))]
        if k >= 8 and k * 7 % 5 < 2: bags += 1; ready['bag'] = ready.get('bag') or bus('backpack'); wear(a, c, ready['bag'], m['id'], size)
    long = direct(cast, rims) if MOVE else 0; LEVELS.save_current_level(); buses = sum(c[2] is None for c in cast); unreal.log(f'V9 people: {len(cast) - buses} students, {walking} walking, {bags} with a bag, {buses} buses, {len(ready)} kinds, at second {SECOND:g}, sequence {long:g} s')


def wear(a, c, mesh, label, size):
    """A backpack that follows the upper back."""
    bones = [str(c.get_bone_name(i)) for i in range(c.get_num_bones())]; bone = next((b for want in ('spine01', 'spine_03', 'spine02', 'spine_02', 'chest', 'spine') for b in bones if b.lower() == want), None)
    if not bone: raise RuntimeError(f'{label}: no back bone among {bones[:40]}')
    b = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, a.get_actor_location() - a.get_actor_right_vector() * 13 * size + unreal.Vector(0, 0, 122 * size), unreal.Rotator(roll=0, pitch=0, yaw=a.get_actor_rotation().yaw + 180)); q = b.static_mesh_component; q.set_mobility(unreal.ComponentMobility.MOVABLE); q.set_static_mesh(mesh); ghost(q); q.set_cull_distance(12000)
    b.set_actor_label(f'{label}_bag'); b.tags = [TAG]; b.attach_to_component(c, bone, unreal.AttachmentRule.KEEP_WORLD, unreal.AttachmentRule.KEEP_WORLD, unreal.AttachmentRule.KEEP_WORLD, False)


def place(m, second):
    """Where a mover is, as Unreal position and turn. Students look along +Y in their mesh, coaches along +X."""
    at, yaw, _ = sample(m, second); person = m['type'] == 'cylinder'
    if not person: P = m['path']; ms = second * 1000 % P[-1]['timeMs']; i = next(i for i in range(len(P) - 1) if ms <= P[i + 1]['timeMs']); a, b = P[i], P[i + 1]; yaw = a['yawRad'] + (ms - a['timeMs']) / (b['timeMs'] - a['timeMs']) * math.remainder(b['yawRad'] - a['yawRad'], math.tau)
    return unreal.Vector(at[0] * 100, -at[1] * 100, height(*at[:2]) * 100), unreal.Rotator(roll=0, pitch=0, yaw=-math.degrees(yaw) - (90 if person else 0))


if __name__ == '__main__': main()

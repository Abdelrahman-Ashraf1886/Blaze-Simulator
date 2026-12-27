"""Build the Pine Valley level for Blaze flights: /Game/Blaze/Worlds/PineValley. Run with Unreal closed, after make_valley.py:

    UnrealEditor-Cmd.exe <repo>/unreal-renderer/BlazeUnreal.uproject -ExecutePythonScript="<repo>/unreal-renderer/pine_valley/build_valley.py" -unattended -nosplash

Safe to run again: the level is made anew, finished assets are kept. Any text in BLAZE_FRESH also makes the materials again; with "meshes", "textures" or a mesh's name in it, those are imported again too. Then package with ../campus_v9/package_viewer.py.
The tag on the sun names the solid shapes and ground heights this level was made with. The viewer refuses a flight with others.
"""
import hashlib, json, math, os, sys
from pathlib import Path
import unreal
HERE = Path(__file__).resolve().parent; ROOT = HERE.parents[1]; DOC = json.loads((HERE / 'valley.json').read_text(encoding='utf8')); ART, MAP, FOLDER, SLOTS = '/Game/Blaze/PineValley', '/Game/Blaze/Worlds/PineValley', 'PineValley', 4; FRESH = os.environ.get('BLAZE_FRESH', ''); SCANS = Path(os.environ.get('BLAZE_POLYHAVEN', 'D:/BuildTools/polyhaven'))
ASSETS = unreal.EditorAssetLibrary; TOOLS = unreal.AssetToolsHelpers.get_asset_tools(); SHADER = unreal.MaterialEditingLibrary; P = unreal.MaterialProperty; F = unreal.CustomMaterialOutputType
ACTORS, LEVELS, MESHES = (unreal.get_editor_subsystem(k) for k in (unreal.EditorActorSubsystem, unreal.LevelEditorSubsystem, unreal.StaticMeshEditorSubsystem))


def bring(file, folder, name=None, again=False):
    t = unreal.AssetImportTask(); [t.set_editor_property(k, v) for k, v in dict(filename=str(file), destination_path=folder, destination_name=name or '', automated=True, replace_existing=True, save=False).items()]; TOOLS.import_asset_tasks([t])


def texture(file, kind, most=2048):
    name = Path(file).stem; path = f'{ART}/Textures/{name}'
    if ASSETS.does_asset_exist(path) and 'textures' not in FRESH: return ASSETS.load_asset(path)
    bring(file, f'{ART}/Textures', name); x = ASSETS.load_asset(path)
    if not x: raise RuntimeError(f'{file} not imported')
    c = unreal.TextureCompressionSettings; [x.set_editor_property(k, v) for k, v in dict(compression_settings=dict(color=c.TC_DEFAULT, leaf=c.TC_BC7, gl=c.TC_NORMALMAP, dx=c.TC_NORMALMAP)[kind], srgb=kind in ('color', 'leaf'), flip_green_channel=kind == 'gl', max_texture_size=most, never_stream=SCANS in Path(file).parents).items()]          # the ground is needed sharp at once
    if kind == 'leaf': x.set_editor_property('alpha_coverage_thresholds', unreal.Vector4(0, 0, 0, .33))       # or needles vanish with distance
    ASSETS.save_loaded_asset(x, False); return x


class Graph:
    def __init__(self, name):
        path = f'{ART}/Materials/{name}'; self.done = ASSETS.does_asset_exist(path) and not FRESH; self.m = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset(name, f'{ART}/Materials', unreal.Material, unreal.MaterialFactoryNew()); self.y = 0
        if not self.done: SHADER.delete_all_material_expressions(self.m)
    def node(self, kind, **values): self.y += 130; e = SHADER.create_material_expression(self.m, getattr(unreal, 'MaterialExpression' + kind), -900, self.y); [e.set_editor_property(k, v) for k, v in values.items()]; return e
    def link(self, a, b, pin):
        a, out = a if isinstance(a, tuple) else (a, '')
        if not SHADER.connect_material_expressions(a, out, b, pin): raise RuntimeError(f'{self.m.get_name()}: {pin} not connected')
    def code(self, text, size, **inputs):
        names = []
        for k in inputs: i = unreal.CustomInput(); i.set_editor_property('input_name', k); names.append(i)
        e = self.node('Custom', code=text, output_type=getattr(F, f'CMOT_FLOAT{size}'), inputs=names); [self.link(v, e, k) for k, v in inputs.items()]; return e
    def number(self, name, value): return self.node('ScalarParameter', parameter_name=name, default_value=value)
    def picture(self, tex, uv, normal=False, name=None):
        S = unreal.MaterialSamplerType; e = self.node('TextureSampleParameter2D' if name else 'TextureSample', texture=tex, sampler_type=S.SAMPLERTYPE_NORMAL if normal else S.SAMPLERTYPE_COLOR, sampler_source=unreal.SamplerSourceMode.SSM_WRAP_WORLD_GROUP_SETTINGS, **(dict(parameter_name=name) if name else {})); uv and self.link(uv, e, 'UVs'); return e
    def finish(self, outputs, **values):
        [self.m.set_editor_property(k, v) for k, v in dict(used_with_instanced_static_meshes=True, **values).items()]
        for prop, e in outputs.items():
            a, out = e if isinstance(e, tuple) else (e, '')
            if not SHADER.connect_material_property(a, out, getattr(P, f'MP_{prop}')): raise RuntimeError(f'{self.m.get_name()}: {prop} not connected')
        SHADER.recompile_material(self.m); ASSETS.save_loaded_asset(self.m, False); return self.m


def ground():
    """Forest floor, leaves, moss, trail, pebbles and rock. Which one lies where comes from the mesh (uv) and the slope."""
    g = Graph('M_ValleyGround')
    if g.done: return g.m
    where, n, uv = g.node('WorldPosition'), g.node('VertexNormalWS'), g.node('TextureCoordinate'); at = lambda size, turn: g.code(f'float a = {turn}; return float2(cos(a) * P.x - sin(a) * P.y, sin(a) * P.x + cos(a) * P.y) / {size}.0;', 2, P=where); scan = lambda s, k: SCANS / s / f'{s}_{k}.jpg'
    layers = dict(Floor=('forest_ground_04', 260, .3), Leaf=('forest_leaves_02', 230, 1.2), Mud=('brown_mud_leaves_01', 240, .7), Trail=('rocky_trail', 300, .5), Pebble=('ganges_river_pebbles', 210, 2.0), Rock=('mossy_rock', 330, .9)); color, bump = {}, {}
    for k, (s, size, turn) in layers.items(): u = at(size, turn); color[k] = (g.picture(texture(scan(s, 'Diffuse'), 'color'), u), 'RGB'); bump[k] = (g.picture(texture(scan(s, 'nor_dx'), 'dx'), u, True), 'RGB')
    patch = g.code('float a = sin(P.x * .0021 + 1.7 * sin(P.y * .0013)) + sin(P.y * .0027 + 1.3 * sin(P.x * .0017)) + .6 * sin((P.x + P.y) * .0061) ; return a * .19 + .5;', 1, P=where); moss = (g.picture(ASSETS.load_asset('/Game/Blaze/CampusV9/Textures/leafy_grass_Diffuse'), at(250, .2)), 'RGB'); wide = (g.picture(texture(scan('forest_ground_04', 'Diffuse'), 'color'), at(1900, 1.9)), 'RGB'); vast = (g.picture(texture(scan('brown_mud_leaves_01', 'Diffuse'), 'color'), at(7300, .1)), 'RGB')
    # The pictures' own light and dark break up the edges between two kinds of ground.
    shares = 'float rough = dot(Wide, .333) * 3.2 + dot(Vast, .333) * 2.4 - 1.0; float trail = smoothstep(.28, .62, saturate(UV.x) + (rough - .5) * .35), green = saturate(max(smoothstep(.12, .75, saturate(-UV.x) + (rough - .5) * .5), .8 * smoothstep(.32, .66, Patch + (rough - .5) * .7))), wet = smoothstep(.25, .7, UV.y + (rough - .5) * .4), stone = smoothstep(.34, .60, 1 - N.z + (rough - .5) * .16), leaf = smoothstep(.35, .8, rough); float mud = smoothstep(.55, .95, 1 - rough + .15); '
    inputs = dict(Wide=wide, Vast=vast, UV=uv, N=n, Patch=patch); mix = lambda a: f'float3 c = lerp({a}Floor, {a}Leaf, leaf * .75); c = lerp(c, {a}Mud, mud * .7); '
    tint = g.code(shares + mix('') + 'float3 lawn = lerp(Moss, float3(dot(Moss, .333), dot(Moss, .333), dot(Moss, .333)), .15) * float3(.46, .76, .36); c = lerp(c, dot(c, .333), .30) * float3(.74, .80, .74); c = lerp(c, lawn, green * .85); c = lerp(c, lerp(Trail, dot(Trail, .333), .35) * float3(.66, .64, .60), trail); c = lerp(c, Rock, stone * (1 - trail)); c = lerp(c, Pebble * lerp(.8, .42, saturate(UV.y)), wet); c *= lerp(.74, 1.18, saturate(rough)); float far = smoothstep(16000, 52000, length(P.xy)); return lerp(c, float3(.030, .042, .018) * lerp(.7, 1.3, saturate(rough)), far * (1 - stone * .5));', 3, P=where, Moss=moss, **inputs, **color)
    turn = g.code(shares + mix('') + 'c = lerp(c, float3(c.xy * .6, 1), green); c = lerp(c, Trail, trail); c = lerp(c, Rock, stone * (1 - trail)); c = lerp(c, Pebble, wet); float near = saturate(1.6 - length(fwidth(P)) / 14); return normalize(N + float3(c.xy * 1.5 * near, 0));', 3, P=where, **inputs, **bump)
    rough = g.code(shares + 'return lerp(.93, .38, wet * saturate(UV.y));', 1, **inputs); return g.finish(dict(BASE_COLOR=tint, NORMAL=turn, ROUGHNESS=rough), tangent_space_normal=False)


def leaves():
    """Needles, ferns and grass from pictures with holes. Light shines through, every plant has its own shade, and the wind of the campus moves them."""
    g = Graph('M_ValleyLeaves')
    if g.done: return g.m
    pic = g.picture(texture(HERE / 'textures/pine_tree_01_twig_color.png', 'leaf'), None, name='Picture'); own, where, time = g.node('PerInstanceRandom'), g.node('WorldPosition'), g.node('Time'); blow = g.node('CollectionParameter', collection=ASSETS.load_asset('/Game/Blaze/CampusV9/Materials/MPC_Wind'), parameter_name='Wind'); tint = g.node('VectorParameter', parameter_name='Tint', default_value=unreal.LinearColor(1, 1, 1, 1)); side = g.node('TwoSidedSign'); thick = g.number('Thick', 1.0); zero = g.node('Constant', r=0.0)
    color = g.code('float3 c = Pic * Tint.rgb * lerp(.74, 1.22, Own); return c * lerp(1, float3(1.12, 1.0, .82), frac(Own * 7.3) * .55);', 3, Pic=(pic, 'RGB'), Tint=tint, Own=own)
    move = g.code('float2 w = Wind.xy; float along = dot(P.xy, w); float g = saturate(.45 + .4 * sin(along * .0011 - Time * .55) + .25 * sin(along * .0027 - Time * 1.3)); float a = Time * 1.7 + P.x * .013 + P.y * .017 + P.z * .009; return float3((w * g * 1.4 + float2(sin(a), .7 * cos(a * 1.31)) * (.35 + .65 * g)) * Sway, .4 * Sway * sin(a * .83));', 3, P=where, Time=time, Wind=blow, Sway=g.number('Sway', 1.8))
    return g.finish(dict(BASE_COLOR=color, SUBSURFACE_COLOR=g.code('return C * float3(.62, .72, .30) * Through;', 3, C=color, Through=g.number('Through', .75)), OPACITY_MASK=g.code('return A * Thick;', 1, A=(pic, 'A'), Thick=thick), ROUGHNESS=g.number('Roughness', .72), SPECULAR=g.number('Shine', .22), NORMAL=g.code('return normalize(lerp(N * Side, float3(0, 0, 1), Up));', 3, N=g.node('VertexNormalWS'), Side=side, Up=g.number('Up', .3)), WORLD_POSITION_OFFSET=move), blend_mode=unreal.BlendMode.BLEND_MASKED, opacity_mask_clip_value=.33, shading_model=unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE, two_sided=True, tangent_space_normal=False, dithered_lod_transition=True)


def solid():
    g = Graph('M_ValleySolid')
    if g.done: return g.m
    pic = g.picture(texture(HERE / 'textures/pine_tree_01_bark_diff.jpg', 'color', 1024), None, name='Picture'); bump = g.picture(texture(HERE / 'textures/pine_tree_01_bark_nor_gl.jpg', 'gl', 1024), None, True, name='Bump'); own = g.node('PerInstanceRandom'); tint = g.node('VectorParameter', parameter_name='Tint', default_value=unreal.LinearColor(1, 1, 1, 1))
    return g.finish(dict(BASE_COLOR=g.code('return Pic * Tint.rgb * lerp(.80, 1.16, Own);', 3, Pic=(pic, 'RGB'), Tint=tint, Own=own), NORMAL=(bump, 'RGB'), ROUGHNESS=g.number('Roughness', .88), SPECULAR=g.number('Shine', .25)), dithered_lod_transition=True)


def water(name, flow):
    """Clear dark water that mirrors the sky, with small moving waves. The stream also shows white where it runs fast."""
    g = Graph(name)
    if g.done: return g.m
    where, time, uv = g.node('WorldPosition'), g.node('Time'), g.node('TextureCoordinate', coordinate_index=1 if False else 0)
    if flow: noise = (g.picture(texture(SCANS / 'mossy_rock/mossy_rock_Diffuse.jpg', 'color'), g.code('return float2(P.x, P.y) / 260 + float2(0, Time * .22);', 2, P=where, Time=time)), 'RGB'); more = (g.picture(texture(SCANS / 'mossy_rock/mossy_rock_Diffuse.jpg', 'color'), g.code('return float2(P.y, P.x) / 410 + float2(Time * .17, .3);', 2, P=where, Time=time)), 'RGB'); white = g.code('return smoothstep(.55, 1.05, dot(A + B, .333) * 2.1) * .55;', 1, A=noise, B=more)
    slope = g.code('float2 g = 0, p = P.xy; float2 d[6] = {float2(.8, .6), float2(-.5, .86), float2(.3, -.95), float2(-.95, -.3), float2(.99, .1), float2(.6, -.8)}; float k[6] = {.021, .034, .055, .083, .13, .21}; for (int i = 0; i < 6; i++) g += d[i] * cos(dot(p, d[i]) * k[i] + Time * (.7 + i * .33) + 2.2 * sin(p.x * .0031 * (i + 1) + p.y * .0043 * i)) * %s; float calm = saturate(1.2 - length(fwidth(P.xy)) / 40); return normalize(float3(-g * calm, 1));' % ('.022' if flow else '.0052'), 3, P=where, Time=time)
    return g.finish(dict(BASE_COLOR=g.code('return lerp(float3(.020, .030, .022), float3(.42, .45, .44), W * .45);', 3, W=white) if flow else g.code('return float3(.010, .021, .019);', 3), NORMAL=slope, ROUGHNESS=g.code('return lerp(.07, .6, W);', 1, W=white) if flow else g.code('return .045;', 1), SPECULAR=g.code('return .55;', 1)), tangent_space_normal=False)


# Part of a name -> sway in cm, tint, how much is cut away. Scanned colours are kept; only grass is pulled from straw to green.
LEAVES = dict(pine_tree_01_twig=(1.8, (.66, 1.02, .62), 1.35), fir_tree_01_twig=(1.6, (.66, .80, .70), 1.35), fern_02=(1.2, (1, 1, 1), 1), grass_medium_01=(1.6, (.56, .88, .48), 1), grass_medium_02=(1.6, (.58, .90, .50), 1), celandine_01=(.8, (1, 1, 1), 1), dandelion_01=(.6, (1, 1, 1), 1))
BUILT = {}
def material(slot):
    if slot in BUILT: return BUILT[slot]
    if slot in ('ground', 'water', 'stream'): BUILT[slot] = dict(ground=ground, water=lambda: water('M_ValleyLake', False), stream=lambda: water('M_ValleyStream', True))[slot](); return BUILT[slot]
    path = f'{ART}/Materials/MI_{slot}'; i = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset(f'MI_{slot}', f'{ART}/Materials', unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew()); leaf = LEAVES.get(slot); pics = HERE / 'textures'; SHADER.set_material_instance_parent(i, leaves() if leaf else solid()); setv = lambda k, v: SHADER.set_material_instance_vector_parameter_value(i, k, unreal.LinearColor(*v, 1)); num = lambda k, v: SHADER.set_material_instance_scalar_parameter_value(i, k, v)
    if leaf: SHADER.set_material_instance_texture_parameter_value(i, 'Picture', texture(next(p for p in (pics / f'{slot}_color.png',) if p.exists()), 'leaf')); num('Sway', leaf[0]); setv('Tint', leaf[1]); num('Up', .25 if 'twig' in slot else .8); num('Through', .5 if 'twig' in slot else .7); num('Thick', leaf[2])
    else: most = 2048 if 'rock' in slot or 'boulder' in slot else 1024; SHADER.set_material_instance_texture_parameter_value(i, 'Picture', texture(pics / f'{slot}_diff.jpg', 'color', most)); SHADER.set_material_instance_texture_parameter_value(i, 'Bump', texture(pics / f'{slot}_nor_gl.jpg', 'gl', most)); setv('Tint', (.62, .74, .80) if 'rock' in slot or 'boulder' in slot else (.86, .90, .92))
    SHADER.update_material_instance(i); ASSETS.save_loaded_asset(i, False); BUILT[slot] = i; return i


def mesh(name, want):
    """One GLB, checked for size and axes."""
    folder = f'{ART}/Meshes/{name}'; found = lambda: [a for a in (ASSETS.load_asset(p) for p in ASSETS.list_assets(folder, True)) if isinstance(a, unreal.StaticMesh)] if ASSETS.does_directory_exist(folder) else []; got = [] if 'meshes' in FRESH or name.split('_lod')[0] in FRESH or (name in DOC['unique'] and FRESH) else found()
    if not got: ASSETS.does_directory_exist(folder) and ASSETS.delete_directory(folder); bring(HERE / f'meshes/{name}.glb', folder); got = found()
    if len(got) != 1: raise RuntimeError(f'{name}: {len(got)} meshes')
    sm = got[0]; b = sm.get_bounding_box(); a, c = want['min'], want['max']; worst = max(abs(e * 100 - q) for e, q in zip((a[0], -c[1], a[2], c[0], -a[1], c[2]), (b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z)))
    if worst > 2: raise RuntimeError(f'{name}: size or axes differ by {worst:.1f} cm')
    n = sm.get_editor_property('nanite_settings')
    if n.enabled: n.set_editor_property('enabled', False); MESHES.set_nanite_settings(sm, n, True)
    for i, s in enumerate(sm.static_materials): key = str(s.get_editor_property('imported_material_slot_name')) if str(s.get_editor_property('imported_material_slot_name')) != 'None' else str(s.material_slot_name); sm.set_material(i, material(key))
    ASSETS.save_loaded_asset(sm, False); return sm


SCREEN = dict(tree=(1.0, .42, .19, .085), rock=(1.0, .22, .07), wood=(1.0, .22, .07), plant=(1.0, .10))
def detailed(name):
    """The mesh with its lighter versions for the distance."""
    rows = DOC['lods'][name]; files = list(rows); sm = mesh(files[0], rows[files[0]]); kind = rows[files[0]]['label']
    if sm.get_num_lods() != len(files):
        for k, f in enumerate(files[1:], 1):
            if MESHES.set_lod_from_static_mesh(sm, k, mesh(f, rows[f]), 0, True) != k: raise RuntimeError(f'{f} is not level {k}')
        MESHES.set_lod_screen_sizes(sm, SCREEN[kind][:len(files)]); ASSETS.save_loaded_asset(sm, False)
    if len(sm.static_materials) > SLOTS: raise RuntimeError(f'{name}: {len(sm.static_materials)} material slots')
    return sm, kind


def ghost(c): c.set_editor_property('use_default_collision', False); c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
def copies(name, sm, rows, kind):
    a = ACTORS.spawn_actor_from_class(unreal.Actor, unreal.Vector()); a.set_actor_label(name); a.set_folder_path(FOLDER); subs = unreal.get_engine_subsystem(unreal.SubobjectDataSubsystem); root = subs.k2_gather_subobject_data_for_instance(a)[0]; handle, why = subs.add_new_subobject(unreal.AddNewSubobjectParams(parent_handle=root, new_class=unreal.HierarchicalInstancedStaticMeshComponent)); c = unreal.SubobjectDataBlueprintFunctionLibrary.get_associated_object(subs.k2_find_subobject_data_from_handle(handle))
    if not c: raise RuntimeError(f'{name}: {why}')
    c.set_editor_property('static_mesh', sm); c.set_editor_property('mobility', unreal.ComponentMobility.STATIC); c.add_instances([unreal.Transform(unreal.Vector(x * 100, -y * 100, z * 100), unreal.Rotator(roll=0, pitch=0, yaw=-w), unreal.Vector(p, q, h)) for x, y, z, w, p, q, h in rows], False, True); ghost(c)
    if c.get_instance_count() != len(rows): raise RuntimeError(f'{name}: {c.get_instance_count()} of {len(rows)} placed')
    small = 'bark_debris' in name or 'dry_branches' in name
    if kind == 'plant' or small: fern = 'fern' in name; c.set_cull_distances(*((5500, 9000) if fern else (3000, 5200))); c.set_cast_shadow(fern); c.set_editor_property('affect_distance_field_lighting', False); c.set_editor_property('affect_dynamic_indirect_lighting', False)
    if kind == 'far': c.set_cast_shadow(False); c.set_editor_property('affect_distance_field_lighting', False)
    return c


def light(tag):
    def spawn(kind, label, **values): a = ACTORS.spawn_actor_from_class(kind, unreal.Vector(0, 0, 3000)); a.set_actor_label(label); a.set_folder_path(f'{FOLDER}/Light'); [a.root_component.set_editor_property(k, v) for k, v in values.items()]; return a
    sun = spawn(unreal.DirectionalLight, 'Valley_Sun', mobility=unreal.ComponentMobility.MOVABLE, intensity=6.2, use_temperature=True, temperature=5500.0, light_source_angle=.55, dynamic_shadow_distance_movable_light=16000.0, dynamic_shadow_cascades=3, cast_cloud_shadows=False); sun.set_actor_rotation(unreal.Rotator(roll=0, pitch=-33, yaw=118), False); sun.tags = [tag]
    spawn(unreal.SkyAtmosphere, 'Valley_Atmosphere', mie_scattering_scale=.007); spawn(unreal.SkyLight, 'Valley_SkyLight', mobility=unreal.ComponentMobility.MOVABLE, real_time_capture=True, intensity=1.7); spawn(unreal.ExponentialHeightFog, 'Valley_Haze', fog_density=.012, fog_height_falloff=.035, start_distance=2500.0, fog_max_opacity=.85, fog_inscattering_luminance=unreal.LinearColor(.20, .25, .29, 1), directional_inscattering_luminance=unreal.LinearColor(.32, .26, .17, 1), directional_inscattering_exponent=7.0)
    clouds = ACTORS.spawn_actor_from_class(unreal.VolumetricCloud, unreal.Vector()); clouds.set_actor_label('Valley_Clouds'); clouds.set_folder_path(f'{FOLDER}/Light'); c = clouds.get_component_by_class(unreal.VolumetricCloudComponent); [c.set_editor_property(k, v) for k, v in dict(view_sample_count_scale=.55, shadow_view_sample_count_scale=.3).items()]
    v = ACTORS.spawn_actor_from_class(unreal.PostProcessVolume, unreal.Vector()); v.set_actor_label('Valley_Look'); v.set_editor_property('unbound', True); look = v.get_editor_property('settings')
    for k, x in dict(auto_exposure_bias=.95, ambient_occlusion_intensity=.6, ambient_occlusion_radius=120.0, vignette_intensity=.22, color_contrast=unreal.Vector4(1.04, 1.04, 1.04, 1), color_saturation=unreal.Vector4(.97, .97, .97, 1), dynamic_global_illumination_method=unreal.DynamicGlobalIlluminationMethod.LUMEN, reflection_method=unreal.ReflectionMethod.LUMEN, bloom_intensity=.4).items(): look.set_editor_property(f'override_{k}', True); look.set_editor_property(k, x)
    v.set_editor_property('settings', look)


def digest(solids):
    """SHA-1 of the solid shapes as colliderDigest in electron/main/renderer-control.ts has it."""
    q = lambda v, s: math.floor(v * s + .5); lines = []
    for _, _, shape, x, y, z, *r in solids:
        high = r[1] if shape == 'c' else r[2]; z = (z - high / 2) + high / 2; half = (0 if shape == 'c' else r[3]) / 2; turn = [0, 0, q(math.sin(half), 1e6), q(math.cos(half), 1e6)]; sign = -1 if next(v for v in reversed(turn) if v) < 0 else 1; size = [r[0], r[1]] if shape == 'c' else [v / 2 for v in r[:3]]
        lines.append('|'.join(map(str, ['cylinder' if shape == 'c' else 'box', *(q(v, 1e4) for v in (x, y, z)), *(v * sign for v in turn), *(q(v, 1e4) for v in size)])))
    return hashlib.sha1(chr(10).join(sorted(lines)).encode()).hexdigest(), len(lines)


def tag():
    """The solid shapes, and the sum of the heights as in BlazeRenderGameMode.cpp."""
    d = json.loads((ROOT / 'src/domain/pine-valley.json').read_text(encoding='utf8')); mark, count = digest(d['solids']); total = 0
    for h in d['terrain']['heightsM']: total = (total * 31 + math.floor(h * 100 + .5)) & 0xffffffff
    return f"BlazePineValley_{mark}_{total}", count


def main():
    if not (LEVELS.load_level(MAP) if ASSETS.does_asset_exist(MAP) else LEVELS.new_level(MAP)): raise RuntimeError(f'Could not open {MAP}')
    old = [a for a in ACTORS.get_all_level_actors() if not isinstance(a, unreal.WorldSettings)]
    if old: ACTORS.destroy_actors(old)
    for name, want in DOC['unique'].items():
        a = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector()); a.set_actor_label(name); a.set_folder_path('PineValley'); c = a.static_mesh_component; c.set_static_mesh(mesh(name, want)); ghost(c); c.set_cast_shadow(name == 'ground')
    shown = 0
    for name, rows in DOC['placements'].items():
        if name.startswith('far_'): files = DOC['lods'][name[4:]]; f = [*files][-1]; copies(name, mesh(f, files[f]), rows, 'far')
        else: copies(name, *(lambda s, k: (s, rows, k))(*detailed(name)))
        shown += len(rows)
    mark, count = tag(); light(mark); LEVELS.save_current_level(); ASSETS.save_directory(ART, True, True)
    ini = HERE.parent / 'Config/DefaultGame.ini'; line = f'+MapsToCook=(FilePath="{MAP}")'; text = ini.read_text(encoding='utf8')
    if line not in text: ini.write_text(text.rstrip('\n') + f'\n{line}\n', encoding='utf8', newline='\n')
    unreal.log(f'PINE VALLEY: PASS, {shown} copies, {count} solid shapes, {mark}')


if __name__ == '__main__': main()

"""Build the V9 campus in Unreal 5.9 from layout.json. Run inside the editor (Python Editor Script Plugin on):

    py "<repo>/unreal-renderer/campus_v9/build_campus.py" corner     Engineering front and garden (stage 5)
    py "<repo>/unreal-renderer/campus_v9/build_campus.py" all        the whole campus (stage 7)

Safe to run again: it clears only actors tagged BlazeCampusV9 and reuses imported assets. The V8 level is not touched.
Run in Unreal 5.9 with "corner" and with "all".
"""
import json, sys
from pathlib import Path
import unreal

HERE = Path(__file__).resolve().parent; DOC = json.loads((HERE / 'layout.json').read_text(encoding='utf8')); ART = '/Game/Blaze/CampusV9'; TAG = 'BlazeCampusV9'
AREA = sys.argv[1] if len(sys.argv) > 1 else 'corner'; MAP = f'/Game/Blaze/Worlds/CampusV9_{AREA.capitalize()}'
CORNER = (195, 0, 480, 230)     # west, south, east, north in metres: Medicine front, garden, AI, Engineering
ALSO = ('M', 'M-minaret', 'mosque-dome')      # the mosque stands 11 m west of the corner and closes the view over the plaza
PLANTS = HERE / 'plants/plants.json'
if PLANTS.exists():             # step 04: lighter, fuller plants in the places of the kit's, and grass on the lawns. From make_plants.py
    PLANTS = json.loads(PLANTS.read_text(encoding='utf8')); DOC['meshes'].update(PLANTS['meshes']); DOC['materials'] = {**PLANTS['materials'], **DOC['materials']}; DOC['placements'].update({new: DOC['placements'].pop(old) for old, new in PLANTS['replaces'].items()}, grass_patch=PLANTS['grass'])
else: PLANTS = dict(meshes={})
# Step 10. Colours set against target/, measured at the same spots in both pictures. layout.json keeps the plain ones.
[DOC['materials'][k].update(color=v) for k, v in dict(stucco='e8dfc9', stucco_dark='81868b', concrete='b3ada0', paving='b5aca0', dirt='b09a74', asphalt='565c67', sand='c9b88d', grass='849850', sport='7c9e5f', blade='92a552', blade_dry='c2b968').items() if k in DOC['materials']]
FRESH = set()                   # names of finished materials to make again in place, from the command line: fresh=glass,water
[FRESH.update(a[6:].split(',')) for a in sys.argv if a.startswith('fresh=')]
ASSETS = unreal.EditorAssetLibrary; TOOLS = unreal.AssetToolsHelpers.get_asset_tools(); SHADER = unreal.MaterialEditingLibrary
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem); LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)


# Poly Haven sets in surfaces/ (CC0): tile size in cm and mean linear colour. Dividing by the mean keeps the colours of layout.json.
SETS = dict(plaster=('painted_plaster_wall', 200, (.4146, .3736, .3576)), asphalt=('asphalt_04', 404, (.2442, .2283, .2157)), paving=('rectangular_paving', 200, (.2183, .1529, .0916)), sand=('sandy_gravel', 210, (.4286, .3739, .3098)), grass=('leafy_grass', 200, (.3278, .2402, .1055)))
# Material name: set, how much of its grain, of its relief and of the large soft patches that hide the tiling.
SURFACES = dict(stucco=('plaster', .7, .6, .10), stucco_dark=('plaster', .8, .6, .12), concrete=('plaster', 1, .8, .25), band=('plaster', .8, .6, .1), kerb=('plaster', 1, .8, .2), asphalt=('asphalt', .8, 1, .05), paving=('paving', .5, .5, .15), sand=('sand', .9, 1, .12), dirt=('sand', 1, 1.2, .3), grass=('grass', .8, 1, .3), sport=('grass', .4, .4, .15), bark=('sand', 1, 1.6, .3), trunk=('sand', 1, 1.6, .3))
# Step 07. Dirt on walls (rain streaks, dust at the foot) and sand blown over floors, 0 to 1.
DIRT = dict(stucco=(.55, 0), stucco_dark=(.4, 0), concrete=(.6, .2), band=(.5, .15), kerb=(1, .35), asphalt=(0, .08), paving=(0, .14))
# Step 12. Floors that read ground/ground_map.png: sand creeping in from road edges, tyre tracks, bare gravel, wind ripples, dark joints between slabs, 0 to 1.
FLOORS = dict(sand=(0, 1, 1, 1), dirt=(0, .8, .25, .3), asphalt=(1, .35, 0, 0), paving=(0, 0, 0, 0, 1))
# Mirrors: colour that tints the reflection, how much of a mirror, size of one pane in cm.
MIRRORS = dict(glass_bus=((.17, .29, .30), .55, 190), water=((.03, .13, .15), 0, 0))
# Leaves: how far the tips sway in cm, and how far a blade sinks into the lawn as it fades out with distance.
FOLIAGE = dict(leaf=(3, 0), leaf_dark=(3, 0), leaf_dry=(1.5, 0), blade=(.8, 9), blade_dry=(.8, 9))
# One wind for plants and effects (step 11), from the north-west as on this coast: direction (east, south), speed in cm/s, strength of the gusts 0 to 1.
WIND = (.707, .707, 520, 1)
GUST = 'float2 w = Wind.xy; float along = dot(p, w), side = dot(p, float2(-w.y, w.x)); float g = saturate(.42 + .4 * sin(along * .0009 - Time * Wind.z * .0009) + .3 * sin(side * .0013 + along * .0021 - Time * Wind.z * .0021)); g *= g * Wind.a; '
SIDE = 'float3 a = abs(N); '      # picks the flat projection that faces the surface: ground, or one of two wall directions


def linear(color): return [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in (int(color[i:i + 2], 16) / 255 for i in (0, 2, 4))]


def surface_texture(source, kind):
    path = f'{ART}/Textures/{source}_{kind}'
    if ASSETS.does_asset_exist(path): return ASSETS.load_asset(path)
    t = unreal.AssetImportTask(); [t.set_editor_property(k, v) for k, v in dict(filename=str(HERE / 'surfaces' / f'{source}_{kind}.jpg'), destination_path=f'{ART}/Textures', automated=True, replace_existing=True, save=False).items()]; TOOLS.import_asset_tasks([t]); x = ASSETS.load_asset(path)
    if not x: raise RuntimeError(f'Texture not imported: {source}_{kind}')
    c = unreal.TextureCompressionSettings; x.set_editor_property('compression_settings', dict(Diffuse=c.TC_DEFAULT, nor_dx=c.TC_NORMALMAP, Rough=c.TC_MASKS)[kind]); x.set_editor_property('srgb', kind == 'Diffuse'); ASSETS.save_loaded_asset(x, False); return x


def ground_picture(name):
    path = f'{ART}/Textures/{name}'
    if ASSETS.does_asset_exist(path) and name not in FRESH: return ASSETS.load_asset(path)
    t = unreal.AssetImportTask(); [t.set_editor_property(k, v) for k, v in dict(filename=str(HERE / f'ground/{name}.png'), destination_path=f'{ART}/Textures', automated=True, replace_existing=True, save=False).items()]; TOOLS.import_asset_tasks([t]); x = ASSETS.load_asset(path); x.set_editor_property('srgb', False); x.set_editor_property('compression_settings', unreal.TextureCompressionSettings.TC_MASKS)
    if name == 'ground_map': [x.set_editor_property(k, unreal.TextureAddress.TA_CLAMP) for k in ('address_x', 'address_y')]
    FRESH.discard(name); ASSETS.save_loaded_asset(x, False); return x


def surface_parent(floor=False):
    """One textured material for all surfaces, projected in world space so parts join without seams or stretching."""
    name = 'M_Floor' if floor else 'M_Surface'; path = f'{ART}/Materials/{name}'; m = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else None
    if m and name not in FRESH: return m
    if m: SHADER.delete_all_material_expressions(m); FRESH.discard(name)
    m = m or TOOLS.create_asset(name, f'{ART}/Materials', unreal.Material, unreal.MaterialFactoryNew()); P = unreal.MaterialProperty; T = unreal.MaterialSamplerType; F = unreal.CustomMaterialOutputType
    def node(kind, x, y, **values): e = SHADER.create_material_expression(m, kind, x, y); [e.set_editor_property(k, v) for k, v in values.items()]; return e
    def named(k): i = unreal.CustomInput(); i.set_editor_property('input_name', k); return i
    def number(name, value, y): return node(unreal.MaterialExpressionScalarParameter, -1100, y, parameter_name=name, default_value=value)
    def color(name, y): return node(unreal.MaterialExpressionVectorParameter, -1100, y, parameter_name=name, default_value=unreal.LinearColor(.5, .5, .5, 1))
    def custom(code, kind, x, y, **inputs):
        e = node(unreal.MaterialExpressionCustom, x, y, code=code, output_type=kind, inputs=[named(k) for k in inputs])
        for k, (source, pin) in inputs.items():
            if not SHADER.connect_material_expressions(source, pin, e, k): raise RuntimeError(f'M_Surface: {k} not connected')
        return e
    def sample(name, source, kind, sampler, uv, y):
        e = node(unreal.MaterialExpressionTextureSampleParameter2D, -500, y, parameter_name=name, texture=surface_texture(source, kind), sampler_type=sampler)
        if not SHADER.connect_material_expressions(uv, '', e, 'UVs'): raise RuntimeError(f'M_Surface: {name} has no coordinates')
        return e
    where, n = (node(unreal.MaterialExpressionWorldPosition, -1100, 0), ''), (node(unreal.MaterialExpressionVertexNormalWS, -1100, 120), ''); size = (number('Size', 200, 240), ''); first = SETS['plaster'][0]
    flat = SIDE + 'return (a.z > .6 ? P.xy : a.x > a.y ? P.yz : P.xz) / Size'
    near = custom(flat + ';', F.CMOT_FLOAT2, -800, 0, P=where, N=n, Size=size); far = custom(flat + ' * .13;', F.CMOT_FLOAT2, -800, 200, P=where, N=n, Size=size)
    base = sample('Diffuse', first, 'Diffuse', T.SAMPLERTYPE_COLOR, near, 0); soft = sample('Patches', first, 'Diffuse', T.SAMPLERTYPE_COLOR, far, 250); relief = sample('Normal', first, 'nor_dx', T.SAMPLERTYPE_NORMAL, near, 500); rough = sample('Rough', first, 'Rough', T.SAMPLERTYPE_MASKS, near, 750)
    wide = custom('float3 a = abs(N); return a.z > .6 ? P.xy / 3700 : float2((a.x > a.y ? P.y : P.x) / 640, P.z / 9000);', F.CMOT_FLOAT2, -800, 350, P=where, N=n); streak = sample('Streaks', first, 'Diffuse', T.SAMPLERTYPE_COLOR, wide, 1000)      # stretched downwards on walls, very large on floors
    calm = 'Grain * lerp(1, .15, saturate(length(fwidth(P)) * 14 / Size - .2))' if floor else 'Grain'          # from the air a small tile would show as a pattern
    tint = custom(f'float3 g = lerp(1, Near / Mean, {calm});' + ' float p = lerp(1, clamp(Far.g / Mean.g, .5, 1.6), Patch); float3 c = saturate(Color * g * p), sand = float3(.52, .41, .27); float s = Streak.g / Mean.g, wall = step(abs(N.z), .6); float run = saturate((1.0 - s) * 3.2) * saturate(P.z / 500 + .35), foot = saturate(1 - P.z / 110) * saturate(.5 + 1.5 * (s - .8)); c *= 1 - wall * Dirt * .55 * run; c = lerp(c, sand * .8, wall * Dirt * .7 * foot * foot); float drift = saturate((s * Far.g / Mean.g - .92) * 2.4); return lerp(c, sand, (1 - wall) * Dust * drift);', F.CMOT_FLOAT3, -150, 0, Near=(base, 'RGB'), Far=(soft, 'RGB'), Mean=(color('Mean', 360), ''), Color=(color('Color', 480), ''), Streak=(streak, 'RGB'), N=n, P=where, Dirt=(number('Dirt', 0, 900), ''), Dust=(number('Dust', 0, 1000), ''), Grain=(number('Grain', 1, 600), ''), Patch=(number('Patch', .2, 700), ''), **(dict(Size=size) if floor else {}))
    bump = custom(SIDE + 'float3 u = a.z <= .6 && a.x > a.y ? float3(0, 1, 0) : float3(1, 0, 0), v = a.z > .6 ? float3(0, 1, 0) : float3(0, 0, 1); return normalize(N + (u * T.x + v * T.y) * Relief' + (' * lerp(1, .1, saturate(length(fwidth(P)) * 14 / Size - .2))' if floor else '') + ');', F.CMOT_FLOAT3, -150, 500, N=n, T=(relief, 'RGB'), Relief=(number('Relief', 1, 800), ''), **(dict(P=where, Size=size) if floor else {}))
    if floor:
        def wide_picture(name, code, y): e = node(unreal.MaterialExpressionTextureSample, -500, y, texture=ground_picture(name), sampler_type=T.SAMPLERTYPE_MASKS); u = custom(code, F.CMOT_FLOAT2, -800, y, P=where); SHADER.connect_material_expressions(u, '', e, 'UVs'); return (e, 'RGB')
        plan, broad, vast, fine = wide_picture('ground_map', 'return float2(P.x / 100 + 640, P.y / 100 + 790) / 1640;', 1300), wide_picture('noise', 'return P.xy / 37000;', 1500), wide_picture('noise', 'return P.yx / 260000 + .3;', 1700), wide_picture('noise', 'return P.xy / 2300;', 1900); flags = {k: (number(k, 0, 2100 + 100 * i), '') for i, k in enumerate(('Creep', 'Track', 'Gravel', 'Ripple', 'Joint'))}
        zone = 'float2 o = abs(float2(P.x / 100 - 180, P.y / 100 + 30)); float off = smoothstep(700, 800, max(o.x, o.y)); float bare = Gravel * lerp(Plan.b, smoothstep(.42, .66, Broad.r * .6 + Vast.r * .4), off); '
        tint = custom(zone + 'float3 c = Base, sand = float3(.52, .41, .27); c *= lerp(1, (.80 + .30 * Broad.r) * (.86 + .28 * Vast.r), max(Gravel, .3)); c = lerp(c, float3(.37, .30, .215) * (.55 + .9 * Fine.b), bare * .62); c *= 1 - Track * Plan.g * (.55 + .1 * Creep); float k = smoothstep(.34, .95, lerp(Plan.r, .3, off) * 1.05 + 1.1 * (Fine.g - .5) + .5 * (Broad.g - .5)); float2 q = P.xy / float2(40, 20); q.x += .5 * fmod(abs(floor(q.y)), 2); float2 e = min(frac(q), 1 - frac(q)) * float2(40, 20); float fw = max(length(ddx(P.xy)), length(ddy(P.xy))) + .01; float gap = saturate((.55 + fw - min(e.x, e.y)) / fw) * saturate(1.6 / fw); float slab = frac(sin(dot(floor(q), float2(12.99, 78.23))) * 43758.5); c *= lerp(1, lerp(1, .9 + .2 * slab, saturate(9 / fw)) * (1 - .62 * gap), Joint); return saturate(lerp(c, sand * (.8 + .3 * Fine.b), k * Creep * .88));', F.CMOT_FLOAT3, 150, 0, Base=(tint, ''), P=where, Plan=plan, Broad=broad, Vast=vast, Fine=fine, **{k: flags[k] for k in ('Creep', 'Track', 'Gravel', 'Joint')})
        bump = custom(zone + 'float w = max(length(ddx(P.xy)), length(ddy(P.xy))); float2 d = normalize(float2(.707, .707) + .5 * (Fine.rg - .5)); float a = dot(P.xy, float2(.707, .707)) * .42 + 26 * Fine.r + 14 * Broad.g; float s = cos(a) * .22 * Ripple * saturate(1 - w / 5) * saturate(1 - 2.2 * bare) * (1 - .9 * Plan.g) * smoothstep(.35, .6, Fine.r + .3 * (Broad.b - .5)); return normalize(Base - float3(d * s, 0));', F.CMOT_FLOAT3, 150, 500, Base=(bump, ''), P=where, Plan=plan, Broad=broad, Vast=vast, Fine=fine, Gravel=flags['Gravel'], Ripple=flags['Ripple'])
    m.set_editor_property('tangent_space_normal', False); m.set_editor_property('used_with_instanced_static_meshes', True)
    for source, pin, target in ((tint, '', P.MP_BASE_COLOR), (bump, '', P.MP_NORMAL), (rough, 'R', P.MP_ROUGHNESS)):
        if not SHADER.connect_material_property(source, pin, target): raise RuntimeError(f'M_Surface: {target} not connected')
    SHADER.recompile_material(m); ASSETS.save_loaded_asset(m, False); return m


def surface(name, spec):
    path = f'{ART}/Materials/MI_{name}'; kind, grain, relief, patch = SURFACES[name]; source, size, mean = SETS[kind]
    i = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset(f'MI_{name}', f'{ART}/Materials', unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
    SHADER.set_material_instance_parent(i, surface_parent(name in FLOORS))
    for k, v in dict(Diffuse='Diffuse', Patches='Diffuse', Normal='nor_dx', Rough='Rough').items(): SHADER.set_material_instance_texture_parameter_value(i, k, surface_texture(source, v))
    for k, v in dict(Size=size, Grain=grain, Relief=relief, Patch=patch, **dict(zip(('Dirt', 'Dust'), DIRT.get(name, (0, 0)))), **dict(zip(('Creep', 'Track', 'Gravel', 'Ripple', 'Joint'), FLOORS.get(name, ())))).items(): SHADER.set_material_instance_scalar_parameter_value(i, k, v)
    for k, v in dict(Mean=mean, Color=linear(spec['color'])).items(): SHADER.set_material_instance_vector_parameter_value(i, k, unreal.LinearColor(*v, 1))
    SHADER.update_material_instance(i); ASSETS.save_loaded_asset(i, False); return i


def wind():
    """The wind as numbers every material can read. Change it here, or at run time in the collection."""
    path = f'{ART}/Materials/MPC_Wind'; c = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset('MPC_Wind', f'{ART}/Materials', unreal.MaterialParameterCollection, unreal.MaterialParameterCollectionFactoryNew())
    rows = c.get_editor_property('vector_parameters'); v = rows[0] if len(rows) else unreal.CollectionVectorParameter(); v.set_editor_property('parameter_name', 'Wind'); v.set_editor_property('default_value', unreal.LinearColor(*WIND)); c.set_editor_property('vector_parameters', [v]); ASSETS.save_loaded_asset(c, False); return c


def foliage_parent():
    """Thin leaves: light shines through, every plant has its own shade, roots are darker than tips (UV.y), tips sway."""
    path = f'{ART}/Materials/M_Foliage'
    m = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else None
    if m and 'foliage' not in FRESH: return m
    if m: SHADER.delete_all_material_expressions(m); FRESH.discard('foliage')
    m = m or TOOLS.create_asset('M_Foliage', f'{ART}/Materials', unreal.Material, unreal.MaterialFactoryNew()); P = unreal.MaterialProperty; F = unreal.CustomMaterialOutputType
    def node(kind, y, **values): e = SHADER.create_material_expression(m, kind, -900, y); [e.set_editor_property(k, v) for k, v in values.items()]; return e
    def named(k): i = unreal.CustomInput(); i.set_editor_property('input_name', k); return i
    def custom(code, y, **inputs):
        e = SHADER.create_material_expression(m, unreal.MaterialExpressionCustom, -300, y); e.set_editor_property('code', code); e.set_editor_property('output_type', F.CMOT_FLOAT3); e.set_editor_property('inputs', [named(k) for k in inputs])
        for k, source in inputs.items():
            if not SHADER.connect_material_expressions(source, '', e, k): raise RuntimeError(f'M_Foliage: {k} not connected')
        return e
    color = node(unreal.MaterialExpressionVectorParameter, 0, parameter_name='Color', default_value=unreal.LinearColor(.2, .3, .1, 1)); uv = node(unreal.MaterialExpressionTextureCoordinate, 200); own = node(unreal.MaterialExpressionPerInstanceRandom, 300); where = node(unreal.MaterialExpressionWorldPosition, 400); time = node(unreal.MaterialExpressionTime, 500); blow = node(unreal.MaterialExpressionCollectionParameter, 550, collection=wind(), parameter_name='Wind'); fade = node(unreal.MaterialExpressionPerInstanceFadeAmount, 600)
    sway, sink, rough = (node(unreal.MaterialExpressionScalarParameter, 700 + 100 * i, parameter_name=k, default_value=v) for i, (k, v) in enumerate((('Sway', 2), ('Sink', 0), ('Roughness', .7))))
    tint = custom('return Color * lerp(.68, 1.18, saturate(UV.y)) * lerp(.78, 1.22, Own);', 0, Color=color, UV=uv, Own=own)
    through = custom('return Base * float3(.75, .8, .35);', 200, Base=tint)
    move = custom('float2 p = P.xy; ' + GUST + 'float t = saturate(UV.y); float a = Time * 1.3 + P.x * .008 + P.y * .011; float2 f = float2(sin(a) + .4 * sin(a * 2.7), .6 * cos(a * .8)) * (.6 + g) + w * g * 2.2; return float3(f, 0) * Sway * t * t - float3(0, 0, Sink * t * (1 - Fade));', 400, UV=uv, Time=time, P=where, Sway=sway, Sink=sink, Fade=fade, Wind=blow)
    side = node(unreal.MaterialExpressionTwoSidedSign, 900); up = custom('return float3(0, 0, Side);', 600, Side=side)    # leaf normals are modelled, so the back of a leaf must not flip them
    m.set_editor_property('shading_model', unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE); m.set_editor_property('two_sided', True); m.set_editor_property('used_with_instanced_static_meshes', True)
    for source, target in ((tint, P.MP_BASE_COLOR), (through, P.MP_SUBSURFACE_COLOR), (rough, P.MP_ROUGHNESS), (move, P.MP_WORLD_POSITION_OFFSET), (up, P.MP_NORMAL)):
        if not SHADER.connect_material_property(source, '', target): raise RuntimeError(f'M_Foliage: {target} not connected')
    SHADER.recompile_material(m); ASSETS.save_loaded_asset(m, False); return m


def foliage(name, spec):
    path = f'{ART}/Materials/MI_{name}'; i = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset(f'MI_{name}', f'{ART}/Materials', unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
    SHADER.set_material_instance_parent(i, foliage_parent()); SHADER.set_material_instance_vector_parameter_value(i, 'Color', unreal.LinearColor(*linear(spec['color']), 1))
    for k, v in zip(('Sway', 'Sink', 'Roughness'), (*FOLIAGE[name], spec['roughness'])): SHADER.set_material_instance_scalar_parameter_value(i, k, v)
    SHADER.update_material_instance(i); ASSETS.save_loaded_asset(i, False); return i


def mirror(name, spec):
    """Glass that reflects the sky, each pane turned a hair and some with blinds, or water with small moving waves."""
    path = f'{ART}/Materials/M_{name}_mirror'; m = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else None
    if m and name not in FRESH: return m
    if m: SHADER.delete_all_material_expressions(m); FRESH.discard(name)
    tint, metal, pane = MIRRORS[name]; m = m or TOOLS.create_asset(f'M_{name}_mirror', f'{ART}/Materials', unreal.Material, unreal.MaterialFactoryNew()); P = unreal.MaterialProperty; F = unreal.CustomMaterialOutputType
    def node(kind, y, **v): e = SHADER.create_material_expression(m, kind, -900, y); [e.set_editor_property(k, x) for k, x in v.items()]; return e
    where, n, time = node(unreal.MaterialExpressionWorldPosition, 0), node(unreal.MaterialExpressionVertexNormalWS, 150), node(unreal.MaterialExpressionTime, 300); links = []
    def custom(code, kind, y, **inputs):
        names = []
        for k in inputs: i = unreal.CustomInput(); i.set_editor_property('input_name', k); names.append(i)
        e = SHADER.create_material_expression(m, unreal.MaterialExpressionCustom, -400, y); e.set_editor_property('code', code); e.set_editor_property('output_type', kind); e.set_editor_property('inputs', names); links.extend(SHADER.connect_material_expressions(x, '', e, k) for k, x in inputs.items()); return e
    if pane:
        cell = f'float2 c = floor(float2(dot(P.xy, normalize(float2(-N.y, N.x) + 1e-4)), P.z) / {pane}.0); float h = frac(sin(dot(c, float2(12.99, 78.23))) * 43758.5), q = frac(sin(dot(c, float2(39.35, 11.14))) * 24634.6); '
        base = custom(cell + 'return float3(%s, %s, %s) * lerp(.72, 1.12, h) * (q > .86 ? 1.25 : 1);' % tint, F.CMOT_FLOAT3, 0, P=where, N=n); bump = custom(cell + 'return normalize(N + float3(-N.y, N.x, 0) * (h - .5) * .035 + float3(0, 0, 1) * (q - .5) * .03);', F.CMOT_FLOAT3, 300, P=where, N=n)
    else:
        base = custom('float d = .5 + .5 * sin(P.x * .0031 + sin(P.y * .0047)); return float3(%s, %s, %s) * lerp(.8, 1.1, d);' % tint, F.CMOT_FLOAT3, 0, P=where)
        bump = custom('float2 g = 0; float2 p = P.xy; float2 d[5] = {float2(.8, .6), float2(-.5, .86), float2(.3, -.95), float2(-.95, -.3), float2(.99, .1)}; float k[5] = {.035, .052, .081, .127, .19}; for (int i = 0; i < 5; i++) g += d[i] * cos(dot(p, d[i]) * k[i] + Time * (1 + i * .35) + 2 * sin(p.x * .004 + p.y * .005 * i)) * .0065; return normalize(float3(-g, 1));', F.CMOT_FLOAT3, 300, P=where, Time=time)
    fixed = []
    for y, v in ((500, metal), (600, spec['roughness'])): e = SHADER.create_material_expression(m, unreal.MaterialExpressionConstant, -400, y); e.set_editor_property('r', float(v)); fixed.append(e)
    m.set_editor_property('tangent_space_normal', False); m.set_editor_property('used_with_instanced_static_meshes', True); links += [SHADER.connect_material_property(e, '', t) for e, t in ((base, P.MP_BASE_COLOR), (bump, P.MP_NORMAL), (fixed[0], P.MP_METALLIC), (fixed[1], P.MP_ROUGHNESS))]
    if not all(links): raise RuntimeError(f'{name}: a node is not connected')
    SHADER.recompile_material(m); ASSETS.save_loaded_asset(m, False); return m


# Step 13. One room behind every window part, drawn inside the pane: no geometry and no pictures. Lengths in cm, in the space of the part: 720 wide, 390 to the ceiling, 600 deep.
ROOMS = """
#define HASH(k) frac(sin(Id * 91.7 + room * 17.3 + (k) * 12.9898) * 43758.5453)
float3 n = normalize(N + 1e-5), d = P - Eye; float2 t = float2(-n.y, n.x); float room = floor((dot(P.xy, t) + 360) / 720);
float u = dot(P.xy, t) + 360 - room * 720, z = P.z, du = dot(d.xy, t), dn = max(-dot(d.xy, n.xy), .02 * length(d)), dz = d.z; float far = length(fwidth(P));
float tu = (du > 0 ? 720 - u : -u) / (abs(du) < 1e-3 ? 1e-3 : du), tz = (dz > 0 ? 390 - z : -z) / (abs(dz) < 1e-3 ? 1e-3 : dz), tn = 600 / dn, s = max(min(tu, min(tz, tn)), 0);
float3 h = float3(u + du * s, dn * s, z + dz * s); float a = HASH(1), b = HASH(2), c = HASH(3), e = HASH(4); float night = 1 - saturate(dot(ResolvedView.AtmosphereLightIlluminanceOnGroundPostTransmittance[0].rgb, .333) * 2 - .8); bool lit = HASH(5) > lerp(.62, .55, night);      // the brightness of the sun or moon tells day from night
float3 wall = a < .4 ? float3(.62, .58, .50) : a < .7 ? float3(.50, .58, .60) : a < .87 ? float3(.52, .58, .47) : float3(.64, .50, .38), col; float glow = 0;
if (s == tn) {                                                   // back wall: a door, a board or shelves
  col = wall; float door = 90 + 430 * b; float2 q = float2(h.x - door, h.z);
  if (q.x > 0 && q.x < 95 && q.y < 212) col = q.x > 6 && q.x < 89 && q.y < 206 ? float3(.30, .19, .11) : float3(.7, .68, .62);
  float left = door > 330 ? 40 : 380; q = float2(h.x - left, h.z);
  if (c < .5) { if (q.x > 0 && q.x < 240 && q.y > 95 && q.y < 215) col = q.x > 5 && q.x < 235 && q.y > 100 && q.y < 210 ? float3(.82, .84, .84) : float3(.2, .2, .2); }
  else if (q.x > 0 && q.x < 220 && q.y < 200) { float2 g = frac(q / float2(55, 40)); col = g.y < .1 || g.x < .05 ? float3(.42, .30, .19) : lerp(float3(.16, .12, .09), float3(.7, .35, .2) * (.4 + frac(sin(floor(q.x / 7) * 7.1 + floor(q.y / 40)) * 437.5)), step(g.y, .72)); }
} else if (s == tz) {
  if (dz > 0) { float2 g = abs(frac(h.xy / float2(240, 200)) - .5) * float2(240, 200); col = .72; float w = saturate(.5 + (60 - g.x) / max(far * 4, 2)) * saturate(.5 + (15 - g.y) / max(far * 4, 2)); glow = lit ? w * 1.6 : 0; col = lerp(col, .85, w); }
  else { float2 g = frac(h.xy / 60); col = lerp(float3(.40, .36, .30), float3(.27, .24, .2), (g.x < .03 || g.y < .03) && far < 2 ? 1 : 0); }
} else { col = wall * .86; if (h.y > 330 && h.y < 480 && h.z < 185 && e > .4) col = frac(h.y / 50) < .05 ? float3(.1, .1, .1) : float3(.34, .36, .37); }
for (int i = 1; i >= 0; i--) {                                   // two rows of desks, chairs, screens and now and then a person, as flat shapes
  float deep = i ? 400 : 210, k = deep / dn; if (k > s) continue; float2 q = float2(u + du * k, z + dz * k); float at = q.x / 180 + e * .7, m = floor(at), r = frac(sin(m * 31.7 + Id * 57.1 + i * 9.3) * 24634.6); q.x = (at - m) * 180;
  if (q.y < 0 || q.y > 180 || r < .22) continue; bool top = q.y > 70 && q.y < 75 && q.x > 12 && q.x < 158, leg = q.y <= 70 && (abs(q.x - 17) < 3 || abs(q.x - 153) < 3 || (r > .6 && q.x > 105 && q.x < 153 && q.y > 12)), panel = q.y > 30 && q.y <= 70 && q.x > 20 && q.x < 105 && r > .75;
  bool screen = r > .45 && abs(q.x - 70) < 27 && abs(q.y - 102) < 17, foot = r > .45 && abs(q.x - 70) < 4 && q.y >= 75 && q.y < 86, chair = abs(q.x - 118) < 22 && q.y > 46 && q.y < 96 && r > .35, head = r > .8 && length((q - float2(118, 126)) * float2(1, .8)) < 10, body = r > .8 && abs(q.x - 118) < 20 - max(q.y - 100, 0) * .5 && q.y > 60 && q.y < 116;
  if (top || leg || panel) { col = top ? float3(.55, .42, .28) : float3(.30, .23, .16); h.y = deep; glow = 0; } if (chair) { col = float3(.07, .08, .11); h.y = deep; glow = 0; } if (body) { col = frac(r * 37) > .5 ? float3(.5, .52, .55) : float3(.12, .16, .28); h.y = deep; glow = 0; } if (head) { col = float3(.16, .09, .06); h.y = deep; glow = 0; } if (screen || foot) { col = .03; h.y = deep; glow = 0; }
}
float day = lerp(1, .015, night) * (.06 + .62 * exp(-h.y / 210) * (h.z < 5 ? 1.25 : 1)); float3 inside = col * (day + (lit ? .42 : 0) * float3(1, .97, .9)) + glow;
float pane = floor(u / 120), low = 385 - (HASH(6) < .7 ? 0 : HASH(7) < .4 ? 290 * HASH(8) : 60 + 250 * frac(HASH(8) + frac(sin(pane * 7.7 + Id * 3.1) * 437.5) * .45)); float cloth = HASH(9) > .93 ? (abs(u - 360) > 150 + 140 * HASH(8) ? 1 : 0) : smoothstep(-1, 1, (z - low) / max(far, .5));
float shade = HASH(9) > .93 ? .75 + .25 * sin(u * .55) : z - low < 4 ? .55 : 1; return float4(inside * (1 - cloth) + cloth * shade * night * (lit ? .22 : 0) * float3(1, .86, .66), cloth * shade) * Rooms;
"""


def rooms(spec):
    """Window glass: a dark tinted mirror with a room behind it that shifts as you walk past, some with lights on, people or blinds."""
    path = f'{ART}/Materials/M_glass_mirror'; m = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else None
    if m and 'glass' not in FRESH: return m
    if m: SHADER.delete_all_material_expressions(m); FRESH.discard('glass')
    m = m or TOOLS.create_asset('M_glass_mirror', f'{ART}/Materials', unreal.Material, unreal.MaterialFactoryNew()); P = unreal.MaterialProperty; F = unreal.CustomMaterialOutputType; S = unreal.MaterialPositionTransformSource; links = []
    def node(kind, x, y, **v): e = SHADER.create_material_expression(m, kind, x, y); [e.set_editor_property(k, q) for k, q in v.items()]; return e
    def join(a, b, pin, out=''): links.append(SHADER.connect_material_expressions(a, out, b, pin)); return b
    def custom(code, kind, x, y, **inputs):
        names = []
        for k in inputs: i = unreal.CustomInput(); i.set_editor_property('input_name', k); names.append(i)
        e = node(unreal.MaterialExpressionCustom, x, y, code=code, output_type=kind, inputs=names); [join(q, e, k) for k, q in inputs.items()]; return e
    local = lambda e, y: join(e, node(unreal.MaterialExpressionTransformPosition, -1000, y, transform_source_type=S.TRANSFORMPOSSOURCE_WORLD, transform_type=S.TRANSFORMPOSSOURCE_INSTANCE), '')
    normal = node(unreal.MaterialExpressionVertexNormalWS, -1300, 300); flat = join(normal, node(unreal.MaterialExpressionTransform, -1000, 300, transform_source_type=unreal.MaterialVectorCoordTransformSource.TRANSFORMSOURCE_WORLD, transform_type=unreal.MaterialVectorCoordTransform.TRANSFORM_INSTANCE), '')
    where, own = node(unreal.MaterialExpressionWorldPosition, -1300, 0), node(unreal.MaterialExpressionPerInstanceRandom, -1000, 450); view = custom(ROOMS, F.CMOT_FLOAT4, -600, 0, P=local(where, 0), Eye=local(node(unreal.MaterialExpressionCameraPositionWS, -1300, 150), 150), N=flat, Id=own, Rooms=node(unreal.MaterialExpressionScalarParameter, -900, 600, parameter_name='Rooms', default_value=1.0))
    room = join(view, node(unreal.MaterialExpressionComponentMask, -350, 0, r=True, g=True, b=True, a=False), ''); cloth = join(view, node(unreal.MaterialExpressionComponentMask, -350, 150, r=False, g=False, b=False, a=True), '')
    number = lambda name, value, y: node(unreal.MaterialExpressionScalarParameter, -600, y, parameter_name=name, default_value=value); sight = node(unreal.MaterialExpressionFresnel, -600, 550, exponent=4.0, base_reflect_fraction=.05)
    base = custom('return lerp(float3(.075, .15, .165), float3(.40, .38, .33) * Cloth, saturate(Cloth * 4) * .8);', F.CMOT_FLOAT3, -150, 0, Cloth=cloth); metal = custom('return lerp(.62, .12, saturate(Cloth * 4));', F.CMOT_FLOAT1, -150, 150, Cloth=cloth)
    glow = custom('return Room * float3(.60, .80, .80) * Strength * (1 - saturate(Sight));', F.CMOT_FLOAT3, -150, 300, Room=room, Strength=number('Strength', .34, 700), Sight=sight)
    bump = custom('float3 s = float3(-N.y, N.x, 0); float a = dot(P, s); float2 w = float2(sin(a * .021 + 3 * sin(P.z * .008) + Id * 40), sin(P.z * .017 + 2 * sin(a * .011) + Id * 70)); return normalize(N + s * ((Id - .5) * .02 + w.x * .006) + float3(0, 0, 1) * ((frac(Id * 7.3) - .5) * .016 + w.y * .006));', F.CMOT_FLOAT3, -150, 450, P=where, N=normal, Id=own)
    rough = node(unreal.MaterialExpressionConstant, -150, 600, r=float(spec['roughness']))
    m.set_editor_property('tangent_space_normal', False); m.set_editor_property('used_with_instanced_static_meshes', True); links += [SHADER.connect_material_property(e, '', t) for e, t in ((base, P.MP_BASE_COLOR), (metal, P.MP_METALLIC), (glow, P.MP_EMISSIVE_COLOR), (bump, P.MP_NORMAL), (rough, P.MP_ROUGHNESS))]
    if not all(links): raise RuntimeError('glass: a node is not connected')
    SHADER.recompile_material(m); ASSETS.save_loaded_asset(m, False); return m


def plain_glass():
    """The same glass without offices behind it, for the mosque."""
    path = f'{ART}/Materials/MI_glass_plain'; i = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset('MI_glass_plain', f'{ART}/Materials', unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
    SHADER.set_material_instance_parent(i, rooms(DOC['materials']['glass'])); SHADER.set_material_instance_scalar_parameter_value(i, 'Rooms', 0.0); SHADER.update_material_instance(i); ASSETS.save_loaded_asset(i, False); return i


def lamp():
    """Lamps and headlights: plain by day, bright at night."""
    path = f'{ART}/Materials/M_lamp'; m = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else None
    if m and 'lamp' not in FRESH: return m
    if m: SHADER.delete_all_material_expressions(m); FRESH.discard('lamp')
    m = m or TOOLS.create_asset('M_lamp', f'{ART}/Materials', unreal.Material, unreal.MaterialFactoryNew()); P = unreal.MaterialProperty; links = []
    for y, code, prop in ((0, 'return float3(1, .92, .72);', P.MP_BASE_COLOR), (200, 'return float3(1, .78, .48) * 5 * (1 - saturate(dot(ResolvedView.AtmosphereLightIlluminanceOnGroundPostTransmittance[0].rgb, .333) * 2 - .8));', P.MP_EMISSIVE_COLOR), (400, 'return .3;', P.MP_ROUGHNESS)):
        e = SHADER.create_material_expression(m, unreal.MaterialExpressionCustom, -400, y); e.set_editor_property('code', code); e.set_editor_property('output_type', unreal.CustomMaterialOutputType.CMOT_FLOAT3 if prop != P.MP_ROUGHNESS else unreal.CustomMaterialOutputType.CMOT_FLOAT1); e.set_editor_property('inputs', []); links.append(SHADER.connect_material_property(e, '', prop))
    if not all(links): raise RuntimeError('lamp: a node is not connected')
    m.set_editor_property('used_with_instanced_static_meshes', True); SHADER.recompile_material(m); ASSETS.save_loaded_asset(m, False); return m


def material(name, spec):
    """One opaque material for each name, shared by the whole campus."""
    if name in SURFACES: return surface(name, spec)
    if name in FOLIAGE: return foliage(name, spec)
    if name == 'glass': return rooms(spec)
    if name == 'lamp': return lamp()
    if name in MIRRORS: return mirror(name, spec)
    path = f'{ART}/Materials/M_{name}'
    if ASSETS.does_asset_exist(path): return ASSETS.load_asset(path)
    m = TOOLS.create_asset(f'M_{name}', f'{ART}/Materials', unreal.Material, unreal.MaterialFactoryNew()); leaf = name.startswith('leaf')
    m.set_editor_property('two_sided', leaf or name == 'net')
    texture = HERE / 'textures' / f'{name}.jpg'
    if texture.exists():
        t = unreal.AssetImportTask(); [t.set_editor_property(k, v) for k, v in dict(filename=str(texture), destination_path=f'{ART}/Textures', automated=True, replace_existing=True, save=True).items()]; TOOLS.import_asset_tasks([t])
        e = SHADER.create_material_expression(m, unreal.MaterialExpressionTextureSample, -400, 0); e.set_editor_property('texture', ASSETS.load_asset(f'{ART}/Textures/{name}')); SHADER.connect_material_property(e, 'RGB', unreal.MaterialProperty.MP_BASE_COLOR)
    else:
        c = linear(spec['color'])
        e = SHADER.create_material_expression(m, unreal.MaterialExpressionConstant3Vector, -400, 0); e.set_editor_property('constant', unreal.LinearColor(*c, 1)); SHADER.connect_material_property(e, '', unreal.MaterialProperty.MP_BASE_COLOR)
    for y, key, prop in ((250, 'roughness', unreal.MaterialProperty.MP_ROUGHNESS), (400, 'metallic', unreal.MaterialProperty.MP_METALLIC)):
        e = SHADER.create_material_expression(m, unreal.MaterialExpressionConstant, -400, y); e.set_editor_property('r', float(spec[key])); SHADER.connect_material_property(e, '', prop)
    m.set_editor_property('used_with_instanced_static_meshes', True); SHADER.recompile_material(m); ASSETS.save_loaded_asset(m, False); return m


def ghost(c):
    """No collision, also after the level is loaded again: a placed mesh otherwise takes its mesh's own collision back."""
    c.set_editor_property('use_default_collision', False); c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)


def mesh(name, shared):
    """Import one GLB, check its size and axes against the layout, and give it the shared materials."""
    folder = f'{ART}/Meshes/{name}'; found = lambda: [a for a in (ASSETS.load_asset(p) for p in ASSETS.list_assets(folder, True)) if isinstance(a, unreal.StaticMesh)]
    got = found() if ASSETS.does_directory_exist(folder) else []
    if not got:
        t = unreal.AssetImportTask(); [t.set_editor_property(k, v) for k, v in dict(filename=str(HERE / ('plants' if name in PLANTS['meshes'] else dict(detail='details', desert='ground', fitting='fittings', life='life', fly='fly').get(DOC['meshes'][name]['label'], 'meshes')) / f'{name}.glb'), destination_path=folder, automated=True, replace_existing=True, save=False).items()]; TOOLS.import_asset_tasks([t]); got = found()
    if len(got) != 1: raise RuntimeError(f'{name}: expected one static mesh, found {len(got)}')
    sm, want = got[0], DOC['meshes'][name]; box = sm.get_bounding_box(); a, b = want['min'], want['max']
    expect = [a[0], -b[1], a[2], b[0], -a[1], b[2]]; real = [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z]
    worst = max(abs(e * 100 - q) for e, q in zip(expect, real))
    if worst > 2: raise RuntimeError(f'{name}: size or axes differ by {worst:.1f} cm. Expected {[round(e * 100) for e in expect]}, got {[round(q) for q in real]}')
    # Nanite came on by itself with shader model 6 and dropped the leaves of every tree beyond 100 m. These parts are far too small to gain from it.
    n = sm.get_editor_property('nanite_settings')
    if n.enabled: n.set_editor_property('enabled', False); unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem).set_nanite_settings(sm, n, True)
    for i, slot in enumerate(sm.static_materials):
        key = next((k for k in (str(slot.get_editor_property('imported_material_slot_name')), str(slot.material_slot_name), slot.material_interface.get_name() if slot.material_interface else '') if k in shared), None)
        if key is None: raise RuntimeError(f'{name}: material slot {i} ({slot.material_slot_name}) is not in the layout')
        sm.set_material(i, shared[key])
    ASSETS.save_loaded_asset(sm, False); return sm


def near(p, poly, reach=3.5):
    """Is a point within reach of the walls of an outline?"""
    for a, b in zip(poly, poly[1:] + poly[:1]):
        dx, dy = b[0] - a[0], b[1] - a[1]; f = max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy or 1)))
        if (p[0] - a[0] - f * dx) ** 2 + (p[1] - a[1] - f * dy) ** 2 < reach * reach: return True
    return False
def crossing():
    """Buildings that the corner box would cut in half. They are built whole: their roofs and slabs come in one piece, so walls must too."""
    v9 = json.loads((HERE.parents[1] / 'scripts/alamein/world/v9/campus_v9.json').read_text(encoding='utf8')); keep = []
    for b in v9['buildings']:
        x, y = [p[0] for p in b['outline']], [p[1] for p in b['outline']]
        if min(x) < CORNER[2] and max(x) > CORNER[0] and min(y) < CORNER[3] and max(y) > CORNER[1]: keep.append(b['outline'])
    return keep
CUT = crossing()
def inside(row): return AREA == 'all' or CORNER[0] <= row[0] <= CORNER[2] and CORNER[1] <= row[1] <= CORNER[3] or any(near(row, o) for o in CUT)
def touches(m):  # meshes modelled in place: ground, roofs, unfinished blocks
    return AREA == 'all' or m['min'][0] < CORNER[2] and m['max'][0] > CORNER[0] and m['min'][1] < CORNER[3] and m['max'][1] > CORNER[1]


SUNK = dict(plant_shrub=14)        # cm: a round bush that only touches the lawn looks as if it floats


def instances(name, sm, rows):
    """All copies of a part in one actor, so the editor list stays short and the graphics card draws them together."""
    actor = ACTORS.spawn_actor_from_class(unreal.Actor, unreal.Vector(0, 0, 0)); actor.set_actor_label(f'V9_{name}'); actor.tags = [TAG, DOC['meshes'][name]['label']]; actor.set_folder_path('CampusV9')
    subs = unreal.get_engine_subsystem(unreal.SubobjectDataSubsystem); root = subs.k2_gather_subobject_data_for_instance(actor)[0]
    handle, why = subs.add_new_subobject(unreal.AddNewSubobjectParams(parent_handle=root, new_class=unreal.HierarchicalInstancedStaticMeshComponent))
    c = unreal.SubobjectDataBlueprintFunctionLibrary.get_associated_object(subs.k2_find_subobject_data_from_handle(handle))
    if not c: raise RuntimeError(f'{name}: {why}')
    c.set_editor_property('static_mesh', sm); c.set_editor_property('mobility', unreal.ComponentMobility.STATIC)
    # Blaze: east, north, up in metres. Unreal: x east, y south, z up in centimetres, so yaw changes sign.
    c.add_instances([unreal.Transform(unreal.Vector(x * 100, -y * 100, z * 100 - SUNK.get(name, 0)), unreal.Rotator(roll=0, pitch=0, yaw=-w), unreal.Vector(a, b, h)) for x, y, z, w, a, b, h in rows], False, True)
    # A drone sees the campus from far away, so trees, lights and walls never disappear. Only small furniture does.
    if DOC['meshes'][name]['label'] == 'furniture': c.set_cull_distances(18000, 22000)
    c.set_editor_property('cast_far_shadow', DOC['meshes'][name]['label'] in ('building', 'fence'))      # beyond 400 m only the big shapes cast one
    if DOC['meshes'][name]['label'] == 'grass': c.set_cull_distances(2200, 4200); c.set_cast_shadow(False)
    if c.get_instance_count() != len(rows): raise RuntimeError(f'{name}: {c.get_instance_count()} of {len(rows)} placed')
    return actor, c


def horizon(sand):
    """Desert on to the horizon, just under the 3 km ground sheet, or a blue gap shows where the sheet ends."""
    a = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector(0, 0, -60)); a.set_actor_scale3d(unreal.Vector(60000, 60000, 1)); a.set_actor_label('V9_Horizon'); a.tags = [TAG, 'ground']; a.set_folder_path('CampusV9'); c = a.static_mesh_component
    c.set_static_mesh(ASSETS.load_asset('/Engine/BasicShapes/Plane')); c.set_material(0, sand); c.set_cast_shadow(False); ghost(c)


def light():
    def spawn(kind, label, **values):
        a = ACTORS.spawn_actor_from_class(kind, unreal.Vector(0, 0, 3000)); a.set_actor_label(label); a.tags = [TAG]; a.set_folder_path('CampusV9/Light'); c = a.root_component; [c.set_editor_property(k, v) for k, v in values.items()]; return a
    # Compass 150, 30 degrees high, for every picture: it lights the fronts that face the garden and those that face the pitch.
    sun = spawn(unreal.DirectionalLight, 'V9_Sun', mobility=unreal.ComponentMobility.MOVABLE, intensity=5.6, use_temperature=True, temperature=5600.0, light_source_angle=.6, dynamic_shadow_distance_movable_light=40000.0, dynamic_shadow_cascades=4, far_shadow_cascade_count=1, far_shadow_distance=130000.0); sun.set_actor_rotation(unreal.Rotator(roll=0, pitch=-30, yaw=-120), False)
    spawn(unreal.SkyAtmosphere, 'V9_Atmosphere', sky_luminance_factor=unreal.LinearColor(1.55, 1.55, 1.6, 1), mie_scattering_scale=.008); spawn(unreal.SkyLight, 'V9_SkyLight', mobility=unreal.ComponentMobility.MOVABLE, real_time_capture=True, intensity=1.7, light_color=unreal.Color(r=255, g=238, b=216, a=255)); spawn(unreal.ExponentialHeightFog, 'V9_Haze', fog_density=.003, fog_height_falloff=.05, start_distance=4000.0, fog_max_opacity=.8, fog_inscattering_luminance=unreal.LinearColor(.36, .37, .37, 1))
    v = ACTORS.spawn_actor_from_class(unreal.PostProcessVolume, unreal.Vector(0, 0, 0)); v.set_actor_label('V9_Look'); v.tags = [TAG]; v.set_editor_property('unbound', True)
    # Fixed exposure, so pictures of different steps can be compared. Pale stucco in full sun must stay below white.
    look = v.get_editor_property('settings')
    for key, value in dict(auto_exposure_bias=.35, ambient_occlusion_intensity=.5, ambient_occlusion_radius=150.0, vignette_intensity=.1, color_contrast=unreal.Vector4(1.03, 1.03, 1.03, 1), color_saturation=unreal.Vector4(.94, .94, .94, 1)).items(): look.set_editor_property(f'override_{key}', True); look.set_editor_property(key, value)
    # Light that bounces between walls and ground, and real reflections. Set here and not for the project, so the older worlds keep their look.
    # Needs r.GenerateMeshDistanceFields in DefaultEngine.ini.
    for key, value in dict(dynamic_global_illumination_method=unreal.DynamicGlobalIlluminationMethod.LUMEN, reflection_method=unreal.ReflectionMethod.LUMEN, bloom_intensity=.35).items(): look.set_editor_property(f'override_{key}', True); look.set_editor_property(key, value)
    v.set_editor_property('settings', look)


def main():
    if ASSETS.does_asset_exist(MAP): LEVELS.load_level(MAP); [ACTORS.destroy_actor(a) for a in ACTORS.get_all_level_actors() if TAG in [str(t) for t in a.tags]]
    elif not LEVELS.new_level(MAP): raise RuntimeError(f'Could not create {MAP}')
    shared = {k: material(k, v) for k, v in DOC['materials'].items()}; jobs = []
    for name, rows in DOC['placements'].items():
        own = [r for r in rows if inside(r)] if name not in DOC['unique'] else rows if touches(DOC['meshes'][name]) or name in ALSO else []
        if own: jobs.append((name, own))
    with unreal.ScopedSlowTask(len(jobs), 'Building the V9 campus') as task:
        task.make_dialog(True)
        for name, rows in jobs:
            if task.should_cancel(): raise RuntimeError('Cancelled')
            task.enter_progress_frame(1, name); instances(name, mesh(name, shared), rows)
    horizon(shared['sand']); light(); LEVELS.save_current_level(); tris = sum(DOC['meshes'][n]['triangles'] * len(r) for n, r in jobs)
    unreal.log(f'V9 {AREA}: {len(jobs)} parts, {sum(len(r) for _, r in jobs)} copies, {tris} triangles shown')


if __name__ == '__main__': main()        # build_people.py borrows mesh() and material()

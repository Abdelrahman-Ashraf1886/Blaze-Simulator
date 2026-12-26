"""Step 11: dust, sand, leaves, insects and water, as Niagara systems. Run in the editor after build_people.py ... move:

    py "<repo>/unreal-renderer/campus_v9/build_effects.py" off       build them and leave them switched off (how the level is saved)
    py "<repo>/unreal-renderer/campus_v9/build_effects.py" on        build them and switch them on
    ... only=sand,leaves                                              make only these systems again

Effects are pictures only: no collision, no shadow. A flight sees none of them, in any camera, until they are switched on: the actors are tagged
BlazeCampusV9Effects and do not start by themselves. LiDAR and range come from the Blaze simulator and never from Unreal.
The systems are made with the Niagara tools that ship with Unreal 5.9 (AllToolsets plugin). Pictures: make_effects.py. Wind: WIND in build_campus.py.
"""
import importlib, json, math, sys, time
from pathlib import Path
import unreal
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE)) if str(HERE) not in sys.path else None
import build_campus as C; importlib.reload(C)
ART = f'{C.ART}/Effects'; TAG = 'BlazeCampusV9Effects'; ON = 'on' in sys.argv; ONLY = next((a[5:].split(',') for a in sys.argv if a.startswith('only=')), None); ASSETS, TOOLS, SHADER, ACTORS = C.ASSETS, C.TOOLS, C.SHADER, C.ACTORS
V9 = json.loads((HERE.parents[1] / 'scripts/alamein/world/v9/campus_v9.json').read_text(encoding='utf8')); BUSES = [m for m in json.loads((HERE.parents[1] / 'src/domain/campus-traffic.json').read_text(encoding='utf8'))['levels']['busy'] if m['type'] == 'box']
SUN = (.433, .75, .5)          # towards the sun in Unreal axes: compass 150, 30 degrees high. Opposite of V9_Sun's direction.
SPOTS = dict(Leaves=(27500, -10000, 0), Insects=(24000, -7000, 0), Pool=(27750, -7500, 0))          # where these stand, so that the distance to the camera means something
SAND = (.92, .76, .54)          # paler than the ground: dust in the air is lit from all sides, and this light model gives it less than the sun does


# ---- materials ------------------------------------------------------------------------------------------------------------------------------------
def picture(name):
    t = unreal.AssetImportTask(); [t.set_editor_property(k, v) for k, v in dict(filename=str(HERE / f'effects/{name}.png'), destination_path=f'{ART}/Textures', automated=True, replace_existing=True, save=False).items()]; TOOLS.import_asset_tasks([t]); x = ASSETS.load_asset(f'{ART}/Textures/{name}')
    if name != 'leaf': x.set_editor_property('srgb', False); x.set_editor_property('compression_settings', unreal.TextureCompressionSettings.TC_MASKS)
    ASSETS.save_loaded_asset(x, False); return x


def look(name, blend, opacity, color, offset=None, pic=None, shading='UNLIT', soft=0, two=False):
    """A particle material from three pieces of HLSL. They may use C (particle colour), UV, T (picture), P (particle), W (pixel), Eye, Time, Wind, G (blows.png)."""
    path = f'{ART}/M_{name}'; m = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else TOOLS.create_asset(f'M_{name}', ART, unreal.Material, unreal.MaterialFactoryNew()); SHADER.delete_all_material_expressions(m); P = unreal.MaterialProperty; F = unreal.CustomMaterialOutputType; links = []
    def node(cls, y, **v): e = SHADER.create_material_expression(m, cls, -1000, y); [e.set_editor_property(k, q) for k, q in v.items()]; return e
    kinds = dict(C=lambda: (node(unreal.MaterialExpressionParticleColor, 0), 'RGBA'), UV=lambda: (node(unreal.MaterialExpressionTextureCoordinate, 150), ''), P=lambda: (node(unreal.MaterialExpressionParticlePositionWS, 450), ''), W=lambda: (node(unreal.MaterialExpressionWorldPosition, 550), ''), Eye=lambda: (node(unreal.MaterialExpressionCameraPositionWS, 650), ''), Time=lambda: (node(unreal.MaterialExpressionTime, 750), ''), Wind=lambda: (node(unreal.MaterialExpressionCollectionParameter, 850, collection=C.wind(), parameter_name='Wind'), ''))
    if pic: kinds['T'] = lambda: (node(unreal.MaterialExpressionTextureSample, 300, texture=picture(pic), sampler_type=unreal.MaterialSamplerType.SAMPLERTYPE_COLOR if pic == 'leaf' else unreal.MaterialSamplerType.SAMPLERTYPE_MASKS), 'RGBA')
    kinds['G'] = lambda: (node(unreal.MaterialExpressionTextureObject, 950, texture=picture('blows'), sampler_type=unreal.MaterialSamplerType.SAMPLERTYPE_MASKS), ''); made = {}
    def custom(code, kind, y, use):
        e = SHADER.create_material_expression(m, unreal.MaterialExpressionCustom, -400, y); names = []
        for k in use: i = unreal.CustomInput(); i.set_editor_property('input_name', k); names.append(i)
        e.set_editor_property('code', code); e.set_editor_property('output_type', kind); e.set_editor_property('inputs', names)
        for k in use:
            if k not in made: made[k] = kinds[k]()
            links.append(SHADER.connect_material_expressions(*made[k], e, k))
        return e
    masked = blend == 'MASKED'; m.set_editor_property('blend_mode', getattr(unreal.BlendMode, f'BLEND_{blend}')); m.set_editor_property('shading_model', getattr(unreal.MaterialShadingModel, f'MSM_{shading}')); m.set_editor_property('two_sided', two); m.set_editor_property('used_with_niagara_sprites', True)
    if shading == 'DEFAULT_LIT' and not masked: m.set_editor_property('translucency_lighting_mode', unreal.TranslucencyLightingMode.TLM_VOLUMETRIC_PER_VERTEX_NON_DIRECTIONAL)
    use = [k for k in ('C', 'UV', 'T') if k != 'T' or pic]; shade = custom(color, F.CMOT_FLOAT3, 0, use); alpha = custom(opacity, F.CMOT_FLOAT1, 300, use)
    if soft: d = SHADER.create_material_expression(m, unreal.MaterialExpressionDepthFade, -150, 300); d.set_editor_property('fade_distance_default', float(soft)); links.append(SHADER.connect_material_expressions(alpha, '', d, 'Opacity')); alpha = d
    links += [SHADER.connect_material_property(shade, '', P.MP_EMISSIVE_COLOR if shading == 'UNLIT' else P.MP_BASE_COLOR), SHADER.connect_material_property(alpha, '', P.MP_OPACITY_MASK if masked else P.MP_OPACITY)]
    if shading == 'DEFAULT_LIT' and not masked:        # this cheap light model misses most of the sun, so dust came out darker than the ground: add a share of the real sun, which also goes out at night
        kinds['Sun'] = lambda: (node(unreal.MaterialExpressionSkyAtmosphereLightIlluminance, 1050), ''); links.append(SHADER.connect_material_property(custom('return %s * Sun * .11;' % ('C.rgb' if color == 'return C.rgb;' else 'float3(%s, %s, %s)' % SAND), F.CMOT_FLOAT3, 900, ('C', 'Sun')), '', P.MP_EMISSIVE_COLOR))
    m.set_editor_property('tangent_space_normal', not masked)
    if masked: u = SHADER.create_material_expression(m, unreal.MaterialExpressionConstant3Vector, -400, 450); u.set_editor_property('constant', unreal.LinearColor(0, 0, 1, 1)); links.append(SHADER.connect_material_property(u, '', P.MP_NORMAL))      # lit as if it lay flat, whichever way it tumbles
    if offset: links.append(SHADER.connect_material_property(custom(offset, F.CMOT_FLOAT3, 600, ('C', 'P', 'W', 'Eye', 'Time', 'Wind', 'G')), '', P.MP_WORLD_POSITION_OFFSET))
    if not all(links): raise RuntimeError(f'M_{name}: a node is not connected')
    SHADER.recompile_material(m); ASSETS.save_loaded_asset(m, False); return m


# Sand and fine dust fill a box around the camera: each particle keeps its place in an endless pattern that moves with the wind, so nothing is ever
# spawned or lost and the same second always looks the same. Particles that would not show shrink to nothing and cost no pixels.
def around(box, speed, show, height): return f'float L = {box}.0; float2 q = P.xy + Wind.xy * Wind.z * Time * ({speed}); float2 at = Eye.xy + (frac((q - Eye.xy) / L + .5) - .5) * L; float2 p = at; ' + C.GUST + f'float far = saturate(2.2 - 2.4 * length(at - Eye.xy) / (L * .5)); float s = far * ({show}); return float3(at, {height}) - P + (W - P) * (s - 1);'


def looks():
    want = lambda n: ONLY is None or 'looks' in ONLY or n in ONLY
    white = 'return C.rgb;'
    want('fx_dust') and look('fx_dust', 'TRANSLUCENT', 'return T.r * C.a;', white, pic='puff', shading='DEFAULT_LIT', soft=45)
    want('fx_sand') and look('fx_sand', 'TRANSLUCENT', 'return T.r * C.a;', 'return float3(%s, %s, %s) * lerp(.9, 1.1, C.r);' % SAND, pic='streak', shading='DEFAULT_LIT', two=True, offset=around(9000, '.8 + .5 * C.r', 'smoothstep(.12, .55, g) * G.SampleLevel(GSampler, float2((at.x / 100 + 200) / 1024, (at.y / 100 + 520) / 1024), 0).r * saturate(2.5 - Eye.z / 2000)', 'P.z'))
    want('fx_mote') and look('fx_mote', 'ADDITIVE', 'float r = length(UV - .5) * 2; return saturate(1 - r) * C.a;', 'return float3(1, .86, .62) * C.g * 3;', offset=around(900, '.12 + .1 * C.r', '(pow(saturate(dot(normalize(float3(at, P.z) - Eye), float3(%s, %s, %s))), 3) + .06) * saturate(length(float3(at, Eye.z + P.z - 200) - Eye) / 90 - .4)' % SUN, 'Eye.z + P.z - 200 + 14 * sin(Time * (.5 + C.r) + C.g * 40)'))
    want('fx_leaf') and look('fx_leaf', 'MASKED', 'return T.a * C.a;', 'return T.rgb * C.rgb;', pic='leaf', shading='DEFAULT_LIT', two=True)
    want('fx_ring') and look('fx_ring', 'ADDITIVE', 'float r = length(UV - .5) * 2; float d = (r - .82) / .07, e = (r - .58) / .06; return (exp(-d * d) + .5 * exp(-e * e)) * C.a;', 'return float3(.75, .9, 1) * .55;', two=True)
    want('fx_glint') and look('fx_glint', 'ADDITIVE', 'float2 q = abs(UV - .5) * 2; float s = saturate(1 - length(q)); return saturate(s * s * s * 3 + saturate(1 - q.x * 9) * saturate(1 - q.y) * .8 + saturate(1 - q.y * 9) * saturate(1 - q.x) * .8);', 'return float3(1, .93, .78) * 14;', offset='float3 n = normalize(float3((C.rg - .5) * .5, 1)), v = normalize(Eye - P); float s = saturate((dot(reflect(-v, n), float3(%s, %s, %s)) - .95) * 25) * C.a; return (W - P) * (s - 1);' % SUN)
    want('fx_insect') and look('fx_insect', 'TRANSLUCENT', 'return saturate(2 - length(UV - .5) * 4) * C.a;', 'return float3(1, .8, .5) * 1.4;')


# ---- systems --------------------------------------------------------------------------------------------------------------------------------------
KIND = dict(f='/Script/Niagara.NiagaraFloat', v2='/Script/CoreUObject.Vector2f', v3='/Script/CoreUObject.Vector3f', p='/Script/Niagara.NiagaraPosition', c='/Script/CoreUObject.LinearColor'); HLSL = '/Script/NiagaraEditor.NiagaraExt_StackInputData_HlslExpression'; ref = lambda path: dict(refPath=path)


def tool(name, **a):
    r = unreal.ToolsetRegistry.execute_tool('NiagaraToolsets.NiagaraToolset_System', name, json.dumps(a))
    if r.error or not r.is_complete: raise RuntimeError(f'{name}: {r.error or "did not finish"}')
    return (json.loads(r.value) if r.value else {}).get('returnValue')


def far_type(metres):
    """Effects of this type stop altogether when the camera is this far away."""
    name = f'FX_{metres}m'; path = f'{ART}/{name}'
    if not ASSETS.does_asset_exist(path):
        e = TOOLS.create_asset(name, ART, unreal.NiagaraEffectType, unreal.NiagaraEffectTypeFactoryNew()); s = unreal.NiagaraSystemScalabilitySettings(); [s.set_editor_property(k, v) for k, v in dict(cull_by_distance=True, max_distance=metres * 100.0).items()]; rows = e.get_editor_property('system_scalability_settings'); rows.set_editor_property('settings', [s]); e.set_editor_property('system_scalability_settings', rows); e.set_editor_property('cull_reaction', unreal.NiagaraCullReaction.DEACTIVATE_RESUME); e.set_editor_property('update_frequency', unreal.NiagaraScalabilityUpdateFrequency.MEDIUM); ASSETS.save_loaded_asset(e, False)
    return f'{path}.{name}'


def system(name, emitters, far, bounds, warm=0, user=()):
    """emitters: name -> dict(mat, rate, spawn=[{...}], move=[{...}], sprite). Every value is one HLSL expression; lists run in order."""
    path = f'{ART}/NS_{name}'; bounds = [b - SPOTS.get(name, (0, 0, 0))[i % 3] for i, b in enumerate(bounds)]
    if ASSETS.does_asset_exist(path): ASSETS.delete_asset(path)
    tool('CreateNiagaraSystem', assetName=f'NS_{name}', assetPath=ART, templateSystem=ref('/Niagara/DefaultAssets/DefaultSystem.DefaultSystem')); S = ref(f'{path}.NS_{name}')
    for e in tool('GetSystemSummary', system=S)['emitters']: tool('RemoveEmitter', emitterRef=dict(system=S, emitterName=e['emitterName']))
    if user: tool('AddUserVariables', system=S, variablesToAdd=[dict(name=f'User.{n}', type=dict(classStructOrEnum=ref(KIND[k]), bIsStatic=False), defaultValue=dict(struct=ref(KIND[k]), value=v)) for n, k, v in user])
    box = lambda b: dict(min=dict(x=b[0], y=b[1], z=b[2]), max=dict(x=b[3], y=b[4], z=b[5]), isValid=True); first = dict(WarmupTime=warm, bFixedBounds=True, EffectType=ref(far_type(far))); then = {**(dict(WarmupTickDelta=.1) if warm else {}), **(dict(FixedBounds=box(bounds)) )}
    for data in (first, then):          # a switch has to be on before the value behind it can be set
        if data: tool('SetSystemData', system=S, systemData=dict(propertyValues=json.dumps(data)))
    for label, e in emitters.items():
        E = dict(system=S, emitterName=label); tool('AddEmitter', system=S, templateEmitter=ref('/Niagara/DefaultAssets/Templates/Emitters/Minimal.Minimal'), emitterName=label)
        tool('SetEmitterData', emitterRef=E, emitterData=dict(propertyValues=json.dumps(dict(SimTarget='GPUComputeSim', bDeterminism=True, CalculateBoundsMode='Fixed')))); tool('SetEmitterData', emitterRef=E, emitterData=dict(propertyValues=json.dumps(dict(RandomSeed=9, FixedBounds=box(bounds)))))
        def put(stage, values):
            m = tool('AddSetParametersModule', moduleLocationRef=dict(E, scriptName=stage), parameters=[dict(variable=dict(name=n, type=dict(classStructOrEnum=ref(KIND[k]), bIsStatic=False))) for n, (k, _) in values.items()])['moduleName']
            for n, (_, code) in values.items(): tool('SetStackInputData', stackInputRef=dict(E, scriptName=stage, moduleName=m, inputNameStack=[n]), inputData=dict(struct=ref(HLSL), value=dict(hlslExpression=code)))
        for row in e.get('emit', ()): put('EmitterUpdateScript', row)
        m = tool('AddModule', moduleLocationRef=dict(E, scriptName='EmitterUpdateScript'), moduleAsset=ref('/Niagara/Modules/Emitter/SpawnRate.SpawnRate'))['moduleName']; tool('SetStackInputData', stackInputRef=dict(E, scriptName='EmitterUpdateScript', moduleName=m, inputNameStack=['SpawnRate']), inputData=dict(struct=ref(HLSL), value=dict(hlslExpression=e['rate'])))
        for row in e['spawn']: put('ParticleSpawnScript', row)
        for row in e.get('move', ()): put('ParticleUpdateScript', row)
        R = dict(E, rendererIndex=0); tool('SetRendererData', rendererRef=R, rendererData=dict(propertyValues=json.dumps(dict(Material=ref(f'{ART}/M_{e["mat"]}.M_{e["mat"]}'), bCastShadows=False, **e.get('sprite', {})))))
    ASSETS.save_asset(path, False); return path


def pick(rows):
    """HLSL for a random row of a table of 16 numbers each for x and y, chosen by Particles.Pick from 0 to 15."""
    rows = [rows[i % len(rows)] for i in range(16)]; table = lambda k: 'float4x4(%s)' % ','.join(f'{r[k]:.1f}' for r in rows); at = '[(int)(Particles.Pick / 4)][(int)(Particles.Pick) % 4]'; return f'float3({table(0)}{at}, {table(1)}{at}, 0)'


def dirt():
    """Where a bus runs off the asphalt, as an expression that is 1 there and 0 on the road. From the bus paths and the road outlines."""
    def on(p, o):
        hit = False
        for a, b in zip(o, o[1:] + o[:1]):
            if (a[1] > p[1]) != (b[1] > p[1]) and p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]: hit = not hit
        return hit
    roads = [g['outline'] for g in V9['ground'] if g['kind'] == 'asphalt']; runs = []
    def thin(q):
        if len(q) < 3: return q
        (ax, ay), (bx, by) = q[0], q[-1]; n = math.hypot(bx - ax, by - ay) or 1; far, i = max((abs((bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax)) / n, i) for i, p in enumerate(q)); return [q[0], q[-1]] if far < 2.5 else thin(q[:i + 1])[:-1] + thin(q[i:])
    for m in (BUSES[0], BUSES[2]):
        run = []
        for a, b in zip(m['path'], m['path'][1:]):
            a, b = a['positionM'], b['positionM']; n = max(1, round(math.dist(a, b) / 2))
            for i in range(n):
                p = (a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n)
                if any(on(p, o) for o in roads): run and runs.append(run); run = []
                elif not run or math.dist(p, run[-1]) > .5: run.append(p)
        run and runs.append(run)
    parts = []
    for run in runs:
        q = thin(run)
        for a, b in zip(q, q[1:]): d = (b[0] - a[0], a[1] - b[1]); n = d[0] ** 2 + d[1] ** 2; at = f'(Engine.Owner.Position.xy * .01 - float2({a[0]:.1f}, {-a[1]:.1f}))'; v = f'float2({d[0]:.1f}, {d[1]:.1f})'; parts.append(f'step(length({at} - {v} * saturate(dot({at}, {v}) / {n:.1f})), 3.5)')
    return 'saturate(' + ' + '.join(parts) + ')', len(parts)


def systems():
    R = 'rand(1.0)'; turn = 'float2(cos({0}), sin({0}))'; X, Y = 'Engine.Owner.SystemXAxis', 'Engine.Owner.SystemYAxis'; n = 'Particles.NormalizedAge'; wind = ('Wind', 'v3', dict(x=C.WIND[0], y=C.WIND[1], z=C.WIND[2])); drift = 'float3(User.Wind.xy * User.Wind.z, 0)'; want = lambda k: ONLY is None or k in ONLY; made = []; flat = dict(FacingMode='CustomFacingVector', Alignment='CustomAlignment')
    puff = dict(SubImageSize=dict(x=2, y=2), SortMode='ViewDistance'); fade = f'saturate({n} * 9) * pow(saturate(1 - {n}), 1.4)'
    if want('bus'):
        where, count = dirt(); unreal.log(f'V9 effects: {count} stretches of dirt on the bus loop')
        made.append(system('BusDust', dict(Dust=dict(mat='fx_dust', sprite=puff, emit=[{'Emitter.Speed': ('f', 'min(length(Engine.Owner.Velocity) * .01, 12)'), 'Emitter.Dirt': ('f', where)}], rate='Emitter.Speed * lerp(1.6, 8, Emitter.Dirt) * step(.3, Emitter.Speed)',
            spawn=[{'Particles.Dirt': ('f', 'Emitter.Dirt'), 'Particles.Fast': ('f', 'saturate(Emitter.Speed / 6)'), 'Particles.Lifetime': ('f', f'lerp(1.3, 4.2, Emitter.Dirt) * (.7 + .6 * {R})'), 'Particles.Position': ('p', f'Engine.Owner.Position - {X} * (430 + 190 * {R}) + {Y} * ((step(.5, {R}) * 2 - 1) * 95 + 50 * ({R} - .5)) + float3(0, 0, 12)'), 'Particles.SpriteRotation': ('f', f'360 * {R}'), 'Particles.SubImageIndex': ('f', f'floor(3.99 * {R})'), 'Particles.Own': ('f', R)}, {'Particles.Start': ('v3', f'Engine.Owner.Velocity * .22 + {Y} * 120 * ({R} - .5) + float3(0, 0, 35 + 75 * {R} * Particles.Fast)')}],
            move=[{'Particles.Position': ('p', f'Particles.Position + (Particles.Start * exp(-1.5 * Particles.Age) + {drift} * .22 * (1 - exp(-Particles.Age)) + float3(0, 0, 14)) * Engine.DeltaTime'), 'Particles.SpriteSize': ('v2', 'float2(1, 1) * lerp(50, lerp(130, 330, Particles.Dirt) * (.7 + .6 * Particles.Own), 1 - exp(-1.1 * Particles.Age)) * lerp(.6, 1, Particles.Fast)'), 'Particles.Color': ('c', f'float4({SAND[0]}, {SAND[1]}, {SAND[2]}, lerp(.07, .42, Particles.Dirt) * lerp(.35, 1, Particles.Fast) * {fade})'), 'Particles.SpriteRotation': ('f', 'Particles.SpriteRotation + (Particles.Own - .5) * 30 * Engine.DeltaTime')}])), 160, user=[wind], bounds=(-6000, -6000, -300, 6000, 6000, 1500)))
    if want('sand'):       # wisps that lie on the ground, and a thin haze of the same sand standing just above it
        grid = lambda box, z: {'Particles.Lifetime': ('f', '20'), 'Particles.Position': ('p', f'float3(({R} - .5) * {box}, ({R} - .5) * {box}, {z})')}; own = f'{R}, {R}, 0'
        made.append(system('BlownSand', dict(Wisps=dict(mat='fx_sand', sprite=flat, rate='45', spawn=[{**grid(9000, f'17 + 9 * {R}'), 'Particles.SpriteSize': ('v2', f'float2(450 + 500 * {R}, 130 + 170 * {R})'), 'Particles.SpriteFacing': ('v3', 'float3(0, 0, 1)'), 'Particles.SpriteAlignment': ('v3', 'float3(-User.Wind.y, User.Wind.x, 0)'), 'Particles.Color': ('c', f'float4({own}, .75)')}], move=[{'Particles.Color': ('c', f'float4(Particles.Color.rgb, saturate({n} * 8) * saturate((1 - {n}) * 8))')}]),
            Haze=dict(mat='fx_sand', sprite=dict(FacingMode='FaceCameraPosition', Alignment='CustomAlignment'), rate='14', spawn=[{**grid(9000, f'30 + 18 * {R}'), 'Particles.SpriteSize': ('v2', f'float2(500 + 400 * {R}, 60 + 50 * {R})'), 'Particles.SpriteAlignment': ('v3', 'float3(0, 0, 1)'), 'Particles.Color': ('c', f'float4({own}, .4)')}], move=[{'Particles.Color': ('c', f'float4(Particles.Color.rgb, .4 * saturate({n} * 8) * saturate((1 - {n}) * 8))')}])), 100000, warm=20, user=[wind], bounds=(-200000, -200000, -500, 200000, 200000, 5000)))
    if want('motes'):
        made.append(system('AirDust', dict(Motes=dict(mat='fx_mote', rate='45', spawn=[{'Particles.Lifetime': ('f', '20'), 'Particles.Position': ('p', f'float3(({R} - .5) * 900, ({R} - .5) * 900, 400 * {R})'), 'Particles.SpriteSize': ('v2', f'float2(1, 1) * (.5 + .9 * {R})'), 'Particles.Color': ('c', f'float4({R}, {R}, 0, .8)')}], move=[{'Particles.Color': ('c', f'float4(Particles.Color.rgb, .8 * saturate({n} * 6) * saturate((1 - {n}) * 6))')}])), 100000, warm=20, bounds=(-200000, -200000, -500, 200000, 200000, 40000)))
    if want('leaves'):
        trees = [(x * 100, -y * 100) for k in ('casuarina', 'fan_palm_tall') for x, y, *_ in (C.DOC['placements'].get(k) or C.DOC['placements'][f'plant_{k}']) if 228 < x < 326 and 44 < y < 154][:16]
        made.append(system('Leaves', dict(Leaf=dict(mat='fx_leaf', sprite=flat, rate='60', spawn=[{'Particles.Lifetime': ('f', f'16 + 10 * {R}'), 'Particles.Pick': ('f', f'floor(15.99 * {R})'), 'Particles.Own': ('f', R), 'Particles.Turn': ('f', f'6.283 * {R}')}, {'Particles.Position': ('p', pick(trees) + f' + float3(({R} - .5) * 380, ({R} - .5) * 380, 330 + 260 * {R})'), 'Particles.SpriteSize': ('v2', 'float2(6, 12) * (.8 + .7 * Particles.Own)'), 'Particles.Color': ('c', f'float4(lerp(.75, 1.15, {R}), lerp(.75, 1.1, {R}), .8, 1)')}],
            move=[{'Particles.Air': ('f', 'saturate((Particles.Position.z - 23) * .05)')}, {'Particles.Position': ('p', f'Particles.Position + (Particles.Air * (float3(cos(Particles.Turn + Particles.Age * 2.1), sin(Particles.Turn + Particles.Age * 1.7), 0) * 65 + {drift} * .26 * (.4 + .6 * sin(Particles.Age * .9 + Particles.Own * 5) * sin(Particles.Age * .9 + Particles.Own * 5)) - float3(0, 0, 62 + 40 * Particles.Own + 24 * sin(Particles.Age * 4.2))) + (1 - Particles.Air) * {drift} * .05 * step(.8, sin(Engine.Time * 1.3 + Particles.Own * 9))) * Engine.DeltaTime')},
                  {'Particles.SpriteFacing': ('v3', 'normalize(lerp(float3(0, .12, 1), float3(sin(Particles.Age * (2.5 + Particles.Own * 2)), cos(Particles.Age * 2.2 + Particles.Turn), .7 * sin(Particles.Age * 3.1 + Particles.Turn)), Particles.Air))'), 'Particles.SpriteAlignment': ('v3', 'float3(cos(Particles.Turn + Particles.Air * Particles.Age), sin(Particles.Turn + Particles.Air * Particles.Age), .1)')}])), 250, warm=14, user=[wind], bounds=(20000, -18000, -200, 35000, -2000, 1500)))
    if want('insects'):
        lamps = sorted((r for r in C.DOC['placements']['street_light']), key=lambda r: math.hypot(r[0] - 285, r[1] - 100))[:16]; head = lambda r: (r[0] * 100 , -r[1] * 100)
        made.append(system('Insects', dict(Fly=dict(mat='fx_insect', rate='User.Night * 24', spawn=[{'Particles.Lifetime': ('f', f'8 + 8 * {R}'), 'Particles.Pick': ('f', f'floor(15.99 * {R})'), 'Particles.Own': ('f', R), 'Particles.Turn': ('f', f'6.283 * {R}'), 'Particles.SpriteSize': ('v2', f'float2(1, 1) * (1.6 + 1.6 * {R})')}, {'Particles.Home': ('v3', pick([head(r) for r in lamps]))}],
            move=[{'Particles.Position': ('p', 'Particles.Home + float3(0, 0, 750) + float3(cos(Particles.Age * (3 + 4 * Particles.Own) + Particles.Turn), sin(Particles.Age * (2.4 + 3 * Particles.Own) + Particles.Turn * 2), .7 * sin(Particles.Age * (4.1 + Particles.Own) + Particles.Turn * 3)) * (22 + 55 * Particles.Own) + float3(sin(Particles.Age * 11 + Particles.Turn), cos(Particles.Age * 13), sin(Particles.Age * 9)) * 7'), 'Particles.Color': ('c', f'float4(1, 1, 1, saturate({n} * 6) * saturate((1 - {n}) * 6))')}])), 250, warm=8, user=[('Night', 'f', dict(value=0))], bounds=(10000, -30000, 0, 50000, 5000, 1500)))
    if want('pool'):
        o = next(g for g in V9['ground'] if g['id'] == 'garden-basin')['outline']; a, u, v = o[0], [o[1][i] - o[0][i] for i in (0, 1)], [o[3][i] - o[0][i] for i in (0, 1)]; top = C.DOC['meshes']['garden-basin']['max'][2] * 100; on = lambda z: f'float3({a[0] * 100:.0f}, {-a[1] * 100:.0f}, {top + z:.1f}) + float3({u[0] * 100:.0f}, {-u[1] * 100:.0f}, 0) * (.05 + .9 * {R}) + float3({v[0] * 100:.0f}, {-v[1] * 100:.0f}, 0) * (.03 + .94 * {R})'
        made.append(system('Pool', dict(Rings=dict(mat='fx_ring', sprite=flat, rate='5', spawn=[{'Particles.Lifetime': ('f', f'2.4 + 1.6 * {R}'), 'Particles.Position': ('p', on(1.5)), 'Particles.SpriteFacing': ('v3', 'float3(0, 0, 1)'), 'Particles.SpriteAlignment': ('v3', 'float3(1, 0, 0)'), 'Particles.Own': ('f', R)}], move=[{'Particles.SpriteSize': ('v2', 'float2(1, 1) * (8 + (45 + 50 * Particles.Own) * Particles.Age)'), 'Particles.Color': ('c', f'float4(1, 1, 1, .55 * pow(1 - {n}, 1.6))')}]),
            Glints=dict(mat='fx_glint', rate='900', spawn=[{'Particles.Lifetime': ('f', f'.18 + .3 * {R}'), 'Particles.Position': ('p', on(3)), 'Particles.Own': ('f', R), 'Particles.Color': ('c', f'float4({R}, {R}, 0, 1)'), 'Particles.SpriteSize': ('v2', f'float2(1, 1) * (5 + 9 * {R} * {R})')}], move=[{'Particles.Color': ('c', f'float4(Particles.Color.rgb, sin(3.1416 * {n}))')}])), 250, warm=4, bounds=(25000, -10500, -100, 30500, -4500, 400)))
    if want('drone'):      # follows the drone: only its height above User.Ground and User.Thrust count. Nothing above 3.5 m
        made.append(system('DroneDust', dict(Ring=dict(mat='fx_dust', sprite=puff, emit=[{'Emitter.High': ('f', '(Engine.Owner.Position.z - User.Ground) * .01')}, {'Emitter.Push': ('f', 'User.Thrust * pow(saturate((3.5 - Emitter.High) / 3), 1.3) * step(-.2, Emitter.High)')}], rate='Emitter.Push * 330', spawn=[{'Particles.Push': ('f', 'Emitter.Push'), 'Particles.Own': ('f', R), 'Particles.Turn': ('f', f'6.283 * {R}'), 'Particles.Lifetime': ('f', f'.9 + 1.5 * {R}'), 'Particles.SpriteRotation': ('f', f'360 * {R}'), 'Particles.SubImageIndex': ('f', f'floor(3.99 * {R})')}, {'Particles.Out': ('v3', 'float3(cos(Particles.Turn), sin(Particles.Turn), 0)')}, {'Particles.Position': ('p', f'float3(Engine.Owner.Position.xy, User.Ground + 6) + Particles.Out * (25 + 35 * Emitter.High + 30 * {R})')}],
            move=[{'Particles.Position': ('p', f'Particles.Position + (Particles.Out * lerp(180, 520, Particles.Push) * exp(-2.1 * Particles.Age) + float3(0, 0, 60 * Particles.Own * saturate(Particles.Age * 1.6)) + {drift} * .2 * saturate(Particles.Age - .3)) * Engine.DeltaTime'), 'Particles.SpriteSize': ('v2', 'float2(1, 1) * lerp(16, 95 + 80 * Particles.Own, 1 - exp(-1.8 * Particles.Age))'), 'Particles.Color': ('c', f'float4({SAND[0]}, {SAND[1]}, {SAND[2]}, (.2 + .6 * Particles.Push) * {fade})')}])), 120, user=[wind, ('Thrust', 'f', dict(value=.6)), ('Ground', 'f', dict(value=0))], bounds=(-1500, -1500, -600, 1500, 1500, 600)))
    return made


def place():
    """One actor for each system, one for each bus. The drone's dust waits in the content folder until there is a drone."""
    [ACTORS.destroy_actor(a) for a in ACTORS.get_all_level_actors() if TAG in [str(t) for t in a.tags]]; actors = {a.get_actor_label(): a for a in ACTORS.get_all_level_actors()}; n = 0
    def put(name, on=None):
        a = ACTORS.spawn_actor_from_class(unreal.NiagaraActor, unreal.Vector(*SPOTS.get(name, (0, 0, 0)))); c = a.niagara_component; c.set_asset(ASSETS.load_asset(f'{ART}/NS_{name}')); c.set_editor_property('auto_activate', ON); a.tags = [TAG]; a.set_actor_label(f'FX_{name}' + (f'_{on}' if on else '')); a.set_folder_path('CampusV9/Effects')
        if on: S = unreal.AttachmentRule.SNAP_TO_TARGET; a.attach_to_actor(actors[on], '', S, S, unreal.AttachmentRule.KEEP_WORLD, False)
        c.activate(True) if ON else c.deactivate(); return 1
    for m in BUSES: n += put('BusDust', m['id'])
    for name in ('BlownSand', 'AirDust', 'Leaves', 'Insects', 'Pool'): n += put(name)
    return n


def wake():
    """Unreal 5.9 compiles the GPU half of a system made by script only once its editor has been open. Without it the effects load and never start."""
    editor = unreal.get_editor_subsystem(unreal.AssetEditorSubsystem); all_ = [ASSETS.load_asset(p) for p in ASSETS.list_assets(ART, False) if '/NS_' in p]; state = dict(step=0, at=time.time())
    def tick(_):
        if state['step'] == 0: editor.open_editor_for_assets(all_); state.update(step=1, at=time.time())
        elif time.time() - state['at'] > 12:
            unreal.unregister_slate_post_tick_callback(state['hook']); [editor.close_all_editors_for_asset(a) for a in all_]; [ASSETS.save_loaded_asset(a, False) for a in all_]
            if ON: [a.niagara_component.activate(True) for a in ACTORS.get_all_level_actors() if TAG in [str(t) for t in a.tags]]
            unreal.log('V9 effects ready')
    state['hook'] = unreal.register_slate_post_tick_callback(tick)


def main():
    unreal.SystemLibrary.execute_console_command(None, 'fx.Niagara.GpuScriptsCompiledBySystem 0')
    looks()
    [c.set_visibility(ON) for a in C.ACTORS.get_all_level_actors() if 'BlazeCampusV9Birds' in [str(t) for t in a.tags] for c in a.get_components_by_class(unreal.InstancedStaticMeshComponent)]
    made = systems(); n = place(); C.LEVELS.save_current_level(); unreal.log(f'V9 effects: {len(made)} systems made, {n} placed, switched {"on" if ON else "off"}'); made and wake()


if __name__ == '__main__': main()

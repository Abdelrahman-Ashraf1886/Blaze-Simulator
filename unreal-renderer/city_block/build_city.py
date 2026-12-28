"""Build the Old Town level for Blaze flights: /Game/Blaze/Worlds/OldTown. Run with Unreal closed, after make_city.py:

    UnrealEditor-Cmd.exe <repo>/unreal-renderer/BlazeUnreal.uproject -ExecutePythonScript="<repo>/unreal-renderer/city_block/build_city.py" -unattended -nosplash

It works as ../pine_valley/build_valley.py does and uses its helpers; Pine Valley and the V9 campus have to be there, for the grass, the water, the people and the birds. BLAZE_FRESH means the same too.
Cars, walkers and animals are tagged for BlazeCampusTraffic.cpp, which moves them along the paths of the flight itself.
"""
import json, math, sys
from pathlib import Path
import unreal
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE.parent / 'pine_valley')); import build_valley as V
V.HERE, V.DOC, V.ART, V.MAP, V.FOLDER, V.SLOTS = HERE, json.loads((HERE / 'city.json').read_text(encoding='utf8')), '/Game/Blaze/OldTown', '/Game/Blaze/Worlds/OldTown', 'OldTown', 10; V.SCREEN |= dict(bay=(1.0, .13, .045), prop=(1.0, .10, .03), car=(1.0,))
DOC, ART, ASSETS, SHADER, ACTORS, Graph, SCANS = V.DOC, V.ART, V.ASSETS, V.SHADER, V.ACTORS, V.Graph, V.SCANS; PICS = HERE / 'textures'; TOWN = json.loads((V.ROOT / 'src/domain/old-town.json').read_text(encoding='utf8')); VALLEY, CAMPUS = '/Game/Blaze/PineValley', '/Game/Blaze/CampusV9'
linear = lambda c: tuple(v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in (int(c[i:i + 2], 16) / 255 for i in (0, 2, 4)))
def load(path):
    a = ASSETS.load_asset(path)
    if not a: raise RuntimeError(f'{path} is missing')
    return a


# ---- materials
def plain():
    """One colour. Cars in a row each take their own from the list."""
    g = Graph('M_CityPlain')
    if g.done: return g.m
    own = g.node('PerInstanceRandom'); tint = g.node('VectorParameter', parameter_name='Tint', default_value=unreal.LinearColor(1, 1, 1, 1)); names = ('b3b6b8', '16181a', 'e6e4de', '6f1a18', '1f3352', '4a4f52', '8a8d8f', 'cfd0cc', '2f4a3a', '26282b')
    cars = 'float3 k[10] = {%s}; float3 c = lerp(Tint.rgb, k[(int)(Own * 9.99)], Mixed); return c;' % ', '.join('float3(%.4f, %.4f, %.4f)' % linear(c) for c in names)
    color = g.code(cars, 3, Tint=tint, Own=own, Mixed=g.number('Mixed', 0)); return g.finish(dict(BASE_COLOR=color, ROUGHNESS=g.number('Roughness', .6), METALLIC=g.number('Metal', 0), SPECULAR=g.number('Shine', .5), EMISSIVE_COLOR=g.code('return C * Glow;', 3, C=color, Glow=g.number('Glow', 0))), dithered_lod_transition=True)


def world():
    """Walls and floors whose picture lies in the world, so houses next to each other never repeat. Dirt gathers at the foot of a wall and runs down it."""
    g = Graph('M_CityWorld')
    if g.done: return g.m
    where, n = g.node('WorldPosition'), g.node('VertexNormalWS'); size = g.number('Size', 300); uv = g.code('float3 a = abs(N); return (a.z > .6 ? P.xy : a.x > a.y ? float2(P.y, -P.z) : float2(P.x, -P.z)) / Size;', 2, P=where, N=n, Size=size)
    pic, wide = (g.picture(V.texture(SCANS / 'grey_plaster_02/grey_plaster_02_Diffuse.jpg', 'color'), u, name=k) for k, u in (('Picture', uv), ('Wide', g.code('return U * .137 + .31;', 2, U=uv)))); bump = g.picture(V.texture(SCANS / 'grey_plaster_02/grey_plaster_02_nor_dx.jpg', 'dx'), uv, True, name='Bump'); tint = g.node('VectorParameter', parameter_name='Tint', default_value=unreal.LinearColor(1, 1, 1, 1))
    color = g.code('float3 c = lerp(Pic, dot(Pic, .333), Grey) * Tint.rgb; float w = dot(Wide, .333) / max(Mean, .01); c *= lerp(1, clamp(w, .55, 1.45), .5); float side = 1 - saturate(abs(N.z) * 2); float foot = side * saturate(1 - (P.z - 10) / 140) * .38 * saturate(w); return c * (1 - foot);', 3, Pic=(pic, 'RGB'), Wide=(wide, 'RGB'), Tint=tint, Grey=g.number('Grey', 0), Mean=g.number('Mean', .3), P=where, N=n)
    turn = g.code('float3 a = abs(N); float near = saturate(1.7 - length(fwidth(P)) / 10) * Depth; return normalize(N + (a.z > .6 ? float3(B.xy, 0) : a.x > a.y ? float3(0, B.x, -B.y) : float3(B.x, 0, -B.y)) * near);', 3, P=where, N=n, B=(bump, 'RGB'), Depth=g.number('Depth', 1)); return g.finish(dict(BASE_COLOR=color, NORMAL=turn, ROUGHNESS=g.number('Roughness', .85), SPECULAR=g.number('Shine', .3)), tangent_space_normal=False, dithered_lod_transition=True, two_sided=False)


def glass():
    """Windows of flats: dark, shiny, and behind each another curtain or blind."""
    g = Graph('M_CityGlass')
    if g.done: return g.m
    own, uv, view, n = g.node('PerInstanceRandom'), g.node('WorldPosition'), g.node('CameraVectorWS'), g.node('VertexNormalWS')
    color = g.code('float h = frac(Own * 17.31), z = frac((P.z - 400) / 320); float3 room = float3(.012, .014, .016); float3 cloth = lerp(float3(.30, .27, .22), float3(.36, .37, .38), frac(Own * 5.7)); float along = abs(N.x) > abs(N.y) ? P.y : P.x; float fold = .75 + .25 * sin(along * .9); float blind = h < .3 ? step(1 - h * 1.6, z) : h < .55 ? step(.32, abs(frac(along / 300) - .5)) : 0; return lerp(room, cloth * fold * .5, blind);', 3, Own=own, P=uv, N=n)
    return g.finish(dict(BASE_COLOR=color, ROUGHNESS=g.code('return .07;', 1), SPECULAR=g.code('return .85;', 1), NORMAL=g.code('float3 w = float3(sin(P.y * .021 + P.z * .013 + Own * 40), sin(P.x * .019 + P.z * .017 + Own * 70), sin(P.x * .011 + P.y * .013)) * .006; return normalize(N + w);', 3, N=n, P=uv, Own=own)), tangent_space_normal=False, dithered_lod_transition=True)


def pane():
    g = Graph('M_CityPane')
    if g.done: return g.m
    side = g.node('Fresnel', exponent=4.0, base_reflect_fraction=.05); return g.finish(dict(BASE_COLOR=g.code('return float3(.02, .025, .025);', 3), ROUGHNESS=g.code('return .05;', 1), SPECULAR=g.code('return 1;', 1), OPACITY=g.code('return lerp(.10, .75, F);', 1, F=side)), blend_mode=unreal.BlendMode.BLEND_TRANSLUCENT, translucency_lighting_mode=unreal.TranslucencyLightingMode.TLM_SURFACE)


def far():
    """The rest of the city: blocks with windows drawn by the shader."""
    g = Graph('M_CityFar')
    if g.done: return g.m
    return g.finish(dict(BASE_COLOR=g.code('if (N.z > .5) return float3(.12, .115, .11); float2 c = floor(P.xy / 3800 + .5); float r = frac(sin(dot(c, float2(12.99, 78.23))) * 43758.5); float3 a = r < .25 ? float3(.36, .30, .22) : r < .5 ? float3(.26, .15, .10) : r < .75 ? float3(.40, .37, .32) : float3(.22, .22, .23); float2 u = float2(abs(N.x) > .5 ? P.y : P.x, P.z) / float2(300, 320); float2 f = frac(u); float2 e = fwidth(u); float wide = saturate(max(e.x, e.y) * 1.2); float w = step(.28, f.x) * step(f.x, .72) * step(.25, f.y) * step(f.y, .82); w = lerp(w, .25, wide); float t = frac(sin(dot(floor(u), float2(3.1, 7.7))) * 917.3); return lerp(a, float3(.03, .035, .045) * (1 + t), w);', 3, P=g.node('WorldPosition'), N=g.node('VertexNormalWS')), ROUGHNESS=g.code('return .8;', 1), SPECULAR=g.code('return .3;', 1)))


def fur():
    """A coat with darker back, paler belly and feet, and, for a tabby, stripes. The place on the body is that of the standing animal."""
    g = Graph('M_CityFur')
    if g.done: return g.m
    at, view, n = g.node('VertexInterpolator'), g.node('CameraVectorWS'), g.node('VertexNormalWS'); g.link(g.node('PreSkinnedPosition'), at, 'VS')          # only the vertex shader knows the standing pose
    top, low = (g.node('VectorParameter', parameter_name=k, default_value=unreal.LinearColor(.3, .2, .1, 1)) for k in ('Tint', 'Belly'))
    color = g.code('float h = P.z / Tall; float n = sin(P.y * 1.9 + sin(P.z * 2.3)) * sin(P.x * 2.1 + P.z * 1.3) * .5 + .5; float fine = frac(sin(dot(floor(P * float3(9, 3, 9)), float3(12.9, 78.2, 37.7))) * 43758.5); float back = smoothstep(.42, .66, h + n * .06); float paw = 1 - smoothstep(.07, .17, h + n * .03); float3 c = lerp(Low.rgb, Top.rgb, saturate(back)); c = lerp(c, Low.rgb, paw * Socks); float s = smoothstep(.2, .6, sin(P.y * 1.05 + sin(P.z * .5) * 1.4)); c *= lerp(1, lerp(1.12, .45, s), Stripes * back); return c * (.80 + .22 * n + .16 * fine);', 3, P=at, Tall=g.number('Tall', 72), Top=top, Low=low, Socks=g.number('Socks', .6), Stripes=g.number('Stripes', 0))
    return g.finish(dict(BASE_COLOR=color, ROUGHNESS=g.code('return .86;', 1), SPECULAR=g.code('return .2;', 1), EMISSIVE_COLOR=g.code('return C * pow(1 - saturate(dot(N, W)), 3) * .25;', 3, C=color, N=n, W=view)), used_with_skeletal_mesh=True)


def instance(name, parent, again=True, **values):
    path = f'{ART}/Materials/MI_{name}'; i = ASSETS.load_asset(path) if ASSETS.does_asset_exist(path) else V.TOOLS.create_asset(f'MI_{name}', f'{ART}/Materials', unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew()); SHADER.set_material_instance_parent(i, parent)
    for k, v in values.items():
        if isinstance(v, tuple): SHADER.set_material_instance_vector_parameter_value(i, k, unreal.LinearColor(*v, 1))
        elif isinstance(v, (int, float)): SHADER.set_material_instance_scalar_parameter_value(i, k, v)
        else: SHADER.set_material_instance_texture_parameter_value(i, k, v)
    SHADER.update_material_instance(i); ASSETS.save_loaded_asset(i, False); return i


# slot: picture, metres it covers, tint, average brightness of the picture (for the stains), how much is made grey, roughness, depth of the relief
FLOORS = dict(asphalt=('asphalt_02', 420, (.72, .72, .74), .10, .6, .88, .8), pavement=('concrete_pavers', 260, (.92, .90, .86), .30, .3, .86, 1), plaza=('concrete_pavement', 330, (.92, .93, .93), .30, .45, .82, 1), kerb=('concrete_wall_008', 240, (.95, .95, .93), .35, .5, .85, .5), path=('gravel_concrete', 220, (.95, .88, .74), .30, .1, .92, 1), roof=('grey_roof_01', 420, (.75, .74, .73), .25, .4, .92, 1), party=('plastered_wall_04', 420, (.72, .68, .62), .35, .3, .9, 1), stone=('concrete_wall_008', 300, (.95, .90, .80), .35, .3, .75, .7), far_ground=('asphalt_02', 1900, (.95, .93, .90), .10, .8, .95, 0))
STYLES = dict(terracotta=('kit', 300, (.74, .78, .80), .16, .22, .88, 1), cream=('white_stucco_02', 330, (.86, .76, .58), .55, .3, .9, 1), ochre=('white_stucco_02', 300, (.72, .50, .26), .55, .3, .9, 1), bluegrey=('grey_plaster_02', 360, (.80, .90, 1.0), .30, .5, .9, 1), white=('white_stucco_02', 360, (.88, .87, .83), .55, .5, .9, 1), red_brick=('red_brick_03', 260, (.92, .84, .80), .16, .1, .9, 1), brown_brick=('brick_wall_006', 280, (.85, .80, .76), .16, .15, .9, 1), yellow_brick=('yellow_brick', 270, (.95, .90, .80), .28, .1, .9, 1))
def laid(name, row):
    pic, size, tint, mean, grey, rough, depth = row
    a, b = (V.texture(PICS / 'kit_plaster_diff.jpg', 'color'), V.texture(PICS / 'kit_plaster_nor_gl.jpg', 'gl')) if pic == 'kit' else (V.texture(SCANS / pic / f'{pic}_Diffuse.jpg', 'color'), V.texture(SCANS / pic / f'{pic}_nor_dx.jpg', 'dx')); return instance(name, world(), Picture=a, Wide=a, Bump=b, Size=size, Tint=tint, Mean=mean, Grey=grey, Roughness=rough, Depth=depth)
PLAIN = dict(iron=('17181a', .5, .6), shop_wall=('d9ccb4', .9, 0), shop_wood=('6b4a2e', .6, 0), brass=('b08a45', .3, 1), awning_white=('e4decd', .9, 0), awning=('a83a2a', .9, 0), mark=('cfcdc4', .8, 0), dark_room=('101113', .95, 0), dark=('121315', .55, 0), rubber=('141414', .85, 0), silver=('a9acae', .3, .9), chrome=('c4c6c8', .15, 1), lens=('d8dde0', .1, 0), red=('8a1210', .25, 0), amber=('c8701a', .3, 0), white=('dcdcd8', .5, 0), glass_car=('0a0d0f', .05, 0), pigeon=('6d737c', .7, 0), pigeon_leg=('a8574a', .7, 0), animal_black=('0b0a0a', .2, 0), street_lamp_01_glass=('d8d4c4', .15, 0), street_lamp_01_bulb=('fff0d0', .5, 0), CoffeeCart_01_mugs=('e6e2d8', .3, 0))
BUILT = {}
def material(slot, look=None):
    key = (slot, look)
    if key not in BUILT: BUILT[key] = make(slot, look)
    return BUILT[key]
def make(slot, look):
    if slot == 'kit_plaster': style = look if look in STYLES else 'terracotta'; return laid(f'wall_{style}', STYLES[style])
    if slot in FLOORS: return laid(slot, FLOORS[slot])
    if slot == 'lawn': pic = load(f'{CAMPUS}/Textures/leafy_grass_Diffuse'); return instance('lawn', world(), Picture=pic, Wide=pic, Bump=V.texture(SCANS / 'gravel_concrete/gravel_concrete_nor_dx.jpg', 'dx'), Size=250, Tint=(.40, .56, .34), Mean=.16, Grey=.15, Roughness=.95, Depth=.3)
    if slot == 'kit_glass': return glass()
    if slot == 'shop_glass': return pane()
    if slot == 'far_house': return far()
    if slot == 'fountain_water': return load(f'{VALLEY}/Materials/M_ValleyLake')
    if slot == 'paint': return instance('paint', plain(), Mixed=1, Roughness=.22, Shine=.6) if look is None else instance(f'paint_{look}', plain(), Tint=linear(look), Roughness=.22, Shine=.6)
    if slot == 'shop_light': return instance('shop_light', plain(), Tint=(1, .80, .52), Glow=2.6)
    if slot == 'shop_frame': c = DOC['shops'][look[4:]][1] if look and look.startswith('shop') else '1f4a35'; return instance(f'frame_{c}', plain(), Tint=linear(c), Roughness=.45)
    if slot == 'awning' and look: c = DOC['shops'][look[6:]][2]; return instance(f'awning_{c}', plain(), Tint=linear(c), Roughness=.92)
    if slot in PLAIN: c, rough, metal = PLAIN[slot]; return instance(slot, plain(), Tint=linear(c), Roughness=rough, Metal=metal, Mixed=0)
    if slot == 'sign' or slot.startswith('goods_'): return instance(look if slot == 'sign' and look else slot, load(f'{VALLEY}/Materials/M_ValleySolid'), Picture=V.texture(PICS / f'{f"sign_{look[4:]}" if slot == "sign" and look else "sign_0" if slot == "sign" else slot}.png', 'color', 1024), Bump=load('/Engine/EngineMaterials/DefaultNormal'), Tint=(1, 1, 1), Roughness=.55)
    if slot == 'street_tree_leaves': return instance(slot, load(f'{VALLEY}/Materials/M_ValleyLeaves'), Picture=V.texture(PICS / 'street_tree_leaves_color.png', 'leaf', 1024), Sway=2.6, Tint=(.50, .66, .40), Up=.30, Through=.55, Thick=1.0)
    pic = PICS / f'{slot}_diff.jpg'
    if not pic.exists(): return instance(slot, plain(), Tint=(.06, .06, .06), Roughness=.5, Metal=.5, Mixed=0)          # the fan behind the grille of an air conditioner has no colour picture
    most = 2048 if slot.startswith('kit_') else 1024; return instance(slot, load(f'{VALLEY}/Materials/M_ValleySolid'), Picture=V.texture(pic, 'color', most), Bump=V.texture(PICS / f'{slot}_nor_gl.jpg', 'gl', most), Tint=(1.5, 1.45, 1.4) if slot == 'kit_trim_02' else (1, 1, 1), Roughness=.42 if slot == 'covered_car' else .75)
V.material = material


def dress(c, sm, look):
    """Give one group of copies the colours of its own house or shop."""
    for i, s in enumerate(sm.static_materials):
        slot = slot_of(s)
        if (slot == 'kit_plaster' and look in STYLES) or (slot in ('shop_frame', 'sign', 'awning') and look != 'plain') or (slot == 'paint' and look != 'plain'): c.set_material(i, material(slot, look))
def slot_of(s): a = str(s.get_editor_property('imported_material_slot_name')); return a if a != 'None' else str(s.material_slot_name)


# ---- everything that moves
def moving(c): c.set_mobility(unreal.ComponentMobility.MOVABLE); V.ghost(c)
def car(id, look, at):
    a = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, at); c = a.static_mesh_component; sm = V.detailed(f"{look['mesh']}_body")[0]; moving(c); c.set_static_mesh(sm); dress(c, sm, look['paint']); a.set_actor_label(id); w = DOC['wheels'][f"{look['mesh']}_body"]; rim = V.detailed(f"{look['mesh']}_wheel")[0]
    a.tags = [f'BlazeMover_{id}', f"BlazeWheelRadius_{round(w['radius'] * 1000)}", f"BlazeWheelBase_{round((w['front'] - w['rear']) * 1000)}"]
    for end, x, y in (('FL', w['front'], w['side']), ('FR', w['front'], -w['side']), ('RL', w['rear'], w['side']), ('RR', w['rear'], -w['side'])):
        b = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector()); k = b.static_mesh_component; moving(k); k.set_static_mesh(rim); b.attach_to_actor(a, '', unreal.AttachmentRule.KEEP_RELATIVE, unreal.AttachmentRule.KEEP_RELATIVE, unreal.AttachmentRule.KEEP_WORLD, False); b.set_actor_relative_location(unreal.Vector(x * 100, -y * 100, w['up'] * 100), False, False); b.set_actor_relative_rotation(unreal.Rotator(roll=0, pitch=0, yaw=0 if y > 0 else 180), False, False); b.set_actor_label(f'{id}_wheel_{end}'); b.tags = [f'BlazeWheel_{end}']; b.set_folder_path('OldTown/Cars')
    a.set_folder_path('OldTown/Cars')


def body(id, mesh, clips, at, yaw, scale=1, pace=None, tall=None, stride=None):
    a = ACTORS.spawn_actor_from_class(unreal.SkeletalMeshActor, at, unreal.Rotator(roll=0, pitch=0, yaw=yaw)); a.set_actor_scale3d(unreal.Vector(scale, scale, scale)); a.set_actor_label(id); a.set_folder_path('OldTown/Living'); c = a.skeletal_mesh_component; c.set_skinned_asset_and_update(mesh); c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION); d = unreal.SingleAnimationPlayData(); [d.set_editor_property(k, v) for k, v in dict(anim_to_play=clips['walk' if pace or stride else 'idle'], saved_looping=True, saved_playing=True, saved_position=(sum(map(ord, id)) % 40) / 10, saved_play_rate=1.0).items()]
    c.set_editor_property('animation_mode', unreal.AnimationMode.ANIMATION_SINGLE_NODE); c.set_editor_property('animation_data', d); c.set_editor_property('visibility_based_anim_tick_option', unreal.VisibilityBasedAnimTickOption.ONLY_TICK_POSE_WHEN_RENDERED); c.set_cull_distance(16000)
    if pace or stride: a.tags = [f'BlazeMover_{id}', f"BlazeWalk_{clips['walk'].get_path_name()}", f"BlazeIdle_{clips['idle'].get_path_name()}", f'BlazeStride_{round(stride * 1000)}' if stride else f'BlazePace_{round(pace * 1000)}', f'BlazeTall_{round(tall * 1000)}']
    return c


def assets(folder, kind): return [a for a in (ASSETS.load_asset(p) for p in ASSETS.list_assets(folder)) if isinstance(a, kind)]
def clips_of(folder): return {('idle' if a.get_play_length() > 2 else 'walk'): a for a in assets(folder, unreal.AnimSequence)}
sys.argv = sys.argv[:1]; sys.path.insert(0, str(HERE.parent / 'campus_v9')); import build_people as B
def person(who):
    folder = f'{CAMPUS}/People/student_{who}'; mesh = assets(folder, unreal.SkeletalMesh)[0]; clips = clips_of(folder)
    if set(clips) != {'idle', 'walk'}: raise RuntimeError(f'{folder}: clips {list(clips)}')
    return mesh, clips, B.PEOPLE[f'student_{who}']['stride_m']


def clothes(c, mesh, who, other):
    """The same people as on the campus, in other colours."""
    if not other: return
    for i, s in enumerate(mesh.get_editor_property('materials')):
        key = str(s.get_editor_property('material_slot_name')); info = B.PEOPLE[f'student_{who}']['materials'][key]
        if key in ('eyes', 'eyebrows') or info['kind'] == 'skin': continue
        name = f'{key}_{other}'
        if name not in BUILT:
            v = dict(Roughness=info['roughness']); t = lambda k: load(f'{CAMPUS}/People/Textures/{k}')
            if info.get('texture'): v |= dict(Picture=t(info['texture']), Tint=B.TINTS[info['kind']][other - 1])
            else: v['Tint'] = linear(B.DYES[key.split('_')[0]][other - 1])
            if info.get('normal'): v['Relief'] = t(info['normal'])
            BUILT[name] = instance(name, load(f"{CAMPUS}/People/{'M_PersonHair' if info['kind'] == 'hair' else 'M_Person'}"), **v)
        c.set_material(i, BUILT[name])


COATS = dict(brown=((.17, .075, .028), (.42, .30, .19), 1, 0), black=((.014, .013, .013), (.10, .055, .028), .8, 0), sand=((.44, .29, .15), (.62, .52, .40), .7, 0), ginger=((.46, .19, .055), (.66, .52, .38), 1, .75), grey=((.17, .165, .16), (.50, .49, .47), 1, .85)); BEASTS = {}
def animal(name):
    if name in BEASTS: return BEASTS[name]
    folder = f'{ART}/Animals/{name}'
    if 'animals' in V.FRESH and ASSETS.does_directory_exist(folder): ASSETS.delete_directory(folder)
    def bring(file, skeleton=None): t = unreal.AssetImportTask(); [t.set_editor_property(k, v) for k, v in dict(filename=str(file), destination_path=folder, automated=True, replace_existing=True, save=False, options=B.fbx(skeleton)).items()]; V.TOOLS.import_asset_tasks([t])
    if not ASSETS.does_directory_exist(folder) or not assets(folder, unreal.SkeletalMesh): bring(HERE / f'animals/{name}.fbx')
    mesh = assets(folder, unreal.SkeletalMesh)[0]
    if len(assets(folder, unreal.AnimSequence)) < 2: bring(HERE / f'animals/{name}_idle.fbx', mesh.get_editor_property('skeleton'))
    clips = clips_of(folder); b = mesh.get_bounds(); high = 2 * b.box_extent.z; want = DOC['animals'][name]
    if set(clips) != {'idle', 'walk'} or abs(high - want['height'] * 100) > 6: raise RuntimeError(f"{name}: clips {list(clips)}, {high:.1f} cm high, not {want['height'] * 100:.1f}")
    slots = mesh.get_editor_property('materials')
    for i in range(len(slots)): s = slots[i]; s.set_editor_property('material_interface', coat('brown', name) if 'fur' in str(s.get_editor_property('material_slot_name')) else material('animal_black')); slots[i] = s
    mesh.set_editor_property('materials', slots); [ASSETS.save_loaded_asset(a, False) for a in (mesh, mesh.get_editor_property('skeleton'), *clips.values())]; BEASTS[name] = mesh, clips, want['walk_speed']; return BEASTS[name]
def coat(kind, name): top, low, socks, stripes = COATS[kind]; return instance(f'fur_{name}_{kind}', fur(), Tint=top, Belly=low, Socks=socks, Stripes=stripes, Tall=DOC['animals'][name]['height'] * 100)


def cast():
    sizes = {m['id']: m for m in TOWN['movers']}
    for id, look in DOC['cast'].items():
        x, y, _ = DOC['starts'][id]['positionM']; at = unreal.Vector(x * 100, -y * 100, 0)
        if 'mesh' in look: car(id, look, at); continue
        tall = sizes[id]['height']
        if 'person' in look: mesh, clips, stride = person(look['person']); c = body(id, mesh, clips, at, 0, tall / 1.75, None, 1.75, stride); clothes(c, mesh, look['person'], look['clothes'])
        else: mesh, clips, pace = animal(look['animal']); c = body(id, mesh, clips, at, 0, 1, pace, tall); [c.set_material(i, coat(look['coat'], look['animal'])) for i, s in enumerate(mesh.get_editor_property('materials')) if 'fur' in str(s.get_editor_property('material_slot_name'))]
    for i, s in enumerate(DOC['standing']): mesh, clips, _ = person(s['person']); c = body(f'standing-{i + 1}', mesh, clips, unreal.Vector(s['x'] * 100, -s['y'] * 100, 0), -s['yaw'] - 90); clothes(c, mesh, s['person'], s['clothes'])


def main():
    if not (V.LEVELS.load_level(V.MAP) if ASSETS.does_asset_exist(V.MAP) else V.LEVELS.new_level(V.MAP)): raise RuntimeError(f'Could not open {V.MAP}')
    old = [a for a in ACTORS.get_all_level_actors() if not isinstance(a, unreal.WorldSettings)]
    if old: ACTORS.destroy_actors(old)
    for name, want in DOC['unique'].items():
        a = ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector()); a.set_actor_label(name); a.set_folder_path('OldTown'); c = a.static_mesh_component; c.set_static_mesh(V.mesh(name, want)); V.ghost(c)
        if name == 'ground': c.set_collision_profile_name('BlockAll'); c.set_collision_enabled(unreal.CollisionEnabled.QUERY_ONLY)          # cars and the drone ask it how high the road is
        if name in ('ground', 'far'): c.set_cast_shadow(False)
        if name == 'far': c.set_editor_property('affect_distance_field_lighting', False)
    shown = 0
    for key, rows in DOC['placements'].items():
        name, look = key.split('|'); sm, kind = V.detailed(name); c = V.copies(key.replace('|', '_'), sm, rows, kind); dress(c, sm, look); shown += len(rows)
        if name in ('pigeon', 'cardboard_box_01', 'wooden_crate_01', 'fire_hydrant', 'exterior_aircon_unit'): c.set_cull_distances(9000, 11000); c.set_editor_property('affect_distance_field_lighting', False)
        if name in ('sign', 'pier'): c.set_cast_shadow(False)
    for name, rows in DOC['grass'].items(): V.copies(name, load(f'{VALLEY}/Meshes/{name}/{name}') if ASSETS.does_asset_exist(f'{VALLEY}/Meshes/{name}/{name}') else assets(f'{VALLEY}/Meshes/{name}', unreal.StaticMesh)[0], rows, 'plant'); shown += len(rows)
    bird = [a for a in (ASSETS.load_asset(p) for p in ASSETS.list_assets(f'{CAMPUS}/Meshes/bird', True)) if isinstance(a, unreal.StaticMesh)][0]; c = V.copies('flock', bird, DOC['flock'], 'far'); c.set_cull_distances(24000, 28000)
    cast(); mark, count = V.digest(TOWN['solids']); V.light(f'BlazeOldTown_{mark}'); lights = {a.get_actor_label(): a for a in ACTORS.get_all_level_actors()}
    lights['Valley_Sun'].set_actor_rotation(unreal.Rotator(roll=0, pitch=-41, yaw=62), False); sky = lights['Valley_SkyLight'].light_component; sky.set_editor_property('intensity', 1.8); haze = lights['Valley_Haze'].component; haze.set_editor_property('fog_density', .008)
    look = lights['Valley_Look'].get_editor_property('settings'); look.set_editor_property('auto_exposure_bias', .7); lights['Valley_Look'].set_editor_property('settings', look)
    V.LEVELS.save_current_level(); ASSETS.save_directory(ART, True, True); ini = HERE.parent / 'Config/DefaultGame.ini'; text = ini.read_text(encoding='utf8'); add = [q for q in (f'+MapsToCook=(FilePath="{V.MAP}")', f'+DirectoriesToAlwaysCook=(Path="{ART}/Animals")') if q not in text]
    if add: ini.write_text(text.rstrip('\n') + '\n' + '\n'.join(add) + '\n', encoding='utf8', newline='\n')
    unreal.log(f"OLD TOWN: PASS, {shown} copies, {len(DOC['cast'])} movers, {count} solid shapes, {mark}")


if __name__ == '__main__': main()

"""Step 14: better parked cars in the V9 places, and birds. Run in the editor after build_people.py ... move, which puts wheels on the buses:

    py "<repo>/unreal-renderer/campus_v9/build_life.py"                          safe to run again: it replaces only its own actors
    py "<repo>/unreal-renderer/campus_v9/build_life.py" fresh=paint,meshes       make these again after a change: paint, feather, meshes

The kit's plain car (V9_car) is taken out of the level; build_campus.py brings it back. Cars stand where V9 has them and have no collision here, as
everything Blaze measures comes from the V9 files. Birds count as an effect: they are off until build_effects.py on.
"""
import importlib, json, sys
from pathlib import Path
import unreal
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE)) if str(HERE) not in sys.path else None
import build_campus as C; importlib.reload(C)
LIFE = json.loads((HERE / 'life/life.json').read_text(encoding='utf8')); TAG = 'BlazeCampusV9Life'; BIRDS = 'BlazeCampusV9Birds'; C.DOC['meshes'].update(LIFE['meshes'])
C.DOC['materials'].update(chrome=dict(color='c8ccd0', roughness=.2, metallic=.9), glass_car=dict(color='14202a', roughness=.06, metallic=0), bag=dict(color='2a3038', roughness=.9, metallic=0), lens=dict(color='e4e6e2', roughness=.12, metallic=0))
# Paint colours by how often one sees them on an Egyptian car park: white, silver, grey, black, red, blue, sand.
PAINT = ((.72, .72, .70), (.72, .72, .70), (.72, .72, .70), (.42, .44, .46), (.42, .44, .46), (.12, .13, .14), (.012, .012, .014), (.30, .012, .012), (.02, .06, .20), (.45, .38, .27))


def simple(name, build):
    """A small material made of code: build(custom, node) gives {property: node}."""
    path = f'{C.ART}/Materials/M_{name}'; m = C.ASSETS.load_asset(path) if C.ASSETS.does_asset_exist(path) else None
    if m and name not in C.FRESH: return m
    if m: C.SHADER.delete_all_material_expressions(m)
    m = m or C.TOOLS.create_asset(f'M_{name}', f'{C.ART}/Materials', unreal.Material, unreal.MaterialFactoryNew()); links = []; F = unreal.CustomMaterialOutputType
    def node(cls, y, **v): e = C.SHADER.create_material_expression(m, cls, -900, y); [e.set_editor_property(k, q) for k, q in v.items()]; return e
    def custom(code, y, size=3, **inputs):
        names = []
        for k in inputs: i = unreal.CustomInput(); i.set_editor_property('input_name', k); names.append(i)
        e = C.SHADER.create_material_expression(m, unreal.MaterialExpressionCustom, -300, y); e.set_editor_property('code', code); e.set_editor_property('output_type', F.CMOT_FLOAT3 if size == 3 else F.CMOT_FLOAT1); e.set_editor_property('inputs', names); links.extend(C.SHADER.connect_material_expressions(q, '', e, k) for k, q in inputs.items()); return e
    for prop, e in build(m, custom, node, links).items(): links.append(C.SHADER.connect_material_property(e, '', getattr(unreal.MaterialProperty, prop)))
    m.set_editor_property('used_with_instanced_static_meshes', True)
    if not all(links): raise RuntimeError(f'M_{name}: a node is not connected')
    C.SHADER.recompile_material(m); C.ASSETS.save_loaded_asset(m, False); return m


def paint(m, custom, node, links):
    own, where = node(unreal.MaterialExpressionPerInstanceRandom, 0), node(unreal.MaterialExpressionWorldPosition, 150); n = len(PAINT)
    base = custom(f'float3 c[{n}] = {{' + ', '.join('float3(%s, %s, %s)' % q for q in PAINT) + f'}}; float3 k = c[min({n - 1}, int(frac(Id * 7.13) * {n}))]; float dust = saturate(1.1 - (P.z - 12) / 70) * .24 + .03; return lerp(k, float3(.42, .34, .23), dust);', 0, Id=own, P=where)
    return dict(MP_BASE_COLOR=base, MP_METALLIC=custom('return .25;', 200, 1), MP_ROUGHNESS=custom('return lerp(.2, .65, saturate(1.1 - (P.z - 12) / 70) * .5);', 350, 1, P=where))


def feather(m, custom, node, links):
    """The flight happens in the vertex shader: each bird circles its own point and flaps in bursts. It costs nothing on the processor."""
    S = unreal.MaterialPositionTransformSource; own, where, time, uv = node(unreal.MaterialExpressionPerInstanceRandom, 0), node(unreal.MaterialExpressionWorldPosition, 150), node(unreal.MaterialExpressionTime, 300), node(unreal.MaterialExpressionTextureCoordinate, 450)
    local = node(unreal.MaterialExpressionTransformPosition, 600, transform_source_type=S.TRANSFORMPOSSOURCE_WORLD, transform_type=S.TRANSFORMPOSSOURCE_INSTANCE); links.append(C.SHADER.connect_material_expressions(where, '', local, ''))
    move = custom('float r = lerp(900, 2600, frac(Id * 13.7)), way = frac(Id * 5.3) > .3 ? 1 : -1, a = way * Time * lerp(850, 1150, frac(Id * 3.1)) / r + Id * 40; float wave = Time * .31 + Id * 50; float2 c = float2(cos(a), sin(a)); float3 o = float3(c * r * float2(1, lerp(.6, 1, frac(Id * 9.1))), 260 * sin(wave)); '
                  'float glide = smoothstep(-.2, .4, sin(Time * .9 + Id * 60)); float flap = sin(Time * 22 + Id * 90) * glide * .9 + .16; float s = UV.y * 36; float3 q = L * 1.15; q.z += sin(flap) * s; q.y *= lerp(1, cos(flap), UV.y); float bank = -way * .35; q = float3(q.x, q.y * cos(bank) - q.z * sin(bank), q.y * sin(bank) + q.z * cos(bank)); '
                  'float2 f = way * float2(-c.y, c.x); return o + float3(q.x * f + q.y * float2(-f.y, f.x), q.z) - L;', 0, Id=own, Time=time, UV=uv, L=local)
    m.set_editor_property('two_sided', True); m.set_editor_property('max_world_position_offset_displacement', 3200.0)
    return dict(MP_WORLD_POSITION_OFFSET=move, MP_BASE_COLOR=custom('float g = frac(Id * 17.7); float3 c = g > .75 ? float3(.62, .61, .58) : lerp(float3(.12, .125, .14), float3(.3, .3, .32), g); return c * lerp(1, .55, step(.72, UV.y));', 300, Id=own, UV=uv), MP_ROUGHNESS=custom('return .8;', 500, 1))


def main():
    [C.ACTORS.destroy_actor(a) for a in C.ACTORS.get_all_level_actors() if TAG in [str(t) for t in a.tags] or a.get_actor_label() == 'V9_car']; [C.ASSETS.delete_directory(f'{C.ART}/Meshes/{k}') for k in (*LIFE['placements'], 'bird', 'backpack', 'bus_wheel', 'bus_academy_body', 'bus_white_body', 'bus_striped_body') if ('meshes' in C.FRESH or k in C.FRESH) and C.ASSETS.does_directory_exist(f'{C.ART}/Meshes/{k}')]
    shared = {k: C.material(k, C.DOC['materials'][k]) for k in ('dark', 'white', 'silver', 'rubber', 'red', 'amber', 'lens', 'chrome', 'glass_car')}; shared |= dict(paint=simple('paint', paint), feather=simple('feather', feather)); n = 0
    for name, rows in LIFE['placements'].items(): a, c = C.instances(name, C.mesh(name, shared), rows); a.tags = [TAG]; a.set_folder_path('CampusV9/Life'); c.set_cull_distances(60000, 80000); n += len(rows)
    a, c = C.instances('bird', C.mesh('bird', shared), LIFE['birds']); a.tags = [TAG, BIRDS]; a.set_actor_label('V9_Birds'); a.set_folder_path('CampusV9/Life'); c.set_cast_shadow(False); c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION); c.set_cull_distances(24000, 28000); c.set_visibility(False)
    C.LEVELS.save_current_level(); unreal.log(f'V9 life: {n} cars, {len(LIFE["birds"])} birds')


if __name__ == '__main__': main()

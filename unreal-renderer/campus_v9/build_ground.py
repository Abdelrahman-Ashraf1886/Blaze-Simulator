"""Step 12: the desert around the campus, roads on to the horizon, mended asphalt, clouds and far shadows. Run in the editor after build_details.py:

    py "<repo>/unreal-renderer/campus_v9/build_ground.py"                        safe to run again: it replaces only its own actors
    py "<repo>/unreal-renderer/campus_v9/build_ground.py" fresh=sky,M_Floor      make these again after a change: sky, M_Floor, ground_map, noise, clouds, meshes

Pictures and shapes come from make_ground.py. None of it has collision, and every V9 position stays as it is.
"""
import importlib, json, sys
from pathlib import Path
import unreal
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE)) if str(HERE) not in sys.path else None
import build_campus as C; importlib.reload(C)
import build_details as D; importlib.reload(D)
NEW = json.loads((HERE / 'ground/ground.json').read_text(encoding='utf8')); TAG = 'BlazeCampusV9Ground'; C.DOC['meshes'].update(NEW['meshes']); C.DOC['materials'].update(NEW['materials'])
SEEN = dict(scrub=90000, scrub_low=45000, stone=30000)          # cm from the camera at which they stop being drawn


def sky():
    """Unreal's own sky with painted clouds in it. As a sky material it also shows in the windows and lights the shade."""
    path = f'{C.ART}/Materials/M_Sky'; m = C.ASSETS.load_asset(path) if C.ASSETS.does_asset_exist(path) else None
    if m and 'sky' not in C.FRESH: return m
    if m: C.SHADER.delete_all_material_expressions(m)
    m = m or C.TOOLS.create_asset('M_Sky', f'{C.ART}/Materials', unreal.Material, unreal.MaterialFactoryNew()); F = unreal.CustomMaterialOutputType; links = []
    def node(cls, y, **v): e = C.SHADER.create_material_expression(m, cls, -900, y); [e.set_editor_property(k, q) for k, q in v.items()]; return e
    def custom(code, kind, x, y, **inputs):
        names = []
        for k in inputs: i = unreal.CustomInput(); i.set_editor_property('input_name', k); names.append(i)
        e = C.SHADER.create_material_expression(m, unreal.MaterialExpressionCustom, x, y); e.set_editor_property('code', code); e.set_editor_property('output_type', kind); e.set_editor_property('inputs', names); links.extend(C.SHADER.connect_material_expressions(s, pin, e, k) for k, (s, pin) in inputs.items()); return e
    where, eye, time, blow = (node(unreal.MaterialExpressionWorldPosition, 0), ''), (node(unreal.MaterialExpressionCameraPositionWS, 100), ''), (node(unreal.MaterialExpressionTime, 200), ''), (node(unreal.MaterialExpressionCollectionParameter, 300, collection=C.wind(), parameter_name='Wind'), '')
    def layer(size, speed, y): e = node(unreal.MaterialExpressionTextureSample, y, texture=C.ground_picture('clouds'), sampler_type=unreal.MaterialSamplerType.SAMPLERTYPE_MASKS); links.append(C.SHADER.connect_material_expressions(custom(f'float3 d = normalize(P - Eye); return d.xy / (max(d.z, 0) + .13) * {size} - Wind.xy * Time * {speed};', F.CMOT_FLOAT2, -1300, y, P=where, Eye=eye, Time=time, Wind=blow), '', e, 'UVs')); return (e, 'RGB')
    veil, heap = layer(.085, .00025, 450), layer(.21, .0005, 700); air, disk, sun = (node(unreal.MaterialExpressionSkyAtmosphereViewLuminance, 950), ''), (node(unreal.MaterialExpressionSkyAtmosphereLightDiskLuminance, 1050), ''), (node(unreal.MaterialExpressionSkyAtmosphereLightIlluminance, 1150), '')
    out = custom('float h = max(normalize(P - Eye).z, 0); float3 a = Air * lerp(.86, 1, smoothstep(0, .35, h)); float up = smoothstep(.015, .16, h); float thin = Veil.r * Veil.r * (.5 + .5 * Heap.b) * .42 * up; float thick = smoothstep(.25, .9, Heap.g * (.35 + Veil.b)) * smoothstep(.03, .1, h) * (1 - smoothstep(.22, .5, h)) * .7; float3 lit = Sun * float3(.100, .104, .108) + a * .45; float3 c = lerp(a, lit, thin); c = lerp(c, lit * lerp(.82, 1.06, Heap.b), thick); float night = 1 - saturate(dot(Sun, .333) * 2 - .8); float3 s = normalize(P - Eye) * 260, i = floor(s); float k = frac(sin(dot(i, float3(12.99, 78.23, 37.72))) * 43758.5); float star = step(.9965, k) * smoothstep(.5, .1, length(frac(s) - .5)) * frac(k * 9173) * smoothstep(.05, .3, h); return c + Disk * (1 - thick) * (1 - .6 * thin) + night * (1 - thick) * (star * .5 + float3(.004, .007, .014) + float3(.03, .018, .008) * pow(1 - h, 8));', F.CMOT_FLOAT3, -300, 0, P=where, Eye=eye, Air=air, Disk=disk, Sun=sun, Veil=veil, Heap=heap)
    m.set_editor_property('shading_model', unreal.MaterialShadingModel.MSM_UNLIT); m.set_editor_property('is_sky', True); m.set_editor_property('two_sided', True); links.append(C.SHADER.connect_material_property(out, '', unreal.MaterialProperty.MP_EMISSIVE_COLOR))
    if not all(links): raise RuntimeError('M_Sky: a node is not connected')
    C.SHADER.recompile_material(m); C.ASSETS.save_loaded_asset(m, False); C.FRESH.discard('sky'); return m


def main():
    [C.ACTORS.destroy_actor(a) for a in C.ACTORS.get_all_level_actors() if TAG in [str(t) for t in a.tags]]; [C.material(k, C.DOC['materials'][k]) for k in ('sand', 'dirt', 'asphalt', 'paving', 'kerb')]; shared = {k: C.material(k, C.DOC['materials'][k]) for k in ('sand', 'asphalt', 'blade_dry', 'leaf_dry', 'rock')}; n = 0
    def flat(name, sm, where, scale, material=None):
        a = C.ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector(*where)); a.set_actor_scale3d(unreal.Vector(*scale)); a.set_actor_label(name); a.tags = [TAG]; a.set_folder_path('CampusV9/Ground'); c = a.static_mesh_component; c.set_static_mesh(sm); material and c.set_material(0, material); c.set_cast_shadow(False); c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION); return c
    [C.ASSETS.delete_directory(f'{C.ART}/Meshes/{k}') for k in NEW['meshes'] if ('meshes' in C.FRESH or k in C.FRESH) and C.ASSETS.does_directory_exist(f'{C.ART}/Meshes/{k}')]
    for name in ('dunes', 'roads_far'): flat(f'V9_{name}', C.mesh(name, shared), (0, 0, 0), (1, 1, 1))
    flat('V9_Sky', C.ASSETS.load_asset('/Engine/BasicShapes/Sphere'), (0, 0, 0), (60000, 60000, 60000), sky())
    for name, rows in NEW['placements'].items(): a, c = C.instances(name, C.mesh(name, shared), rows); a.tags = [TAG]; a.set_folder_path('CampusV9/Ground'); c.set_cull_distances(int(SEEN[name] * .8), SEEN[name]); c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION); c.set_cast_shadow(name != 'scrub_low'); n += len(rows)
    looks = {k: D.decal(k, 'ground' if k == 'patch' else 'details') for k in ('patch', 'crack', 'stain')}
    for kind, x, y, yaw, long, wide, strength in NEW['decals']:
        a = C.ACTORS.spawn_actor_from_class(unreal.DecalActor, unreal.Vector(x * 100, -y * 100, 10), unreal.Rotator(roll=0, pitch=-90, yaw=-(yaw + 90))); d = a.decal; d.set_editor_property('decal_size', unreal.Vector(14, long * 50, wide * 50)); d.set_decal_material(looks[kind]); d.set_decal_color(unreal.LinearColor(1, 1, 1, strength)); a.set_actor_label(f'ground_{kind}'); a.tags = [TAG]; a.set_folder_path('CampusV9/Ground')
    C.LEVELS.save_current_level(); unreal.log(f'V9 ground: {n} plants and stones, {len(NEW["decals"])} marks on the roads')


if __name__ == '__main__': main()

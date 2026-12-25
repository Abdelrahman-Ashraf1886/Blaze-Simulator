"""Step 07: signs, the mosque front and ground decals from make_details.py. Run in the editor after build_campus.py; running it again replaces only its own actors:

    py "<repo>/unreal-renderer/campus_v9/build_details.py"
"""
import importlib, json, sys
from pathlib import Path
import unreal
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE)) if str(HERE) not in sys.path else None
import build_campus as C; importlib.reload(C)
NEW = json.loads((HERE / 'details/details.json').read_text(encoding='utf8')); TAG = 'BlazeCampusV9Details'; C.DOC['meshes'].update(NEW['meshes']); C.DOC['materials']['wood'] = dict(color='5a3a22', roughness=.6, metallic=0)
COLOR = dict(stain=(.035, .03, .026), crack=(.02, .019, .018), drift=(.50, .39, .255), patch=(.055, .052, .05))


def decal(kind, folder='details'):
    path = f'{C.ART}/Materials/M_decal_{kind}'
    if C.ASSETS.does_asset_exist(path): return C.ASSETS.load_asset(path)
    t = unreal.AssetImportTask(); [t.set_editor_property(k, v) for k, v in dict(filename=str(HERE / f'{folder}/decal_{kind}.png'), destination_path=f'{C.ART}/Textures', automated=True, replace_existing=True, save=False).items()]; C.TOOLS.import_asset_tasks([t]); x = C.ASSETS.load_asset(f'{C.ART}/Textures/decal_{kind}'); x.set_editor_property('srgb', False); x.set_editor_property('compression_settings', unreal.TextureCompressionSettings.TC_MASKS); C.ASSETS.save_loaded_asset(x, False)
    m = C.TOOLS.create_asset(f'M_decal_{kind}', f'{C.ART}/Materials', unreal.Material, unreal.MaterialFactoryNew()); m.set_editor_property('blend_mode', unreal.BlendMode.BLEND_TRANSLUCENT); m.set_editor_property('material_domain', unreal.MaterialDomain.MD_DEFERRED_DECAL); P = unreal.MaterialProperty
    def node(cls, y, **v): e = C.SHADER.create_material_expression(m, cls, -600, y); [e.set_editor_property(k, q) for k, q in v.items()]; return e
    pic = node(unreal.MaterialExpressionTextureSample, 0, texture=x, sampler_type=unreal.MaterialSamplerType.SAMPLERTYPE_MASKS); color = node(unreal.MaterialExpressionConstant3Vector, 250, constant=unreal.LinearColor(*COLOR[kind], 1)); own = node(unreal.MaterialExpressionDecalColor, 400); rough = node(unreal.MaterialExpressionConstant, 550, r=.9); mul = C.SHADER.create_material_expression(m, unreal.MaterialExpressionMultiply, -250, 0)
    if not all((C.SHADER.connect_material_expressions(pic, 'R', mul, 'A'), C.SHADER.connect_material_expressions(own, 'A', mul, 'B'), C.SHADER.connect_material_property(mul, '', P.MP_OPACITY), C.SHADER.connect_material_property(color, '', P.MP_BASE_COLOR), C.SHADER.connect_material_property(rough, '', P.MP_ROUGHNESS))): raise RuntimeError(f'decal {kind}: a node is not connected')
    C.SHADER.recompile_material(m); C.ASSETS.save_loaded_asset(m, False); return m


def main():
    [C.ACTORS.destroy_actor(a) for a in C.ACTORS.get_all_level_actors() if TAG in [str(t) for t in a.tags]]; shared = {k: C.material(k, v) for k, v in C.DOC['materials'].items()}; looks = {k: decal(k) for k in COLOR if k != 'patch'}; solid = 0
    for name, rows in NEW['placements'].items():
        sm = C.mesh(name, {**shared, 'glass': C.plain_glass()} if name.startswith('mosque') else shared)
        for x, y, z, yaw, sx, sy, sz in rows:
            a = C.ACTORS.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector(x * 100, -y * 100, z * 100), unreal.Rotator(roll=0, pitch=0, yaw=-yaw)); a.set_actor_scale3d(unreal.Vector(sx, sy, sz)); a.static_mesh_component.set_static_mesh(sm); a.static_mesh_component.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION); a.set_actor_label(name); a.tags = [TAG]; solid += 1
    for kind, x, y, yaw, long, wide, strength in NEW['decals']:      # a decal looks along its own x, so it is tipped to face the ground; its z then points along yaw + 90
        a = C.ACTORS.spawn_actor_from_class(unreal.DecalActor, unreal.Vector(x * 100, -y * 100, 10), unreal.Rotator(roll=0, pitch=-90, yaw=-(yaw + 90))); d = a.decal; d.set_editor_property('decal_size', unreal.Vector(30, long * 50, wide * 50)); d.set_decal_material(looks[kind]); d.set_decal_color(unreal.LinearColor(1, 1, 1, strength)); a.set_actor_label(f'decal_{kind}'); a.tags = [TAG]
    C.LEVELS.save_current_level(); unreal.log(f'V9 details: {solid} parts, {len(NEW["decals"])} decals')


if __name__ == '__main__': main()

"""Build the V9 campus in Unreal 5.9 from layout.json. Run inside the editor (Python Editor Script Plugin on):

    py "<repo>/unreal-renderer/campus_v9/build_campus.py" corner     Engineering front and garden (stage 5)
    py "<repo>/unreal-renderer/campus_v9/build_campus.py" all        the whole campus (stage 7)

Safe to run again: it clears only actors tagged BlazeCampusV9 and reuses imported assets. The V8 level is not touched.
Written without an Unreal editor at hand and not yet run in one.
"""
import json, sys
from pathlib import Path
import unreal

HERE = Path(__file__).resolve().parent; DOC = json.loads((HERE / 'layout.json').read_text(encoding='utf8')); ART = '/Game/Blaze/CampusV9'; TAG = 'BlazeCampusV9'
AREA = sys.argv[1] if len(sys.argv) > 1 else 'corner'; MAP = f'/Game/Blaze/Worlds/CampusV9_{AREA.capitalize()}'
CORNER = (195, 0, 480, 230)     # west, south, east, north in metres: Medicine front, garden, AI, Engineering
ASSETS = unreal.EditorAssetLibrary; TOOLS = unreal.AssetToolsHelpers.get_asset_tools(); SHADER = unreal.MaterialEditingLibrary
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem); LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)


def material(name, spec):
    """One plain opaque material for each name, shared by the whole campus."""
    path = f'{ART}/Materials/M_{name}'
    if ASSETS.does_asset_exist(path): return ASSETS.load_asset(path)
    m = TOOLS.create_asset(f'M_{name}', f'{ART}/Materials', unreal.Material, unreal.MaterialFactoryNew()); leaf = name.startswith('leaf')
    m.set_editor_property('two_sided', leaf or name == 'net')
    texture = HERE / 'textures' / f'{name}.jpg'
    if texture.exists():
        t = unreal.AssetImportTask(); [t.set_editor_property(k, v) for k, v in dict(filename=str(texture), destination_path=f'{ART}/Textures', automated=True, replace_existing=True, save=True).items()]; TOOLS.import_asset_tasks([t])
        e = SHADER.create_material_expression(m, unreal.MaterialExpressionTextureSample, -400, 0); e.set_editor_property('texture', ASSETS.load_asset(f'{ART}/Textures/{name}')); SHADER.connect_material_property(e, 'RGB', unreal.MaterialProperty.MP_BASE_COLOR)
    else:
        c = [int(spec['color'][i:i + 2], 16) / 255 for i in (0, 2, 4)]; c = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in c]
        e = SHADER.create_material_expression(m, unreal.MaterialExpressionConstant3Vector, -400, 0); e.set_editor_property('constant', unreal.LinearColor(*c, 1)); SHADER.connect_material_property(e, '', unreal.MaterialProperty.MP_BASE_COLOR)
    for y, key, prop in ((250, 'roughness', unreal.MaterialProperty.MP_ROUGHNESS), (400, 'metallic', unreal.MaterialProperty.MP_METALLIC)):
        e = SHADER.create_material_expression(m, unreal.MaterialExpressionConstant, -400, y); e.set_editor_property('r', float(spec[key])); SHADER.connect_material_property(e, '', prop)
    m.set_editor_property('used_with_instanced_static_meshes', True); SHADER.recompile_material(m); ASSETS.save_loaded_asset(m); return m


def mesh(name, shared):
    """Import one GLB, check its size and axes against the layout, and give it the shared materials."""
    folder = f'{ART}/Meshes/{name}'; found = lambda: [a for a in (ASSETS.load_asset(p) for p in ASSETS.list_assets(folder, True)) if isinstance(a, unreal.StaticMesh)]
    got = found() if ASSETS.does_directory_exist(folder) else []
    if not got:
        t = unreal.AssetImportTask(); [t.set_editor_property(k, v) for k, v in dict(filename=str(HERE / 'meshes' / f'{name}.glb'), destination_path=folder, automated=True, replace_existing=True, save=False).items()]; TOOLS.import_asset_tasks([t]); got = found()
    if len(got) != 1: raise RuntimeError(f'{name}: expected one static mesh, found {len(got)}')
    sm, want = got[0], DOC['meshes'][name]; box = sm.get_bounding_box(); a, b = want['min'], want['max']
    expect = [a[0], -b[1], a[2], b[0], -a[1], b[2]]; real = [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z]
    worst = max(abs(e * 100 - q) for e, q in zip(expect, real))
    if worst > 2: raise RuntimeError(f'{name}: size or axes differ by {worst:.1f} cm. Expected {[round(e * 100) for e in expect]}, got {[round(q) for q in real]}')
    for i, slot in enumerate(sm.static_materials):
        key = next((k for k in (str(slot.imported_material_slot_name), str(slot.material_slot_name), slot.material_interface.get_name() if slot.material_interface else '') if k in shared), None)
        if key is None: raise RuntimeError(f'{name}: material slot {i} ({slot.material_slot_name}) is not in the layout')
        sm.set_material(i, shared[key])
    ASSETS.save_loaded_asset(sm); return sm


def inside(row): return AREA == 'all' or CORNER[0] <= row[0] <= CORNER[2] and CORNER[1] <= row[1] <= CORNER[3]
def touches(m):  # meshes modelled in place: ground, roofs, unfinished blocks
    return AREA == 'all' or m['min'][0] < CORNER[2] and m['max'][0] > CORNER[0] and m['min'][1] < CORNER[3] and m['max'][1] > CORNER[1]


def instances(name, sm, rows):
    """All copies of a part in one actor, so the editor list stays short and the graphics card draws them together."""
    actor = ACTORS.spawn_actor_from_class(unreal.Actor, unreal.Vector(0, 0, 0)); actor.set_actor_label(f'V9_{name}'); actor.tags = [TAG, DOC['meshes'][name]['label']]; actor.set_folder_path('CampusV9')
    subs = unreal.get_engine_subsystem(unreal.SubobjectDataSubsystem); root = subs.k2_gather_subobject_data_for_instance(actor)[0]
    handle, why = subs.add_new_subobject(unreal.AddNewSubobjectParams(parent_handle=root, new_class=unreal.HierarchicalInstancedStaticMeshComponent))
    c = unreal.SubobjectDataBlueprintFunctionLibrary.get_object(subs.k2_find_subobject_data_from_handle(handle))
    if not c: raise RuntimeError(f'{name}: {why}')
    c.set_editor_property('static_mesh', sm); c.set_editor_property('mobility', unreal.ComponentMobility.STATIC)
    # Blaze: east, north, up in metres. Unreal: x east, y south, z up in centimetres, so yaw changes sign.
    c.add_instances([unreal.Transform(unreal.Vector(x * 100, -y * 100, z * 100), unreal.Rotator(roll=0, pitch=0, yaw=-w), unreal.Vector(a, b, h)) for x, y, z, w, a, b, h in rows], False, True)
    if DOC['meshes'][name]['label'] in ('vegetation', 'furniture', 'pole', 'fence'): c.set_cull_distances(12000, 18000)
    if c.get_instance_count() != len(rows): raise RuntimeError(f'{name}: {c.get_instance_count()} of {len(rows)} placed')


def light():
    def spawn(kind, label, **values):
        a = ACTORS.spawn_actor_from_class(kind, unreal.Vector(0, 0, 3000)); a.set_actor_label(label); a.tags = [TAG]; a.set_folder_path('CampusV9/Light'); c = a.root_component; [c.set_editor_property(k, v) for k, v in values.items()]; return a
    sun = spawn(unreal.DirectionalLight, 'V9_Sun', mobility=unreal.ComponentMobility.MOVABLE, intensity=8.0, light_source_angle=.6, dynamic_shadow_distance_movable_light=15000.0); sun.set_actor_rotation(unreal.Rotator(roll=0, pitch=-32, yaw=-152), False)
    spawn(unreal.SkyAtmosphere, 'V9_Atmosphere'); spawn(unreal.SkyLight, 'V9_SkyLight', mobility=unreal.ComponentMobility.MOVABLE, real_time_capture=True); spawn(unreal.ExponentialHeightFog, 'V9_Haze', fog_density=.004)
    v = ACTORS.spawn_actor_from_class(unreal.PostProcessVolume, unreal.Vector(0, 0, 0)); v.set_actor_label('V9_Look'); v.tags = [TAG]; v.set_editor_property('unbound', True)


def main():
    if ASSETS.does_asset_exist(MAP): LEVELS.load_level(MAP); [ACTORS.destroy_actor(a) for a in ACTORS.get_all_level_actors() if TAG in [str(t) for t in a.tags]]
    elif not LEVELS.new_level(MAP): raise RuntimeError(f'Could not create {MAP}')
    shared = {k: material(k, v) for k, v in DOC['materials'].items()}; jobs = []
    for name, rows in DOC['placements'].items():
        own = [r for r in rows if inside(r)] if name not in DOC['unique'] else rows if touches(DOC['meshes'][name]) else []
        if own: jobs.append((name, own))
    with unreal.ScopedSlowTask(len(jobs), 'Building the V9 campus') as task:
        task.make_dialog(True)
        for name, rows in jobs:
            if task.should_cancel(): raise RuntimeError('Cancelled')
            task.enter_progress_frame(1, name); instances(name, mesh(name, shared), rows)
    light(); LEVELS.save_current_level(); tris = sum(DOC['meshes'][n]['triangles'] * len(r) for n, r in jobs)
    unreal.log(f'V9 {AREA}: {len(jobs)} parts, {sum(len(r) for _, r in jobs)} copies, {tris} triangles shown')


main()

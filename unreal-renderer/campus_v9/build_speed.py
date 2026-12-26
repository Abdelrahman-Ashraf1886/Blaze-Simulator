"""Step 08: simpler shapes far away, and small things that disappear at a distance. Run in the editor after the other build scripts:

    py "<repo>/unreal-renderer/campus_v9/build_speed.py"

Only looks change, never sizes or collision. Safe to run again.
"""
import unreal
ART = '/Game/Blaze/CampusV9'; ASSETS = unreal.EditorAssetLibrary; ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem); STATIC = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem); SKELETAL = unreal.get_editor_subsystem(unreal.SkeletalMeshEditorSubsystem)
# Share of the triangles that stays, and from which share of the screen height on. The first entry is the full mesh.
PLANTS = {'plant_casuarina': ((1, 1), (.6, .08), (.4, .03)), 'plant_fan_palm_tall': ((1, 1), (.6, .08), (.4, .03)), 'plant_fan_palm_low': ((1, 1), (.6, .06), (.4, .02)), 'plant_shrub': ((1, 1), (.6, .05), (.4, .02)), 'cafe_set': ((1, 1), (.4, .06)), 'planter': ((1, 1), (.4, .07))}
# Distance in cm at which parts of this kind fade out. Everything a drone pilot steers by (walls, trees, lights) stays.
FAR = dict(cafe_set=22000, planter=22000, roof_unit=60000, kerb=45000); PEOPLE_FAR = 26000; DECALS_FAR = .004


def main():
    done = []
    for name, steps in PLANTS.items():
        folder = f'{ART}/Meshes/{name}'
        if not ASSETS.does_directory_exist(folder): raise RuntimeError(f'{name} is not imported')
        sm = next(a for a in (ASSETS.load_asset(p) for p in ASSETS.list_assets(folder, True)) if isinstance(a, unreal.StaticMesh)); o = unreal.StaticMeshReductionOptions(); o.set_editor_property('auto_compute_lod_screen_size', False); rows = []
        for share, screen in steps: r = unreal.StaticMeshReductionSettings(); r.set_editor_property('percent_triangles', share); r.set_editor_property('screen_size', screen); rows.append(r)
        o.set_editor_property('reduction_settings', rows)
        if STATIC.set_lods(sm, o) != len(steps): raise RuntimeError(f'{name}: LODs were not made')
        ASSETS.save_loaded_asset(sm, False); done.append((name, [sm.get_num_triangles(i) for i in range(STATIC.get_lod_count(sm))]))
    for n in range(1, 9):
        sk = next(a for a in (ASSETS.load_asset(p) for p in ASSETS.list_assets(f'{ART}/People/student_{n}')) if isinstance(a, unreal.SkeletalMesh))
        if SKELETAL.get_lod_count(sk) < 4 and not SKELETAL.regenerate_lod(sk, 4, False, False): raise RuntimeError(f'student_{n}: LODs were not made')
        ASSETS.save_loaded_asset(sk, False); done.append((sk.get_name(), [SKELETAL.get_num_verts(sk, i) for i in range(SKELETAL.get_lod_count(sk))]))
    counts = dict(parts=0, people=0, decals=0)
    for a in ACTORS.get_all_level_actors():
        tags = [str(t) for t in a.tags]
        if 'BlazeCampusV9' in tags:
            for c in a.get_components_by_class(unreal.InstancedStaticMeshComponent):
                far = FAR.get(c.static_mesh.get_name()) if c.static_mesh else None
                if far: c.set_cull_distances(int(far * .85), far); counts['parts'] += 1
        elif isinstance(a, unreal.SkeletalMeshActor) and 'BlazeCampusV9People' in tags: a.skeletal_mesh_component.set_cull_distance(PEOPLE_FAR); counts['people'] += 1
        elif isinstance(a, unreal.DecalActor) and 'BlazeCampusV9Details' in tags: a.decal.set_fade_screen_size(DECALS_FAR); counts['decals'] += 1
    unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).save_current_level(); unreal.log(f'V9 speed settings: {counts}, {done}')


if __name__ == '__main__': main()

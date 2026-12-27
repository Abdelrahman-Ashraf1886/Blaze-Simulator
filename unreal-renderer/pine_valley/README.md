# Pine Valley

A pine and fir forest between hills for local flights: a meadow to launch from, a trail, a stream and a lake. The flight area is 480 x 480 m. In Blaze choose **Pine Valley** under Setup > World, then **Local view > Unreal · Follow** or **Onboard**.

Everything that grows or lies here comes from photo scans by [Poly Haven](https://polyhaven.com), all CC0: `fir_tree_01`, `pine_tree_01`, `rock_moss_set_01`, `rock_moss_set_02`, `boulder_01`, `dead_tree_trunk`, `dead_tree_trunk_02`, `tree_stump_01`, `tree_stump_02`, `root_cluster_01`, `dry_branches_medium_01`, `bark_debris_01`, `fern_02`, `grass_medium_01`, `grass_medium_02`, `celandine_01`, `dandelion_01`, and the ground from `forest_ground_04`, `forest_leaves_02`, `brown_mud_leaves_01`, `rocky_trail`, `mossy_rock`, `ganges_river_pebbles`. The meadow's moss uses `leafy_grass` from the V9 campus.

## Make it again

1. `python fetch_scans.py` downloads about 2 GB of scans to `D:/BuildTools/polyhaven`, or to the folder in `BLAZE_POLYHAVEN`.
2. `blender -b --factory-startup --python-exit-code 1 -P prepare.py -- props`, and the same with `fir_tree_01` and `pine_tree_01`. One scanned pine has up to 6.8 million triangles. This keeps its scanned wood and puts photographs of its own twigs in place of the needles, with lighter versions for the distance.
3. `python make_valley.py` makes the hills and places everything. It writes `valley.json` and four meshes for Unreal, and `src/domain/pine-valley.json` for the flight physics, from the same numbers.
4. With Unreal closed, run `build_valley.py`, see its first lines. It must end with `PINE VALLEY: PASS`.
5. `python ../campus_v9/package_viewer.py` builds, cooks and packs the viewer.

After step 3 always do 4 and 5: the level carries a tag with the solid shapes and ground heights it was made with, and the viewer closes with exit code 42 if the app has others.

## What the drone can hit

Solid: the ground, trunks, larger rocks, logs, stumps, and the water, on which a drone lands instead of sinking. Not solid: twigs, ferns, grass and small stones. Trunks are upright cylinders and rocks and logs are a few boxes inside their skin, so contact is close to what you see but not exact. Trees outside the flight area are only a backdrop.

The physics has 5,825 solid shapes and a 241 x 241 grid of heights, 2 m apart.

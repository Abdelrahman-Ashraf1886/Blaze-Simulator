# Old Town

A town for local flights: a square to launch from, a park, streets with shops, and people, cars, dogs and cats that move. The flight area is about 280 x 280 m between closed rows of houses. In Blaze choose **Old Town** under Setup > World, then **Local view > Unreal · Follow** or **Onboard**. **Moving traffic** switches everything that moves on or off.

The house fronts, street furniture, tree and surfaces come from photo scans by [Poly Haven](https://polyhaven.com), all CC0. `fetch_scans.py` lists what it downloads; not all of it is used. The grass and the water come from Pine Valley, the people, the birds and the shapes of the cars from the V9 campus. The shop fronts, signs, dog, cat and pigeon are made here, by `prepare.py` and `make_city.py`. Shop names are invented.

## Make it again

1. `python fetch_scans.py` downloads about 620 MB of scans to `D:/BuildTools/polyhaven`, or to the folder in `BLAZE_POLYHAVEN`.
2. `blender -b --factory-startup --python-exit-code 1 -P prepare.py -- kit`, and the same with `props`, `tree` and `animals`.
3. `python make_city.py` lays out the town. It writes `city.json`, some meshes and the signs for Unreal, and `src/domain/old-town.json` for the flight physics, from the same numbers. It stops if something that moves would touch anything solid or anything else that moves.
4. With Unreal closed, run `build_city.py`, see its first lines. It must end with `OLD TOWN: PASS`. Pine Valley and the V9 campus have to be there. If step 3 changed a mesh, put its name in `BLAZE_FRESH`; `far` makes all meshes of step 3 again.
5. `python ../campus_v9/package_viewer.py` builds, cooks and packs the viewer.

After step 3 always do 4 and 5: the level carries a tag with the solid shapes it was made with, and the viewer closes with exit code 42 if the app has others.

## What the drone can hit

Solid: the ground, houses, trunks, lamps, benches, hydrants, crates, planters, the fountain, coffee carts, parked cars, people, and all that moves. Not solid: leaves, awnings, balconies, signs, cornices, the units on the roofs, grass and pigeons. The physics has 1,524 solid shapes and up to 56 moving ones: 22 cars, 29 people, three dogs and two cats.

The physics ground is flat at the height of the pavements. Roads are drawn 10 cm lower, so the viewer lowers cars, and a drone close to a road, by as much.

Cars circle one block each, clockwise, on the right-hand side, so they never cross. Nothing reacts to the drone, and people do not cross streets. People walk with the steps of the V9 students, see [Walking](../campus_v9/README.md#walking). `update_walk.py` brings a new walk into the saved level.

# V9 campus in Unreal 5.9

Everything Unreal needs for stage 5: 127 meshes, the bus side pictures, `layout.json` and two editor scripts. The meshes, sizes and axes are tested outside Unreal. **The two scripts have not been run in Unreal yet.** `build_campus.py` stops with a clear message if a mesh arrives with the wrong size or axes.

## Working rules

- This is a 5.6 project with C++. Work on a branch, upgrade a copy to 5.9, build it, and check that the existing V8 level still opens before anything else.
- Target PC: RTX 3050 Ti laptop with 4 GB of graphics memory, 16 GB of memory. 1080p with upscaling, 30 fps in the editor, 60 fps packaged. Read out frame rate and graphics memory after every step and write them down.
- Finish the corner before the whole campus: Medicine front, garden and Engineering entrance.
- Campus positions, sizes and collision come from the V9 files. Do not move buildings to make a picture look better.
- Use free assets only if their licence allows it, and list the source. No Google Maps imagery as texture.
- Do not merge to `main` until the corner passes and the owner likes the look.

## Steps

1. `git switch -c unreal-5.9-campus`. Upgrade, build, open the V8 level.
2. Turn on Unreal MCP and All Toolsets, and generate the Claude Code config.
3. In the editor console: `py "<repo>/unreal-renderer/campus_v9/build_campus.py" corner`
4. `py "<repo>/unreal-renderer/campus_v9/take_shots.py" 01-first-import`
5. Then one improvement at a time, with a new set of pictures and a frame rate after each:
   `02-light` sun, sky, haze and exposure · `03-materials` 1K stucco, asphalt, paving, sand and grass · `04-planting` grass near the camera, better palms and trees · `05-people` real animated characters · `06-traffic` buses and students on the paths in `src/domain/campus-traffic.json` · `07-details` decals, dirt, signs, mosque front · `08-speed` LODs, culling, texture pool
6. Compare with `04` onward: `Campus_target_look_garden.jpg` and `Campus_target_look_engineering.jpg`, made by `scripts/alamein/world/v9/kit/look.py`.

The corner has about 1,850 copies and 330,000 triangles, the whole campus 5,715 copies and 1.3 million, before grass and characters.

The parked and moving buses share one mesh here, with fixed wheels. Parts with separate wheels and limbs come from `kit/build_kit.py`.

# V9 campus in Unreal 5.9

Everything Unreal needs for stage 5: 127 meshes, the bus side pictures, `layout.json` and two editor scripts. The meshes, sizes and axes are tested outside Unreal. The corner and the whole campus (`all`) have been built and measured in Unreal 5.9. `build_campus.py` stops with a clear message if a mesh arrives with the wrong size or axes.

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

## Build order for the corner

Run in the editor, in this order. Each script replaces only its own actors.

1. `build_campus.py corner`: buildings, ground, light, materials, plants, water
2. `build_people.py 30 move`: 44 students and 4 buses on the paths in `campus-traffic.json`
3. `build_details.py`: signs, mosque front, stains, cracks and sand drifts
4. `build_speed.py`: simpler shapes far away; small things disappear at a distance
5. `check_traffic.py`, then `take_shots.py <name>` and `measure.py <name>`

`make_plants.py`, `make_people.py` and `make_details.py` make the meshes in Blender and are only needed to change them.

Finished materials are reused. After changing one in a script, delete it in the Content Browser before building again. Keep the editor window unminimised while pictures or measurements run.

**The next steps are in [NEXT.md](NEXT.md).**

## Results for the corner

RTX 3050 Ti laptop, 4,096 MB. Lowest and highest of the four views. Memory is for the whole card.

| Step | Editor fps | Memory (MB) |
|---|---|---|
| 01-first-import | 56-58 | 1,075 |
| 02-light | 57 | 1,078 |
| 03-materials | 50-51 | 1,138 |
| 04-planting | 60 | 1,128 |
| 05-people | 59-60 | 2,273 |
| 06-traffic, moving | 52 | 2,332 |
| 07-details, moving | 37-39 | 2,479 |
| 08-speed, moving | 41-42 | 1,104 |

08-speed run as an uncooked game at 1920x1080: 100-107 fps, 684 MB. A packaged build has not been made or measured.
Memory at 05 to 07 was read in a long editor session, 08 in a fresh one, so the drop is not only due to step 08.

## Results for the whole campus

Six views, traffic moving, in the editor. Pictures beside their targets are in `progress/<step>/` (left: Unreal, right: target), made by `python compare.py <step>`.

| Step | Editor fps | Memory (MB) |
|---|---|---|
| 09-whole | 46-54 | 3,278 |
| 10-light, Lumen on (kept) | 48-55 | 3,286 |
| 10-light, Lumen off | 54-56 | 2,505 |

What step 09 found: Nanite had come on with shader model 6 and removed the leaves of distant trees, so `build_campus.py` turns it off for these parts. The courtyard walls of A2 and AI faced into the building and could not be seen. The sun now stands at compass 150 for every picture. Pictures are drawn at 2560x1440 and shrunk, because Unreal does not smooth them otherwise.

Step 10 keeps Lumen: real reflections in the glass and soft bounced light for about a tenth of the speed and 780 MB. Off, windows mirror only the sky. Colours were set by measuring the same spots in picture and target. Sunlit walls, sand, concrete and lawn are within about 10 of 255; sky near the horizon is still some 20 brighter.

The mosque front is a plain design of our own, because there is no photo of the real one. Sign texts are the building uses from V9.

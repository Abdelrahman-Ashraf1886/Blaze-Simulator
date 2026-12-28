# V9 campus in Unreal 5.9

Everything Unreal needs for stage 5: 127 meshes, the bus side pictures, `layout.json` and two editor scripts. The meshes, sizes and axes are tested outside Unreal. The corner and the whole campus (`all`) have been built and measured in Unreal 5.9. `build_campus.py` stops with a clear message if a mesh arrives with the wrong size or axes.

## Flights and SITL

PX4, ArduPilot and local flights run in V9 with its own collision and traffic: choose **AAST New Alamein V9** under Setup > World. The app shows it with its own 3D campus model. To see the same flight in Unreal:

1. Finish `CampusV9_All`, with `build_people.py 30 move`, `build_life.py` and `build_effects.py off`, then `build_night.py`.
2. In the editor: `py "<repo>/unreal-renderer/campus_v9/build_flight.py"`. It makes the levels `/Game/Blaze/Worlds/AlameinV9` and `AlameinV9Night`, tags them with the collision they belong to, tags the 4 buses and 44 students, places the drone's dust, and adds both levels to the cook list. It must end with `V9 flight levels: PASS`.
3. Install the Windows C++ tools (Visual Studio Build Tools with **Desktop development with C++**), with MSVC 14.50, which Unreal 5.9 prefers. The drone's materials in `Content/Blaze/Aircraft` come from `../build_aircraft_materials.py`; without them the viewer shows nothing. Close Unreal and run `python package_viewer.py`. It builds, cooks and packs the viewer with the campus levels into `release/blaze-unreal`.
4. In Blaze choose **Local view > Unreal · Follow**, then day or night, and dust, birds and leaves on or off. Or start SITL with that view chosen.

The viewer moves the buses and students from the flight's own paths and clock, so what you see is what the drone can hit. The students' legs follow the distance they have walked, see [Walking](#walking). Dust under the drone follows its real throttle, height and the floor below. Air conditioners, pipes and other fittings are drawn but not solid. It closes with exit code 42 if the level is missing, carries another collision source, or has no body for a mover.

**Tested without Unreal:** the C++ traffic code against stand-in headers, the shared path code, the tags' digest against the app, and PX4 and ArduCopter flights in the V9 physics. **Tested in Unreal 5.9:** `build_flight.py`, the C++ build, the cook, and local flights by day and by night (`tests/e2e/alamein-v9-unreal.spec.ts`, with `BLAZE_TEST_WINDOWS_ALAMEIN=1`). **Not run yet:** SITL flights in the Unreal view.

Local flight with Unreal · Follow, 4 buses, 44 students and effects on, RTX 3050 Ti laptop, drawn at 960x540 for the app. Pictures are in `progress/16-flight/`.

| Flight | Viewer fps | Slowest 5 % of frames | Pictures per second in Blaze | Memory of the card (MB) |
|---|---|---|---|---|
| Day | 53-54 | under 20 fps | 12.8 | 1,680 |
| Night | 53-55 | under 20 fps | 11.5 | 1,659 |

The first five seconds are left out (48-49 fps). The slow frames come with the preview pictures: the game waits while each is copied from the graphics card. The viewer makes at most 15 a second.

## Working rules

- This is a 5.9 project with C++. After a change to the project, build it and check that the V8 level still opens.
- Target PC: RTX 3050 Ti laptop with 4 GB of graphics memory, 16 GB of memory. 1080p with upscaling, 30 fps in the editor, 60 fps packaged. Read out frame rate and graphics memory after every step and write them down.
- Finish the corner before the whole campus: Medicine front, garden and Engineering entrance.
- Campus positions, sizes and collision come from the V9 files. Do not move buildings to make a picture look better.
- Use free assets only if their licence allows it, and list the source. No Google Maps imagery as texture.

## Steps

1. Build the project and open the V8 level.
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
5. `build_ground.py`: dunes, scrub, far roads, mended asphalt, sky with clouds
6. `build_buildings.py`: rooms behind the glass, air conditioners, pipes, doors, roof clutter
7. `build_life.py`: parked cars, birds (needs `build_people.py 30 move` before it)
8. `build_effects.py off`: dust, sand, leaves, insects, water. Add `on` to see them, see below
9. `build_night.py`: the level `CampusV9_Night`, a copy of the finished day level
10. `build_fly.py`: the drone to fly, its display and its game mode. Needs an empty folder `Content/Blaze/CampusV9/Fly`: close Unreal and delete that folder first
11. `check_traffic.py`, then `take_shots.py <name>` and `measure.py <name>`

`make_plants.py`, `make_people.py` and `make_details.py` make the meshes in Blender and are only needed to change them. For a new walk alone, see [Walking](#walking). After `make_plants.py` run `make_grass.py`: the first one still writes the old, thinner lawn.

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

08-speed run as an uncooked game at 1920x1080: 100-107 fps, 684 MB. The packaged build is measured in step 15.
Memory at 05 to 07 was read in a long editor session, 08 in a fresh one, so the drop is not only due to step 08.

## Results for the whole campus

Six views, traffic moving, in the editor. Pictures beside their targets are in `progress/<step>/` (left: Unreal, right: target), made by `python compare.py <step>`.

| Step | Editor fps | Memory (MB) |
|---|---|---|
| 09-whole | 46-54 | 3,278 |
| 10-light, Lumen on (kept) | 48-55 | 3,286 |
| 10-light, Lumen off | 54-56 | 2,505 |
| 11-effects, off / on | 47-51 / 39-55 | 1,804 / 2,520 |
| 12-ground | 46-47 | 3,185 |
| 13-buildings | 46-47 | 3,192 |
| 14-life, day / night | 52-53 / 58 | 3,078 / 3,089 |
| 15-play | 46-47 | 3,172 |

Packaged game (step 15), whole campus, automatic tour, effects on, window of 1920x1080, 2,300 frames each:

| Run | Average fps | Slowest 5 % of frames | Memory (MB) |
|---|---|---|---|
| Day | 69 | under 59 fps | 1,766 |
| Night | 70 | about 61 fps | 1,764 |
| Day, drawn at the full 1080p | 54 | under 49 fps | 2,010 |

The first two are drawn at a lower resolution and scaled up to 1080p, which is Unreal's own default and what the working rules ask for. One day run straight after packaging gave 59 fps with everything on the processor slower; two later ones gave 69.

What step 09 found: Nanite had come on with shader model 6 and removed the leaves of distant trees, so `build_campus.py` turns it off for these parts. The courtyard walls of A2 and AI faced into the building and could not be seen. The sun now stands at compass 150 for every picture. Pictures are drawn at 2560x1440 and shrunk, because Unreal does not smooth them otherwise.

Step 10 keeps Lumen: real reflections in the glass and soft bounced light for about a tenth of the speed and 780 MB. Off, windows mirror only the sky. Colours were set by measuring the same spots in picture and target. Sunlit walls, sand, concrete and lawn are within about 10 of 255; sky near the horizon is still some 20 brighter.

## Effects (step 11)

`build_effects.py off` makes them and leaves them off, which is how the level is saved: a flight sees none of them in any camera. `build_effects.py on only=none` switches them on, `off only=none` off again. LiDAR and range come from the Blaze simulator, never from Unreal, and the effects have no collision and no shadow.

| Effect | What it does | Clip in `progress/11-effects/` |
|---|---|---|
| NS_BusDust | Follows each bus. Thick on dirt, a thin trail on asphalt, more with speed. Off beyond 160 m | `bus_dirt`, `bus_road` |
| NS_BlownSand | Streaks low over roads, paving and desert, in the same gusts that move the plants | `sand` |
| NS_DroneDust | A ring under a drone, from 3.5 m down, by height and `User.Thrust`. Set `User.Ground` to the ground height in cm. Off beyond 120 m | `drone` (no drone yet, that is step 15) |
| NS_AirDust | Fine dust within 4.5 m of the camera, brightest towards the sun | `motes` |
| NS_Leaves | Leaves from the garden trees. Off beyond 250 m | `leaves` |
| NS_Insects | Around 16 lamps, only when `User.Night` is 1. Off beyond 250 m | `insects` |
| NS_Pool | Rings and sun glints. Off beyond 250 m | `pool` |

Cost: the whole graphics frame grew by 0.2 to 0.5 ms with everything on (`ProfileGPU`, three views, two readings each, editor viewport). No moving bus was near in those views. The frame rate in the table swings more than that, because the laptop runs into its power limit. The memory of the two rows is not comparable: "off" was read straight after a restart.

Clips: `take_clips.py 11-effects day`, then `night`, then `pack_clips.py 11-effects`. The pictures are made by `make_effects.py`.

Unreal 5.9 does two things to look out for. A system made by script starts on the graphics card only after its editor has been open once, so `build_effects.py` opens and closes them (12 s). And `set_auto_activate` does nothing on an actor that is already placed: set the property `auto_activate`.

## Ground and sky (step 12)

`make_ground.py` makes everything in `ground/` from code (about 75 s, outside Unreal), `build_ground.py` places it. No outside pictures are used. V9 is not touched: dunes start 6 m outside the wall and stay clear of every V9 road and building, scrub and stones keep 2.5 m from roads and 4 m from all traffic paths, and none of it has collision. LiDAR in Blaze therefore does not see it.

- `M_Floor` is the material of sand, dirt, asphalt and paving. It reads `ground_map.png` for sand over the road edges, tyre tracks (the buses' own paths, and invented ones outside the wall) and gravel.
- `M_Sky` is Unreal's sky with painted clouds. Real volumetric clouds were not tried: painted ones cost next to nothing.
- Beyond 400 m only buildings and the campus wall cast shadows (far shadow cascade).
- The four pictures are now within 11 of 255 of their targets in average colour.

## Buildings close up (step 13)

- Every window shows a room that shifts as you pass: walls, shelves, boards, desks, some people, some lights on, some blinds. It is all worked out in the glass material (`ROOMS` in `build_campus.py`), without geometry or pictures. Desks and people are flat shapes, so from very close and from the side they look like cut-outs.
- `make_buildings.py` makes the fittings in `fittings/` from code: air conditioners, rain pipes, stone feet, doors, roof units, water tanks, pipe runs, dishes. `build_buildings.py` places them.
- The fittings have no collision and Blaze's LiDAR does not see them. They stand out at most 45 cm from a wall and 1.75 m from a roof, so a drone in Blaze can pass through an air conditioner.
- Air conditioners, tanks and dishes are invented; there is no photo of the real roofs.

## Life and night (step 14)

- Shapes come from `make_life.py`. The buses' wheels turn with the distance driven (973.9 m rolled for 972.5 m on the path of bus 3) and the front ones steer. The bodies have open wheel arches. Paths, headings and collision are unchanged; `check_traffic.py` still finds 0.0 cm.
- The 37 parked cars stand in the V9 places and fit the V9 box: a saloon, a hatchback and an estate, in ten paints. No City Sample cars are used.
- The same eight bodies wear other colours from the ninth student on, and 15 carry a bag. There are still only eight different people.
- 56 birds circle over the mosque, the garden and the AI building. They count as an effect: `build_effects.py on` shows them, and they are off otherwise.
- `CampusV9_Night` has a moon, stars, lit rooms, 108 street lamps, 5 porch lights and 4 on the mosque. The lamps cast no shadows. The garden has no lamps in V9, so it is dark. Buses have bright headlights but throw no light on the road.

## Walking

A planted foot stays where it is, at any speed. `people_walk.py` works out the clip with leg IK: each foot is on the ground for 60 % of the cycle and goes back at one constant speed, from the heel over the flat foot to the toes. Two steps are 1.4 m for a person of 1.75 m and scale with height. `stride_m` in `people/people.json` holds that length.

The viewer sets the pose from the distance, not from time: `phase = TravelM / (Scale * StrideM)`. So the legs stop when the simulation is paused and slow down with it. `build_flight.py` passes the stride as the tag `BlazeStride_1400`, in mm. Animals in Old Town keep `BlazePace_`, the speed of their clip in mm/s, and are driven by distance too. Between walking and standing the poses blend over 0.25 s, and a student turns over 0.4 s while standing. Both come from the path and the simulation time (`Gait` in `BlazeCampusPath.h`). The app's own 3D view uses the same stride (`walkerStep` in `src/domain/alamein-look.ts`).

To change the walk, MPFB is not needed:

1. `blender -b -P make_walk.py`: writes `student_N_walk.fbx`, ties the shoes to the foot bones in `student_N.fbx`, and writes `people.json`
2. `python test_walk.py --blender <blender.exe>`: a planted foot may move less than 3 cm per step at 0.9, 1.3 and 1.5 m/s
3. In the editor, with `CampusV9_All` open: `build_people.py 30 walk`, `check_walk.py`, `check_traffic.py`, `build_night.py`, `build_flight.py`, then `../city_block/update_walk.py`

Short students take more steps per minute than tall ones at the same speed, because their steps are shorter. In the long dresses the trousers show through the cloth at the widest part of a step, as they did with the older clip. There is no cloth simulation.

The viewer loads its world before the game begins, so Unreal does not start the actors in it. `BlazeCampusTraffic.cpp` therefore starts the skeletons' updates itself. Without that people glide on stiff legs, whatever the clip. Beyond 40 m a pose is made 30 times a second, beyond 80 m 15 times.

## Flying around (step 15)

**Without Unreal:** the packed game is in [`play-campus/`](../../play-campus/README.md), made by `python publish_fly.py`. `python package_fly.py` (Unreal closed, about 3 minutes) makes the game in `Saved/FlyGame`, 661 MB, not in Git. Start `Saved/FlyGame/Windows/CampusFly.exe`. `-tour` starts the automatic flight at once.

| Key | |
|---|---|
| W A S D, Space / Ctrl, Q E or mouse, Shift | fly, up / down, turn and look, faster |
| C / N / F | camera on the drone / day or night / dust, birds and leaves |
| T / R / H / Esc | automatic tour / back to the start / hide the help / quit |

- It is for looking around. The drone follows a simple hover model of its own, not Blaze's flight dynamics, and nothing measured with it says anything about a Blaze flight. All keys were tried in the packaged game except E and Shift; the mouse and a gamepad were not tried either.
- The drone stops at the real walls, and the chase camera moves in when something is behind it. The simple shapes Unreal uses by default fill the buildings in, so both look at the exact ones. 47 pieces of scenery that should not be solid (sky, far desert, dunes, signs, buses) were, and no longer are.
- Effects are on here from the start. The saved levels still have them off.
- The package is made from a second project without C++ (`Saved/Fly/CampusFly`), because this laptop has no compiler. It uses the same content.
- `dbghelp.dll` is left out: copying it into the project folder is refused with "Access denied", most likely by the virus scanner. It only helps to write crash reports.
- The lawn was too smooth beside its target. It now has 620 blades per patch and a yellower green.

The mosque front is a plain design of our own, because there is no photo of the real one. Sign texts are the building uses from V9.

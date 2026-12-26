# Next steps for the Unreal campus

The owner looked at the corner from above on 25 December and it was not good enough: half buildings, floating slabs, bare desert, flat light, no effects. The pictures of steps 01 to 08 missed this because they never looked that way. The speed test left a lot of room: 100 fps or more and under 700 MB as a game.

**A step is done only when its pictures stand up beside the ones in `target/` from the same view** (`garden`, `engineering`, `over`, `campus`). Put each new picture and its target side by side, name what is still different, and fix it before going on. `target/` is a Blender preview: match its completeness, colours and light, and go beyond its detail.

Already changed in the scripts, not yet run in Unreal: buildings are never cut by the corner box, trees, lights and walls no longer vanish at 180 m, thinner haze, longer shadows, Lumen light and reflections for this level only, two more views (`over`, `campus`), and roofs of unfinished blocks that no longer flicker.

**Steps 09 to 15 are done.** Results, limits and how to fly are in [README.md](README.md), pictures in `progress/`.

Still different from the targets, on purpose: clouds, rooms behind the glass, a mosque front, roof units and signs, which the targets do not have; roads that run to the horizon; fuller trees; one sun direction for every picture, so shadows in `garden` and `engineering` fall another way.

Open:

- **First: show SITL flights in V9.** Everything outside Unreal is done. Run `build_flight.py`, build and cook the C++ viewer with 5.9, then fly with **Local view > Unreal · Follow**. Steps in [README.md](README.md), "Flights and SITL". Check that the drone, buses and students move, that nobody floats or sinks on roads, and read out the frame rate.
- 60 fps holds with upscaling. Drawn at the full 1080p it is 54.
- The mosque front, air conditioners and roof units are invented; photos of the real ones would settle them.
- Try Shift, E, the mouse and a gamepad by hand.

| Step | Work | Done when |
|---|---|---|
| 09-whole | Delete the imported `frame_bay` mesh so the new one is used. Restart the editor for the new project setting. `build_campus.py all`, then people, details and speed scripts on that level | All 5,715 pieces are there. Nothing floats, is cut or flickers in any of the six views |
| 10-light | Compare Lumen on and off for looks, frame rate and memory. Warm late sun, bright walls, blue sky, soft shade. Keep one sun direction for all pictures | Walls read as warm cream stucco, as in `target/`, not grey-blue |
| 11-effects | Niagara, see below | Each effect shows in a short clip and in a picture |
| 12-ground | Low dunes, gravel, scrub and tyre tracks outside the wall. Road edges, kerb dirt, patched asphalt. Volumetric or painted clouds. Roads run on to the horizon | No flat empty plane in `over` and `campus` |
| 13-buildings | Rooms behind the glass with a parallax material, blinds, air-conditioning units, pipes, roof clutter, door and floor-edge detail | Medicine and Engineering hold up from 10 m away |
| 14-life | Buses with turning wheels (`kit/build_kit.py` has them apart), parked cars, more variety in people, birds, night version with lit windows and lamps | Traffic paths and collision are unchanged |
| 15-play | A drone to fly around with, with a chase and an on-board camera. Packaged build | 60 fps packaged at 1080p, under 3.5 GB of graphics memory |

## Niagara effects

GPU particles where possible, all off beyond a sensible distance, together under 2 ms.

- Dust behind buses on the dirt track, growing with speed, and a thin trail on asphalt
- Sand blown low across roads and the plaza, in gusts, with one wind for the plants too
- Dust pushed out in a ring when the drone is within about 3 m of sandy ground, scaled by thrust
- Fine dust in the air that catches the sun, close to the camera only
- Falling and drifting leaves near the garden trees, insects around the lamps at night
- Ripples and glints on the pool. No fountain: none is known there

Keep effects as an option for flights: they must not change camera, range or LiDAR results unless the user turns them on.

## What to take from City Sample

Take the methods, not the city. Epic recommends 8 GB of graphics memory and 64 GB of RAM for that project; this laptop has 4 and 16.

| Method | Here |
|---|---|
| Kit of repeated parts | In use |
| Lumen | Step 10, at the quality that fits |
| Nanite, Virtual Shadow Maps | Try on a copy of the level and keep only if faster or clearly better |
| World Partition | Only if the whole campus does not fit in memory |
| Mass crowds and traffic | Not needed for 44 students and 4 buses; paths must stay repeatable |
| Niagara | Step 11 |
| Rooms behind windows, wear, varied traffic | Steps 12 to 14 |

One or two vehicles from the free City Sample Vehicles pack may be used as parked cars, at low detail. The pack is licensed for Unreal Engine products only, so keep its files out of Git and note where they came from. Do not use its American buildings: they are not this campus.

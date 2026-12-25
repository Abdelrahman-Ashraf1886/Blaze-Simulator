# Campus kit

44 repeated parts for the V9 campus, in plain Python. Blender is needed only to export and render them.

| File | What it does |
| --- | --- |
| `kit.py` | Geometry, shared materials, pivots, collision shapes and class labels |
| `kit.json` | Size, triangle count, pivots and collision of every part. Rebuilt from `kit.py`, checked by the tests |
| `livery.py` | Draws the three bus side pictures in `textures/`. Needs an Arabic font; Amiri was used (SIL Open Font License) |
| `build_kit.py` | Writes one GLB for each part and renders the contact sheets |
| `campus_kit.py` | Builds the V9 campus from the parts, with the busy traffic running through it |
| `look.py` | Target look: textured materials, sky and grass, rendered in Blender. Not an Unreal picture |
| `export_unreal.py` | Writes the meshes and layout in `unreal-renderer/campus_v9` |
| `test_kit.py` | Tests |

```sh
python3 -B -m unittest test_kit
blender -b --factory-startup --python-exit-code 1 -P build_kit.py -- OUT_DIR
blender -b --factory-startup --python-exit-code 1 -P campus_kit.py -- OUT_DIR --stills 30 --film
```

- **Units.** Metres, z up. Facade parts are one storey of 4.2 m, stand on z = 0 and face -y. Buses, cars and people face +x with their origin on the ground, the same heading as the simulator's movers.
- **Moving parts.** Wheels are separate and turn about their axle. Students are rigid pieces with pivots at hips, knees, shoulders and elbows. `kit.pose()` gives the turns of a walk.
- **Cost.** The campus shows about 1.7 million triangles from about 37,000 stored ones, because parts repeat. The heaviest part has 2,064 triangles.
- **Collision.** Boxes and cylinders, as in the engine. A bus box is the same size as the moving bus. The crown of a palm is a bounding cylinder, although leaves are not solid.

![The medical front and garden built from the kit](../../../../../documentation/alamein/evidence/P13-kit-plaza.jpg)

![The academy coach and the eight students](../../../../../documentation/alamein/evidence/P13-kit-movers.jpg)

## What it is based on

Five photos collected with the V7.1 data: the academy coach and the bus park (Student Affairs, El Alamein), the medical front (Google Maps, Feb 2021), the campus from the pitch (Google Maps, Dec 2022) and the group photo at the doors (School Visits, Nov 2025). They were looked at, not copied into textures.

Estimates: all sizes, the order of windows on each front, which door is the main one on AI, Logistics and the hospital, planting, parked vehicles and the dirt track that carries the bus loop past the eastern works. The coach carries the academy's name and colours. The 50-year emblem, the QS badge and bus operators' names are left out.

Not done yet: tiling textures, LODs, the Engineering interior, the pitch fence and a proper mosque front. These parts are not connected to flights.

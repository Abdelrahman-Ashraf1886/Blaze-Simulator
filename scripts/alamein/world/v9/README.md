# Alamein campus V9, grey model (draft)

![Grey model of the campus from above, from the south and at the hospital](../../../../documentation/alamein/evidence/P13-v9-grey.jpg)

The campus as it stands in the current satellite view: 46 building parts, 30 ground areas and the boundary wall. **Every value is an estimate. Nothing is surveyed.** Use it for layout, training and demos, not for measured claims.

V8 and its pinned collision data stay as they are. V9 is a flight world of its own, **AAST New Alamein V9** under Setup > World, with its own collision and 3D view. Blaze's embedded Unreal viewer still shows V8 only.

| File | Purpose |
| --- | --- |
| `campus_v9.py` | Traced shapes, uses and heights. Writes `campus_v9.json` |
| `campus_v9.json` | Metres east and north of the V8 origin (30.828385 N, 28.880146 E) |
| `colliders.py` | Writes `src/domain/campus-v9-colliders.json`: the 6,018 solid boxes and cylinders of the flight world. Run it again after changing the campus, the kit or `layout.json` |
| `massing.py` | Blender grey model, four renders, `.blend` and `.glb` |
| `test_campus_v9.py` | Valid shapes, inside the wall, plausible area and scale |

```sh
python3 campus_v9.py PATH/TO/V8/Buildings.csv
python3 -B test_campus_v9.py
blender -b --factory-startup --python-exit-code 1 -P massing.py -- OUT_DIR
```

## How the estimates were made

- **Position, about 5 m.** Read by eye from the satellite view. Roofs lean a little in such views, so tall buildings can be off by a few metres more. V8 footprints are kept where they fit.
- **Height, about 15 %.** Two references have countable floors in photos, taken as 4 m each: Engineering with Logistics (ground and five) and the Medicine row (five levels). Other heights follow from shadow length in the same image. The two references disagree by 17 % on the shadow scale, so the mean is used (0.41 m per view pixel).

| Building | Shadow, pixels | Height used, m | V8, m |
| --- | ---: | ---: | ---: |
| Logistics corner (reference) | 67 | 25.2 | 23.4 |
| Medicine row (reference) | 47 | 20.9 | 20.4 to 21.3 |
| Artificial Intelligence | 45 | 18.5 | 18.2 |
| Hospital, S2 | 68 | 26 | 19 |
| S3 | 52.5 | 21.5 | 17 |
| S1 | 39 | 16 | 18 |
| W1 | 33.5 | 13.5 | 13 |
| W2 | 29.5 | 12 | 10 |
| D1 and D2 | 25.5 | 10.5 | 8 |
| E3, north block | 23 | 9.4 | not present |
| E5 | 19.5 | 8 | 1.7 |
| E3 | 17.5 | 7.2 | 1.7 |

## In flight

- The app draws the same meshes as Unreal (`unreal-renderer/campus_v9/meshes` and `layout.json`), without Unreal's materials, grass, people and effects.
- Unfinished blocks are slabs and columns to fly between; gate roofs stand on columns; main doors are recessed. Tree crowns are solid cylinders although leaves are not.
- The ground is flat: roads and plazas are painted on it. Kerbs are solid, 16 cm high; people step over them and buses clear them.
- Traffic can be off, quiet, crossing or busy. `scripts/alamein/scenarios/traffic.py --world v9` makes it for the V9 roads, clear of every tree, lamp and wall. Run it after `colliders.py`. The Unreal campus still plays the V8 paths. The short preset with one coach, campus airflow and the firmware bench exist for V8 only.
- Checked with unit tests, rendered pictures and the real engine: the test quad lands on the mosque, E3 and a slab of W2, and takes off from the launch point. 100 ms of flight takes the engine about 3 ms on a laptop. A flight by hand in the app has not been tried.

The shadow of D4 was not readable, so its V8 height stays. Heights marked "guess" in the JSON have no measurement at all.

- **Uses.** `high` has a map pin or a clear shape, `likely` follows the designer's masterplan render, `unknown` is not known.
- **State.** `built`, `unfinished`, `construction` or `temporary`, as seen from above. The date of the image is not known.

The satellite image (Airbus, CNES / Airbus, Maxar, through Google Maps) was a visual reference. It is not in this repository and must not be used as a texture.

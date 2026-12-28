# Work record: component library

**Batch 1, first drone: finished 2026-12-28.** Everything below is built, connected and tested.

| Part | Contacts | GLB | Body |
| --- | --- | --- | --- |
| Holybro PM02 V3 (`holybro-pm02-v3`) | 10 | 102 kB | New: the catalog model has XT60s cut into the board instead of leads |
| Holybro distribution board 60A (`holybro-pdb-60a`) | 14 | 143 kB | New, measured from Holybro's 3D file |
| Tattu 5200 mAh 4S 35C (`tattu-5200-4s-35c`) | 7 | 81 kB | New: the catalog model has its plugs in side pockets instead of on leads |
| Holybro SiK V3 100 mW (`holybro-sik-v3-100mw`) | 8 | 55 kB | New: the catalog model has its serial socket on the wrong side |

- These four are drawn by one builder, `build/library.py`, from the `drawing` field in their JSON. The library parts use it too.
- `example-pixhawk-quad.connections.json` now has a `cable` kind: the same plug at both ends of a separate cable. `connectorsDiffer` marks two ends that do not plug together. `alsoNeeded` lists what must be bought or soldered, and `warnings[].level` is `info`, `warning` or `danger`.
- **Power limit:** four motors can draw 60 A, but the PM02 V3's soldered XT60 lead is rated for 30 A continuous. See the warning `power-lead-rating`.
- **Distribution board:** the 60 A rating is in the product's name only. No Holybro page that could be opened states it.
- **Servo rail:** `MAIN_SERVO_VDD` stays empty. Nothing powers it, and battery voltage must never go there.
- `pictures/example-pixhawk-quad-parts.jpg` shows all parts at the same scale (`build/example_picture.py`).

**Batch 3, ESCs and motors: finished 2026-12-28** (done before batch 2). 43 new models in `library/` cover 60 more parts.

- The list of all 194 parts is `library-parts.json`: part id, model file, size source, or the reason there is no model. Motors that differ only in winding share a model.
- **Motors (20 models):** sizes, bolt circles, shafts and wires come from T-Motor's drawings and tables. Each has three phase wires as contacts. The wires are drawn short; `cable.length` holds the stated length.
- **ESCs (23 models):** 4-in-1 boards have their signal contacts, motor pads and battery pads named. Cased ESCs have short wire ends as contacts.
- **Left without a model:** Ripper 1404, Tekko32 F4 4in1 60A and Mini 50A (sizes only on Holybro's shop, which refuses automated reading), T-Motor V45A V2 (its page no longer opens).
- **Check before wiring:** the signal sockets of 4-in-1 boards differ in order between makers. Always read the order from the part's JSON, never copy it from another board.
- The BEC wires of AT 75A, AT 115A and Platinum 25A give out 5 to 7.4 V. They must not be joined to another supply.
- Tests: `tests/unit/board-library.test.ts`, 217 of 217 passed. Size: 3.9 MB for 43 GLBs, 23 to 136 kB each.

**Batch 2, Pixhawk family, 2026-12-28.** The models use the local research JSON. The faces, recesses and connector housings are simplified. The Rev 3 module is shared by Pixhawk 5X and Pixhawk 6X Rev 3. The Jetson render uses the bare carrier dimensions and a schematic socket layout. The RPi render uses the dimensions without the fan and flight controller.

| Part | Contacts | Unverified positions |
| --- | ---: | ---: |
| Pixhawk 5X / 6X Rev 3 | 0 | 0 |
| Pixhawk 6X Rev 8 | 0 | 0 |
| Pixhawk 6X Pro | 0 | 0 |
| Pixhawk 6X-RT, research JSON only | 0 | 0 |
| Pixhawk 6C Mini, current Model A | 103 | 67 |
| Pixhawk 4 | 114 | 114 |
| Standard Baseboard V1 | 169 | 169 |
| Standard Baseboard V2A | 166 | 166 |
| Mini Baseboard | 94 | 94 |
| Jetson Baseboard | 225 | 225 |
| RPi CM4/5 Baseboard | 195 | 195 |

- The 6X-RT height is unknown. The two candidate 6X heights are in the JSON, and the manifest records why there is no GLB.
- The modules have zero wireable contacts. The two underside bus housings are schematic. Their pin assignments are absent from the research. Use the listed carrier boards for the wiring tables.
- The Pixhawk 4 pin-1 side and the applicable carrier POWER socket pin-1 sides are unverified. Check the actual socket before wiring. The JSON retains the measured axes and flags candidate orientation, drawing-aid heights and schematic placement per contact. No missing contact position met all requirements for a pitch-derived placement.
- The 6C Mini has 36 complete front contact positions. The other ports are shown on the top as drawing aids, with the documented side retained in the connector notes. The Jetson has no sourced socket coordinates. The RPi has candidate XY positions only for its power sockets.
- Run `python -B src/three/boards/build/pixhawk_library.py` to prepare the JSON and update the manifest. Pass the printed IDs after `-- library` to Blender with `build/library.py`. The three standalone carriers are listed under `carrierBoards` in the manifest.

Validation passed for all three board unit suites (360 tests), typecheck and ESLint on src and tests. Blender produced 10 GLBs and 23 pictures. The largest GLB is 337,160 bytes and has 5,016 triangles. The unit tests check contact marker alignment within 0.01 mm.

## Batch 2 completion

The Pixhawk update rebuilds 10 models with rounded, bevelled enclosures, lid
seams, recessed fasteners at documented holes, and shrouded underside buses.
The 6C Mini front sockets sit on shelves in the case. The mini and RPi carrier
outlines use the documented module screw rows. The Jetson carrier shows a bare
PCB. The 1,066 Pixhawk contact records retain their signals, order, positions
and verification flags.

The remaining research produced 38 models with 1,218 contacts across flight
controllers and Pix32 carriers, power modules and distribution boards, GPS and
compass units, radios, the RP3 V2 receiver, optical-flow sensors, the VL53L1X
rangefinder and Remote ID. The manifest now links 114 catalog entries to models
and lists 98 distinct models including standalone carriers. PM02 V3, PDB 60A
and the 100 mW SiK V3 still point to their existing assets.

- Seven flight controller or carrier models and PX4FLOW use a drawing-only
  height where the research height is null. The number used for display is in
  `modelBasis.drawingHeightMm`.
- Yellow marks the 1,098 new contacts with a missing coordinate or unverified
  placement. Each marker retains the available measured axes. The GPS V2
  drawing shows both documented plug alternatives for comparison. PM08-CAN
  shows the tinned lead option.
- The Pixhawk 6X-RT remains unmodelled because its possible heights refer to
  different 6X revisions and the dimensions are unconfirmed for the RT. The
  old Pix32 v5 standard carrier has a documented footprint but no corresponding
  contact table.
- Run `python -B src/three/boards/build/researched_library.py` to prepare the
  new JSON files. Pass the printed IDs to Blender after `-- library` using
  `build/library.py`. Run the preparation script again with `--register`
  once the GLBs are exported. Both steps accept an optional list of research
  part IDs for a partial rebuild.
- The largest new GLB is 224,348 bytes and the most detailed has 6,476
  triangles. The three board unit suites pass all 650 tests. Typecheck and
  ESLint on src and tests pass.

## Propellers, batteries and cameras

Built 15 propellers, 12 battery packs and 34 camera models covering 44
camera entries. The existing Tattu 5200 mAh 4S model covers the thirteenth
battery. The manifest lists the representative for each shared camera body
and links the dated evidence. Raspberry Pi Camera Module 3 and Module 3
Wide have different published outer depths, so each has its own model.

- The propellers show the stated sweep diameter and pitch-derived twist.
  The three MF models are extended and show their blade hinges. The drawn
  direction is CCW from above. The APC reverse MRP parts are sold separately.
  The T-Motor pages supplied the five MS and MF diameter and pitch pairs,
  the HEP-L measured diameters and centre bores, and confirmation of the
  nominal sizes. APC supplied the MR hub diameters and thicknesses. The
  inconsistent measured-diameter units on the two MS listings make the
  nominal 15 and 17 inch dimensions the reproducible choice.
- Gens ace and Tattu supplied the six pack envelopes missing from the seed,
  the main connector variants, and balance plug and lead details. The R-Line
  drawing represents the ST stick version. The 25,000 mAh pack uses the full
  197 × 76.5 × 117.2 mm dimension line. The 33,000 mAh pack uses the full
  212 × 91.5 × 117.2 mm line. The Neo Compact uses the dimensions repeated
  in the current product specification. The 4S 10,000 mAh pack
  has bare discharge ends. Yellow indicates unverified contact positions.
  A stated cell count does not establish the order of balance contacts.
- Stereolabs, Luxonis, RealSense, SIYI, RunCam and Raspberry Pi supplied
  camera envelopes, stereo baselines, optics counts or physical connectors.
  The published RealSense sync and Micro-B tables and Luxonis M8 AUX tables
  are recorded with schematic placement. USB-C, Ethernet and CSI are drawn
  as housings without individual contacts. Three gimbal axes are reduced
  to the base, arm and camera in a fixed pose. The A2 mini is single-axis.
- Four camera entries lack a reliable complete outer size. The original
  OAK-D, OAK-D W PoE and OAK ToF have no readable matching enclosure
  dimensions. Arducam gives a board footprint and holder height for the
  IMX296, with no complete depth for the supplied M12 lens.

Run Blender with `--background --python-exit-code 1 --python
src/three/boards/build/catalog_library.py -- propeller`. Substitute
`battery` or `camera` for the other categories and optionally append model IDs.
The builder stages each part and checks the GLB budgets and renders
before publishing its assets and manifest entries.

All 122 new renders were reviewed. The largest GLB is 110,372 bytes
and has 3,055 triangles, the maximum in this batch. The three board
unit suites pass all 1,078 tests. ESLint passed on the extended suite
and the three Python builders compile. The manifest also links the
existing FrSky X4R-SB asset to its matching seed entry.

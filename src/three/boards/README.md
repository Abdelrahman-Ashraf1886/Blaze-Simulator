# Boards for the 3D wiring page

Models for three boards, and how their pin data in `src/domain/boards` was made. The 3D wiring page uses both.

| Board | Contacts | Triangles | GLB |
| --- | --- | --- | --- |
| Arduino UNO R3 (A000066) | 54 | 9,454 | 577 kB |
| Holybro Pixhawk 6C, aluminium case | 114 | 8,786 | 564 kB |
| ESP32-DevKitC V4 with ESP32-WROOM-32E | 43 | 7,472 | 563 kB |

For each board:

- `../../domain/boards/<board>.json`: the pin data. This is the master copy; edit it by hand.
- `build/<board>.py`: builds the model from the JSON. `build/common.py` holds the shared parts.
- `<board>.glb`: the model.
- `pictures/`: renders for checking by eye.

These boards are kept out of `../catalog` because its rules forbid text on models and require Sculta sources and a physics file. These models need printed labels and carry no mass or physics.

## Axes and units

- **JSON:** millimetres, right-handed, Z up. The origin is the centre of the board's stated size (`size.mm`). For the Pixhawk that is the case, as in the catalog model.
- **GLB:** metres, +Y up, as glTF requires. JSON `(x, y, z)` is GLB `(x, z, -y) / 1000`. Rotate the scene by `UP_ROTATION.y` (`../model-units.ts`) to get the app's Z-up frame. **Do not re-centre it on its bounding box** (`placeModel` does this), or the markers will no longer match the JSON.
- **+X:** away from the USB port on the Uno, forward on the Pixhawk, towards the antenna on the ESP32.

## Using the data

- Each contact has one empty node in the GLB, named after its `id` (`D13`, `TELEM1_TX`, `GPIO21`). It sits where a wire attaches. `wireDirection` on the connector points out of the socket.
- Each connector is one node, `connector:<id>`. The rest is `board` and `components`. three.js removes the colon on loading, so look for `connector<id>`; the original name stays in `userData.name`. Contact names load unchanged.
- `sources` names the page behind each value, listed under the board's own `sources`. `null` means there is no source; `notVerified` then says so, unless the value itself is empty.
- `printedLabel` is `null` when nothing is printed beside that contact. The Pixhawk prints socket names only.
- Pixhawk ESC signal wires go to `MAIN_1` to `MAIN_8` (socket `I/O PWM OUT`). `AUX_1` to `AUX_8` are on `FMU PWM OUT`.

## Connectable parts

These use the same axes, units, marker names and `notVerified` rules as the boards. `kind` says what the part is, and `modelBasis` says whether the catalog model was reused.

| Part | Contacts | Triangles | GLB | Body |
| --- | --- | --- | --- | --- |
| Holybro M10 GPS (`holybro-m10-gps`), V2 with 10-contact plug | 10 | 8,594 | 279 kB | Catalog `m10gps`, unchanged, plus cable and plug |
| Holybro Tekko32 F4 45A ESC (`holybro-tekko32-f4-45a`) | 8 | 2,108 | 122 kB | New: the catalog `tekko45a` shows a signal socket and side-by-side battery pads, but the real board has three solder pads between two corner battery pads |
| T-Motor MN3110 KV470 (`tmotor-mn3110-kv470`) | 3 | 16,356 | 561 kB | Catalog `mn3110`, unchanged, plus shaft ends and wires |
| FrSky X4R-SB receiver (`frsky-x4r-sb`) | 16 | 952 | 75 kB | New: the catalog has no receiver |

- **Cables are drawn short.** `cable` gives the real length, the drawn length and where the cable leaves the part.
- **GPS plug markers sit on the mating face**, not at the wire end. `matingDirection` points into the socket and `latchDirection` towards the latch.
- **The receiver is an example.** PX4 names the X4R-SB as a recommended receiver, and FrSky's manual gives its pin labels, size and voltage. It uses the Pixhawk's `RC` socket (PPM/SBUS RC).
- Rebuild a part by running its script in `build/`. A changed catalog body reaches the part only after a rebuild.

## Standard connections

`example-pixhawk-quad.connections.json` lists the first example, contact to contact. `kind` is `plug` when a connector goes straight into a socket, and `wires` otherwise.

| From | To |
| --- | --- |
| GPS plug | `GPS1`, all ten contacts; `seatedPose` places the plug in the socket |
| `MAIN_1` | ESC and motor 1, front right, counter-clockwise |
| `MAIN_2` | ESC and motor 2, rear left, counter-clockwise |
| `MAIN_3` | ESC and motor 3, front left, clockwise |
| `MAIN_4` | ESC and motor 4, rear right, clockwise |
| `MAIN_GND` | `GND` on all four ESCs |
| Receiver S.BUS, + and - | `RC_SIGNAL`, `RC_5V`, `RC_GND` |

The motor order agrees with PX4 airframe 4001, ArduPilot's motor table, Holybro's wiring diagram and `quadChannels` in the app. Motor wires are marked `interchangeable`: any order works, and swapping two reverses the motor. `leftOut` lists what is not connected yet, mainly power.

`npx vitest run tests/unit/board-parts.test.ts` checks the parts like the boards. It also checks that both ends of every connection exist, that outputs meet inputs, that the plug and socket match in type, count and position, and that `MAIN_1` to `MAIN_4` reach the right corners.

## Rebuilding and testing

Blender 5.3.1, from the repository root:

```
blender --background --factory-startup --python-exit-code 1 --python src/three/boards/build/arduino_uno_r3.py
```

After `--` you can add `--no-render`, `--no-export` or view names (`top`, `angle`, and `left` for the Pixhawk).

`npx vitest run tests/unit/board-models.test.ts` checks that every contact has exactly one marker within **0.01 mm** of its JSON position, that names are unique, that contacts lie inside their connector and board, that connectors are drawn within 0.05 mm of their stated bounds, that values have sources, and that each file is under 2 MB and 50,000 triangles.

## Flight software

| | PX4 | ArduPilot | Betaflight | INAV | Arduino sketch |
| --- | --- | --- | --- | --- | --- |
| Uno R3 | no | no | no | no | **yes** |
| Pixhawk 6C | **yes** | **yes** | no | no | no |
| ESP32-DevKitC V4 | not verified | not verified | not verified | no | **yes** |

Most "no" entries mean the project's own board list or source folder does not contain the board. The reason and link are in each JSON file. ArduPilot's own ESP32 readme says a generic "esp32 dev board" with a separate sensor board is supported, but does not name this one.

## Sources and licences

Read on 2026-12-27. The full list, with links, is in each JSON file. No maker CAD, photo, drawing or logo is stored here; only measurements were taken.

| Board | Maker's files | Licence | Use |
| --- | --- | --- | --- |
| Uno R3 | Eagle CAD (`UNO-TH_Rev3e.brd`), pinout PDF | CC BY-SA 4.0, by Arduino | Pin and part positions, net names, pin functions |
| Pixhawk 6C | Case CAD (STEP), dimension drawing, pin tables | None stated | Socket positions measured; files not copied |
| ESP32-DevKitC V4 | Dimensions drawing, PCB layout, schematic, user guide | None stated | Positions read; files not copied |
| GPS, ESC, motor, receiver | Drawings, photos and manuals (read 2026-12-28) | None stated | Sizes and pin labels read; files not copied |

Printed text uses DejaVu Sans Mono, which ships with Blender. It is stored only as pixels.

## Not verified

**Uno R3**
- Heights of the USB port, power jack, male headers and chips (estimated from photos), and the finished board thickness.
- That the jack's centre pin is positive. The CAD gives the supply net on jack pad 2 only.
- Voltages of RESET, AREF, the USB data lines and the JP2 pads.

**Pixhawk 6C**
- Contact order in the two side debug sockets. It is worked out from the JST drawing; Holybro does not show it.
- Contact 6 of FMU Debug: Holybro says `SPI6_SCK_EXTERNAL1`, PX4 says `SWO`. The JSON follows Holybro.
- Individual USB-C contacts. Holybro publishes none, so the port has one marker.
- That the DSM socket follows Holybro's general "contact 1 on the right" rule. It faces the other way from the rest.
- TELEM3 and I2C differ on early serial numbers; see the contact notes.
- The PWM signal can be changed to 5 V by soldering on some revisions; the JSON gives the standard 3.3 V.

**ESP32-DevKitC V4**
- Board thickness, header pin length, and the heights of the USB port and small parts.
- Which end of the USB port is contact 1 (taken from the track widths), and the USB data voltage.

**Parts and connections**
- Receiver: which row of pins, upper or lower, carries S.BUS. FrSky's drawing does not show it. **Read the label on the real receiver.**
- RC cable: Holybro's table names contact 1 as 5 V but puts the red wire on contact 4, marked not connected. Its wiring diagram shows red on contact 1, and the JSON follows that. Check the cable with a meter.
- ESC: that it accepts the 3.3 V signal, what its `TX` pad sends, which supplied wire goes where, and the board thickness. Pad positions are measured from the maker's photo, to about 0.2 mm.
- GPS: signal voltages, wire colours other than red on contact 1, and the exact plug part.
- GPS V2 has no safety switch or buzzer; contacts 6 to 9 are empty. How to set up PX4 or ArduPilot without the switch is not covered.
- Motor: how the wires end (bare or bullet plugs), their outside diameter and exact exit height.
- Receiver: signal voltages, Smart Port socket type and spacing, case length and inner heights.

Small resistors, capacitors and their exact shapes are for looks only.


## Component library in the app

`library-parts.json` records which component IDs share each model. The runtime lookup in `library-models.ts` carries only those IDs and asset names. The model unit tests compare the lookup with the manifest and load every listed GLB.

The bench uses these GLBs. Workshop and built-in Flight use them when the existing catalog renderer has no matching model. Model chunks and new bench contact data load on demand. The existing wiring rules still use the original first-drone and microcontroller pin tables. The library transforms preserve the authored origins. Models authored at the mounting face are placed at the bottom of the stated envelope, cameras turn from local ?Y to +X, and CW propellers mirror about the hub.

New bench contact mappings live in `../../features/electrical/library-contacts.ts`. They keep the original saved contact IDs and map a port only when every conductor has a known physical match. On a 4-in-1 ESC with multiple signal grounds, the throttle port retains its generic contacts unless a ground is uniquely identified. The bench uses generic contacts for ambiguous power outputs, battery leads with unconfirmed polarity, and flight-controller ports where the library lacks the matching interface definition.

The first-drone M10 keeps its saved contact IDs and uses the ten-contact plug in the shared M9N/M10 V2 drawing. The six-contact alternative is visible for reference. No automatic match is made for components that do not specify which plug they use.

The generated battery packs keep generic power contacts because their main lead polarity is unconfirmed. The newer flight controllers keep generic contacts because their library entries omit the port definitions needed to select sockets and PWM banks. The bench also keeps generic contacts for unresolved power-module outputs and peripherals with unspecified or alternative sockets.

ESC throttle ports stay generic on Kotleta20 (CAN), F55A PRO III (two signal-ground markers), and the FLAME 60A HV, FLAME 80A HV V2, FLAME 100A 6S, AT 75A, AT 115A, Air 40A and FPV F35A models (unconfirmed signal contacts). A throttle fallback does not prevent an independently identified battery or motor port from matching.

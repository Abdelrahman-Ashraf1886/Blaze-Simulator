# New Alamein in Unreal Engine 5.9

Export an Alamein flight model through Blaze. Pass that model to the renderer with `-BlazeModel=<path>`. The raw `alamein-colliders.json` is input to the model exporter, not a flight model.

## Check the collision revision before import

Run from the repository root with Python 3.12. The first command writes a new manifest. The second reconstructs it from the repository and compares the obstacle geometry in a desktop flight model. Omit `--flight-model` to check a manifest alone. The tests exercise the desktop TypeScript conversion if Node and the project dependencies are installed.

```sh
python3 -B scripts/alamein/unreal/world_manifest.py create ../campus-registered.json --registered
python3 -B scripts/alamein/unreal/world_manifest.py check ../campus-registered.json --registered --flight-model ../alamein-flight.json
python3 -B -Werror -m unittest discover -s scripts/alamein/unreal -v
```

Use `--registered` for the active desktop model. Omitting it on both commands reproduces the archived V8 table, including its thicker exhibit wing. The [wing registration](../../../src/domain/alamein-registration.json) replaces row 448 and its entity ID at runtime. Old levels and exports must be regenerated for the current viewer. Follow the [Windows qualification procedure](../../../documentation/alamein/ue-qualification.md) to test a cooked level.

This is an offline P09 check. The tool compares the world ID, flat-ground presence and all 1,240 obstacle IDs, centres, shapes, dimensions and XYZW quaternions. It compares box half-extents to half the source dimensions and accepts either equivalent quaternion sign. The numeric allowance of 1e-9 covers differences in arithmetic between Python and JavaScript. It does not measure visual alignment, ground material, physical survey error or flight dynamics. A negative test moves the Engineering roof up by 3 cm and expects `alm-B1_Interior-415 center mismatch`.

| Field | Meaning in the V8 collision preview |
| --- | --- |
| `asset_id` | Shared local primitive geometry. There are 307 unique shapes. |
| `collider_id` | Shape plus centre pivot and yaw. Moving or resizing a proxy changes this ID. |
| `entity_id` | World and collider identity. This is a collision proxy ID pending authored mesh registration. |
| `legacy_to_entity` | Translation from the generated V8 names. The app exports entity IDs. `check` accepts models with either form. |
| `colliders_hash` | Digest of the ordered collider identities, independent of source order or legacy renumbering. |
| `world_hash` | Also includes the classifications, zones, coordinate mapping, origin, revisions and shared shapes. The migration table is checked separately. |

The manifest records local east, north and up in metres. Unreal uses centimetres with a single Y reflection and reversed yaw. The geographic origin is estimated. Survey altitude, authored asset hash and material revision are unknown and left null. Do not use this manifest as proof that a cooked package matches an authored scene. The final asset registry remains open.

## Stable runtime IDs

`src/domain/alamein-entity-ids.json` lists the entity ID of each row in `alamein-colliders.json`. The app uses the registered list as the obstacle IDs in flight models and Rapier contacts, and keeps the V8 name for display. Moving or resizing a collider changes its ID. Keep the archived table and its IDs unchanged during registration work. To reproduce its ID list for comparison use a new file.

```sh
python3 -B scripts/alamein/unreal/world_manifest.py ids ../campus-v8-ids.json
```

## Check the viewer protocol without Unreal

[PROTOCOL.md](../../../unreal-renderer/PROTOCOL.md) describes the handshake. Its decisions live in `BlazeControlCore.h`, which uses only the C++ standard library. The unittest command above compiles and tests it if a C++ compiler is installed. The Unreal socket and JSON code in `BlazeControlClient.cpp` needs a real Unreal 5.6 build.

## Launch the viewer

Follow [Build the AAST New Alamein campus](../../../unreal-renderer/README.md#build-the-aast-new-alamein-campus) to export the Blender meshes, generate the Unreal level and cook it with the viewer. The desktop requests the authored map for local and managed SITL flights. An older authoring kit needs the same source marker and separate coach registration before its level can work with this viewer.

The package `/Game/Blaze/Worlds/Alamein` is in the cook list. A missing package, wrong source revision or unsupported viewer produces an error, with no poses sent by the local desktop. The active lightweight view is labelled in the flight viewport. For contact debugging in a manually launched Unreal viewer only, set `visualization.authoredWorld` to `false` on a static model copy. This draws the 1,075 boxes and 165 cylinders instead of loading the level. Keep the normal export for flights. Compare the door, angled walls and aircraft wing at the same pose in each view. Rust/Rapier owns the contact geometry in both modes.

# New Alamein in Unreal Engine 5.6

Export an Alamein flight model through Blaze. Pass that model to the renderer with `-BlazeModel=<path>`. The raw `alamein-colliders.json` is input to the model exporter, not a flight model.

## Check the collision revision before import

Run from the repository root with Python 3.12. The first command writes a new manifest. The second reconstructs it from the repository and compares the obstacle geometry in a desktop flight model. Omit `--flight-model` to check a manifest alone. The tests exercise the desktop TypeScript conversion if Node and the project dependencies are installed.

```sh
python3 -B scripts/alamein/unreal/world_manifest.py create ../campus-v8.json
python3 -B scripts/alamein/unreal/world_manifest.py check ../campus-v8.json --flight-model ../alamein-flight.json
python3 -B -Werror -m unittest discover -s scripts/alamein/unreal -v
```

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

`src/domain/alamein-entity-ids.json` lists the entity ID of each row in `alamein-colliders.json`. The app uses it as the obstacle ID in flight models and Rapier contacts, and keeps the V8 name for display. Moving or resizing a collider changes its ID. After changing the collider file, delete the list and generate it again. A test fails if the two differ.

```sh
python3 -B scripts/alamein/unreal/world_manifest.py ids src/domain/alamein-entity-ids.json
```

## Check the viewer protocol without Unreal

[PROTOCOL.md](../../../unreal-renderer/PROTOCOL.md) describes the handshake. Its decisions live in `BlazeControlCore.h`, which uses only the C++ standard library. The unittest command above compiles and tests it if a C++ compiler is installed. The Unreal socket and JSON code in `BlazeControlClient.cpp` needs a real Unreal 5.6 build.

## Launch the viewer

- **Geometry preview.** With no campus package, the renderer uses the existing procedural world path. The V8 export contains 1,075 boxes and 165 cylinders. The campus-only limit is 2,048 obstacles. A 1,600 m square plane has its top at the local zero height. The exporter converts each yaw to an XYZW quaternion. The renderer reflects Y and converts metres to centimetres once. The preview illustrates collision geometry. It lacks authored glass, foliage, signage and interior lighting.
- **Authored scene.** For the optional V8 authoring kit, keep `BlazeAlamein/Unreal/build_alamein.py` beside its geometry, textures, JSON manifests and `axis_fit.py`. From the extracted kit, run `python Checks/verify.py`. Use a clean authoring copy of the built Unreal project with the Python Editor Script Plugin and Editor Scripting Utilities enabled. Import the pilot scene first and inspect the seven ENG cameras. For the full import, unset `BLAZE_ALAMEIN_PILOT` and run the commandlet again.

```powershell
$env:BLAZE_ALAMEIN_PILOT = '1'
& $ue $project -run=pythonscript "-script=$kit\Unreal\build_alamein.py" -unattended -stdout -AllowCommandletRendering
# Review /Game/Blaze/Worlds/AlameinPilot in the editor before continuing.
Remove-Item Env:BLAZE_ALAMEIN_PILOT
& $ue $project -run=pythonscript "-script=$kit\Unreal\build_alamein.py" -unattended -stdout -AllowCommandletRendering
```

Set `$ue` to UnrealEditor-Cmd.exe, `$project` to the absolute path of BlazeUnreal.uproject and `$kit` to the extracted BlazeAlamein folder. Skip the kit's legacy source patch generator for this integration. The importer can reuse old assets, so verify the correct revision and collider alignment.

The authored path requires `visualization.authoredWorld=true` and an available `/Game/Blaze/Worlds/Alamein` package. Include the full level in your local cook when packaging it. The default cook list is unchanged. Check the runtime log for the actual loaded level. Missing packages fall back to geometry. A present package that fails to stream stays a visible error. Test both paths using the same vehicle, pose and export. Inspect the door, angled walls and aircraft wing in each. Rust/Rapier owns contacts in either mode.

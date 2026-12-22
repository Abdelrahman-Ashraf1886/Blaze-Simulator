# Blaze UAV Unreal renderer

This Unreal Engine 5.6 C++ project displays a live Blaze flight in **Warehouse**, **Forest**, and **City streets**. Rust and Rapier own vehicle motion and collision. The viewer reconstructs each preset's floor, obstacles, and markings from the same model used by the physics bridge. For current Blaze projects the renderer receives the placed Workshop meshes and transforms, base-color textures, roughness, metalness and opacity. Standalone exports produced by older versions can still use the motor-position preview. The viewport still uses Unreal lighting and does not animate the exported rotor meshes. A configured Blaze camera supplies the sensor mount and vertical field of view. Other projects get a forward-facing mount.

## Open from Flight Simulator on Windows

Windows builds bundle the cooked Unreal package under resources/worlds. Flight Simulator starts the offscreen renderer for the selected preset or local project environment and displays its frames in the flight viewport. Managed ArduCopter SITL uses the same embedded view for supported presets. Enable **Record SITL RGB and depth** before starting SITL to record sensor data.

Forest ships a cell-centred heightfield with the same north-first samples and southwest-to-northeast triangulation in Rapier and Unreal. The renderer also displays the exported convex obstacle hulls. Rapier computes contacts and range queries from the simulation geometry. Visual details such as shelves and windows are drawn in Unreal around the exported obstacle transforms.

Warehouse concrete, City streets asphalt, and Forest soil are tiled materials with base color, normal and roughness maps. The source textures are CC0 from Poly Haven. The 1K JPG files are the inputs to import_surfaces.py. The authored Unreal materials and imported textures live under Content/Blaze/Surfaces and are included during cooking.

- [Concrete Floor 01](https://polyhaven.com/a/concrete_floor_01)
- [Asphalt Track](https://polyhaven.com/a/asphalt_track)
- [Forest Ground 04](https://polyhaven.com/a/forest_ground_04)

The app checks that the viewer loaded the same collision model before it sends poses, and repeats the check after a reconnection. See [PROTOCOL.md](PROTOCOL.md). Rebuild the packaged renderer together with the app, since an older renderer receives no poses. A SITL session's viewer gets the same check, and itself ignores the bridge's poses until it passes. A viewer launched by hand still works without this check.

## Edit the authored Warehouse
The packaged Warehouse streams /Game/Blaze/Worlds/WarehouseHangar from the simulator's entry map. The 120 by 90 metre level contains the racks, cartons, closed walls, roof and distributed lighting and can be edited in Unreal Editor. Collidable cube actors carry the BlazeCollider tag. Their actor labels are the stable obstacle IDs. Their world transforms are exported from centimetres with Unreal's reflected Y axis into the simulator's metre-based Z-up coordinates. Shelves, uprights and cartons have separate collision boxes. Ground contact uses the existing Rapier plane.

After editing this level, export its boxes by running build_warehouse.py through the Unreal Python commandlet with BLAZE_WAREHOUSE_EXPORT_ONLY=1. That regenerates src/domain/warehouse-colliders.json. The exporter supports axis-aligned Engine BasicShapes cube actors. Cosmetic actors do not carry the collider tag. Rebuild the Windows app and cook Unreal after updating the export so visuals and physics ship together.

To package from PowerShell on a machine with Unreal Engine 5.6 and its Windows C++ toolchain:

The Windows installer copies the cooked renderer and its levels into
`resources/worlds`. City Streets uses CARLA Town10HD and Forest uses the
Poly Haven Pine Forest level. End users can run them offline from the Flight
Simulator viewport, including SITL. The installer includes the attribution file.

To regenerate Town10HD, shallow-clone the CARLA content repository at tag
`0.10.0` with `GIT_LFS_SKIP_SMUDGE=1`. Run `stage_carla_town.py <carla-checkout> <repo>/unreal-renderer/Content/Carla`
to fetch and stage the referenced Unreal packages. Run `build_carla_town.py`
with the Unreal Python commandlet. It copies the static environment into a
Blaze level and saves the sampled collision grid in `src/domain`. Run
`restore_carla_parked_vehicles.py` to restore the bus and parked vans at their
authored placements and export the world collision proxies. After editing the
level, run `export_carla_colliders.py` to refresh the proxies.

For the forest, open the original `.blend` in
Blender background mode with autoexec disabled, set `BLAZE_FOREST_EXPORT` to a
local export directory, and run `export_pine_forest.py`. Run
`build_pine_forest.py` with the same export path in the Unreal Python commandlet.
Run `light_outdoor_worlds.py` in the same commandlet after both levels exist,
then cook the renderer.

Town10HD uses the 1.5 metre collision grid plus oriented collision boxes
derived from the meshes of buildings, streetlights, poles, and static vehicles.
The same boxes are passed to Rapier in Flight Simulator and SITL. They
approximate each mesh part's bounds.
The forest uses a two metre terrain grid with trunk cylinders near the launch
area. These simplified colliders do not represent overhangs, branches, or all
distant trees.

```powershell
$project = (Resolve-Path '.\unreal-renderer\BlazeUnreal.uproject').Path
$archive = Join-Path (Get-Location).Path 'release\blaze-unreal'
$engine = 'C:\Program Files\Epic Games\UE_5.6\Engine'
& "$engine\Build\BatchFiles\RunUAT.bat" BuildCookRun `
  "-project=$project" -platform=Win64 -clientconfig=Development -build -cook -stage -pak `
  "-applocaldirectory=$engine\Binaries\ThirdParty\AppLocalDependencies" `
  -archive "-archivedirectory=$archive"
```

## Run directly with PX4 or ArduPilot

1. In Blaze, pick **Warehouse**, **Forest**, or **City streets** under **Flight Simulator → World** and export the autopilot model.
2. Open `BlazeUnreal.uproject` in Unreal Engine 5.6 and build its C++ modules using the platform's Unreal toolchain.
3. Launch the project in game mode with the exported JSON. On Windows, run the following from the repository root, replacing the Unreal executable and model paths with yours:

   ```powershell
   & 'C:\Program Files\Epic Games\UE_5.6\Engine\Binaries\Win64\UnrealEditor.exe' `
     (Resolve-Path '.\unreal-renderer\BlazeUnreal.uproject').Path -game `
     '-BlazeModel=C:\Sim\blaze-autopilot-model.json' -BlazeCapture
   ```

   `-BlazeOnboard` selects the onboard view. Without it, the display uses a chase camera. On Linux, use the equivalent `UnrealEditor` executable and absolute paths.
4. Start the Blaze bridge using the **same** exported model and append `--unreal-view` after the model path. On Windows:

   ```powershell
   $engine = Join-Path $env:LOCALAPPDATA 'Programs\Blaze UAV\resources\engine\drone-engine.exe'
   & $engine --autopilot px4-sitl 127.0.0.1:4560 'C:\Sim\blaze-autopilot-model.json' --unreal-view
   ```

   For ArduPilot, use `ardupilot-sitl 127.0.0.1:9002` and append `--sensor-profile-applied` after loading the exported sensor settings. Start SITL and use your usual ground station for the mission. See the [Blaze SITL guide](../documentation/guide/linux-autopilot.md).

## Capture output

`-BlazeCapture` writes a 640×360 PNG, a grayscale float32 PFM, and a JSON metadata file per capture. The PFM stores camera-forward depth in metres with a little-endian, bottom-up layout. The metadata contains the matching simulation time, step, camera pose in Blaze coordinates, and camera intrinsics. Output defaults to `Saved/BlazeCaptures/<session-id>/`. Use `-BlazeOutput=PATH` to choose another directory. Omit `-BlazeCapture` to preview without recording to disk.

Capture uses the latest received simulation pose at intervals of at least 0.2 simulated seconds. The best-effort UDP pose stream on `127.0.0.1:14681` can skip intermediate physics samples. Blaze's desktop continues to receive its stream on UDP port 14680.

When the bridge supplies LiDAR, capture metadata also carries a 36-beam ideal planar scan at the same tick. Its origin is the vehicle body origin, its first ray points forward, and angles increase toward body left. Ranges are in metres and missing returns are `null`. These beams query the authoritative Rapier geometry to a range of 40 metres.

After a recording, run `python unreal-renderer/verify_capture.py <session-directory>` from the repository root to check PNG and PFM dimensions, depth payload, frame timestamps, and optional LiDAR ranges. Use `--depth-reference STEP COLUMN ROW METRES TOLERANCE` to compare a pixel with a known camera-forward distance in the selected world. Pixel coordinates start at the top left. Capture requires a working graphics device.

Capture uses the received tick but does not pause the simulator awaiting GPU output. The lofted canopy geometry, simplified aircraft, and building shapes come from Blaze preset geometry. Custom terrain, photorealistic assets, stereo, segmentation, live perception streaming, and exact-tick lockstep still require additional work.

## City and Forest authoring drafts

Run start_worlds.py through the Unreal Editor Python commandlet to create the City Streets blockout at /Game/Blaze/WorldDrafts/CityStreets and the Forest Landscape sources under WorldSources/Forest. Import Forest.r16 into a 127 by 127 Unreal Landscape with scale X=200, Y=200 and Z=100, and align its central sample with the Blaze origin. The JSON contains the same quantized elevations in metres. These drafts are editor inputs and the packaged app still uses the earlier City and Forest scenes.

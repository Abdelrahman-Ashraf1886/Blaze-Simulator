# Blaze UAV Unreal renderer

This Unreal Engine 5.6 C++ project displays a live Blaze flight in **Warehouse**, **Forest**, and **City streets**. Rust and Rapier own vehicle motion and collision. The viewer reconstructs each preset's floor, obstacles, and markings from the same model used by the physics bridge. The aircraft preview uses a simplified body and the exported motor positions. A configured Blaze camera supplies the sensor mount and vertical field of view. Other projects get a forward-facing mount.

## Open from Flight Simulator on Windows

Package the project in Unreal Engine 5.6 for Windows. Keep the complete packaged folder together. In Blaze **Flight Simulator**, select a supported world and choose **Open Unreal Engine 5 view** for a local flight. For ArduCopter, press **SITL** first and then use the same Unreal control. Choose the executable inside the package's **BlazeUnreal/Binaries/Win64** directory. Blaze sends poses from the active flight to the Unreal window. Keep local keyboard controls focused in Blaze and use Mission Planner for SITL commands.

The SITL **Record RGB and depth in Unreal** checkbox writes captures to `%APPDATA%/Blaze UAV/sitl/captures`. The viewer closes with the SITL session. Local flights forward poses to Unreal and keep the existing desktop recording controls.

To package from PowerShell on a machine with Unreal Engine 5.6 and its Windows C++ toolchain:

```powershell
$project = (Resolve-Path '.\unreal-renderer\BlazeUnreal.uproject').Path
$archive = Join-Path (Get-Location).Path 'release\blaze-unreal'
& 'C:\Program Files\Epic Games\UE_5.6\Engine\Build\BatchFiles\RunUAT.bat' BuildCookRun `
  "-project=$project" -platform=Win64 -clientconfig=Development -build -cook -stage -pak `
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

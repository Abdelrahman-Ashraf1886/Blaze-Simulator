# Windows and Linux external autopilot simulation

For the optional P06 IMU and four-motor controller prototype see [custom SITL and the isolated serial bench](../../scripts/alamein/firmware/README.md). The [firmware matrix](../alamein/firmware-support.md) separates tested links, offline packet formats and planned integrations.

## One-click ArduCopter SITL on Windows

Open a flight-ready Quad X project, choose a world and check the simulated sensors. Press **SITL** in the Flight Simulator. Blaze downloads the verified Windows x64 ArduCopter runtime on first use, applies the project's sensor settings and opens the digital twin.

In Mission Planner, choose **TCP**, click **Connect**, and enter `127.0.0.1` and port `5760`. Use Mission Planner to plan and run the mission. Select **Stop SITL** in Blaze to end the session. Each start uses a new simulated vehicle state. The runtime is cached for reuse. WSL is needed only for the separate manual WSL workflow below.

The Windows launcher enables the simulated Pixhawk IMU by default because this ArduCopter build needs it to boot. A project with a flight controller starts with its virtual compass and barometer selected. To test a waypoint mission, also enable GPS and Position estimation. To test loss of navigation aiding, stop SITL, change the sensor selection, and start again.

The managed launcher uses 500 Hz simulated sensor updates and a 250 Hz ArduCopter flight loop. It initializes only the virtual IMU and applies the project's virtual battery capacity. Give the compass, barometer and EKF time to initialize after starting.

See the [architecture roadmap inventory](architecture-roadmap.md) for validation status and the next gates.

Download the `BlazeUAV-linux-x64` artifact from the [Linux AppImage workflow](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/actions/workflows/linux-appimage.yml) on `Boda`. Extract the artifact ZIP, make the AppImage executable with `chmod +x`, and open it.

Build on Linux x86-64 with Node.js 24 and stable Rust. Run `npm ci --ignore-scripts`, `npm exec -- install-electron`, and `npm run dist:linux`. The AppImage goes under `release/0.8.0/`.

On Windows, download the `BlazeUAV-windows-x64` artifact from the [Windows installer workflow](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/actions/workflows/windows-installer.yml) on `Boda`. The native Windows app includes the same world selector, model export, and digital twin. Run bridge commands in PowerShell using the installed engine. For example, with the default install location:

```powershell
$engine = Join-Path $env:LOCALAPPDATA 'Programs\Blaze UAV\resources\engine\drone-engine.exe'
& $engine --autopilot px4-sitl 127.0.0.1:4560 .\blaze-autopilot-model.json
```

For ArduPilot, use the same `ardupilot-params` and `--sensor-profile-applied` workflow below, substituting `& $engine` for the AppImage command. For serial PX4 HITL on Windows, use the board's COM port, such as `COM3:921600`. If your SITL firmware runs in WSL2, use [mirrored networking](https://learn.microsoft.com/windows/wsl/networking#mirrored-mode-networking) so its IPv4 loopback connection can reach the Windows bridge. Keep the bridge and the desktop viewer on the same host.

For the separate warehouse renderer with onboard RGB/depth recording, see [Unreal renderer setup](../../unreal-renderer/README.md).

## Pixhawk 6C firmware

Blaze lists the two official board downloads under **Flight Simulator → Pixhawk 6C firmware and SITL**. Both board images identify FMUv6C as board ID 56.

| Stack | Board target | Official image |
| --- | --- | --- |
| PX4 1.18.0 | `px4_fmu-v6c_default` | [PX4 board firmware](https://github.com/PX4/PX4-Autopilot/releases/download/v1.18.0/px4_fmu-v6c_default.px4) |
| ArduCopter 4.7.3 | `Pixhawk6C` | [ArduCopter board firmware](https://firmware.ardupilot.org/Copter/stable-4.7.3/Pixhawk6C/arducopter.apj) |

Use the Linux SITL builds of PX4 and ArduCopter while you have no board. The regular board downloads are for hardware. Use the simulator commands below with the corresponding upstream checkout. For ArduPilot, include the sensor parameter file from the next section when using a model with a sensor profile.

PX4 1.18.0's stock FMUv6C configuration omits `pwm_out_sim`. The external PX4 HITL path requires a build that includes that module. PX4 also documents an onboard SIH mode for FMUv6C, which supplies its own physics. For ArduPilot, the stock Pixhawk6C image is ordinary flight firmware. External JSON HITL requires a Simulation on Hardware build with the JSON backend and a supported network transport. This Pixhawk 6C external HITL path has yet to be verified on a board. [PX4 HITL build requirements](https://docs.px4.io/v1.18/en/simulation/hitl) · [PX4 onboard SIH](https://docs.px4.io/v1.18/en/sim_sih/hardware) · [ArduPilot Simulation on Hardware](https://ardupilot.org/dev/docs/sim-on-hardware.html)

## Mission control

The bridge simulates the vehicle, sends virtual sensor measurements to the autopilot, and advances the physics using the autopilot's motor outputs. Install PX4 or ArduPilot and QGroundControl or Mission Planner separately. Connect the ground station directly to the autopilot's MAVLink telemetry endpoint. Create, upload, execute and monitor autonomous missions in the ground station.

In Blaze UAV, open the vehicle's **Flight Simulator**, expand **External autopilot sensors**, and check the inputs available on your simulated Pixhawk. Confirm the compass setting explicitly. Choose **Export autopilot model**, then append the JSON path to the bridge command. Without a model argument the bridge loads a demo Quad X and flat ground.

### View the mission in 3D

After exporting, start the bridge with the exported JSON and open the same project's **Flight Simulator**. Blaze detects the running bridge and displays its live position, attitude, propeller motion, and recent flight path. Connect the ground station to plan and run the mission. Use the Follow, Chase, Orbit, or Fixed cameras in Blaze, or use the Unreal viewer with the same export.

Choose **Warehouse**, **Forest**, or **City streets** in the Flight Simulator's **World** selector before exporting the model. Each preset includes a clear start area, a ground surface, and collision geometry for the main obstacles. Select **World overview** for a wider camera and a cyan marker around the multirotor. The warehouse has an open top for visibility. Tree crowns use simplified collision envelopes. Pavement markings and facade details are decorative. These are stylized worlds in the Blaze renderer.

The selection applies to the flight and its autopilot export while preserving the saved workshop environment. The digital twin uses the world reported by the running bridge. To fly a different world, select it, export again, and restart the bridge with the new model. Waypoints remain in the autopilot's mission planner.

The desktop and bridge use a local telemetry link. Keep them on the same computer and re-export the model after changing the assembly or environment when launching manually. When the bridge stops, the viewer holds the last pose and marks the link idle. Older exports and the built-in demo still run without the viewer. Export the project again to pair its bridge with the 3D view.

The model's `motorChannels` array maps each Blaze motor, in vehicle definition order, to a one-based autopilot output channel. Check output order and rotation against the simulated airframe. ArduPilot's default `pwmRange` is 1000–2000 µs. PX4 accepts an optional `home` object with `latitudeDeg`, `longitudeDeg`, and `altitudeM` (AMSL). ArduPilot gets its geographic origin from its own configuration.

## Sensor availability and waypoint missions

HITL uses virtual sensors, so set the inventory to match the attached hardware you want to model. This profile represents a GPS-based airframe with a single compass as its heading source. Waypoint aiding requires the IMU, compass, GPS, and **Position estimation**. Turning off position estimation removes horizontal navigation aiding while the attitude estimator can still use the IMU. Barometer availability is independent. The firmware can use other configured height sources.

On PX4, Blaze suppresses updates for missing IMU, compass, or barometer inputs and withholds the GPS and position data used for waypoint aiding if any required input is missing. PX4 reports its own preflight and mission readiness in QGroundControl. Restart the firmware and bridge after changing the profile so an estimate from a previous run cannot carry over.

ArduPilot's JSON backend receives physics state, then derives sensors in firmware. Generate the matching parameter file from the exported model:

```sh
./BlazeUAV-0.8.0-x86_64.AppImage --autopilot ardupilot-params blaze-autopilot-model.json > blaze-sensors.parm
```

For SITL, use `sim_vehicle.py --add-param-file blaze-sensors.parm` with the existing JSON backend options and a clean simulation instance. For HITL, load and verify the parameters through Mission Planner or MAVProxy on the dedicated Simulation on Hardware firmware, then reboot it. This profile selects EKF3 so it uses the configured sensor sources. If a required input is unavailable, all three EKF source sets have horizontal position and velocity aiding disabled. Check that your simulation firmware accepts the settings before starting the bridge.

After applying the parameters, append the JSON path and `--sensor-profile-applied` to the ArduPilot bridge command. That switch confirms the setup. The bridge does not inspect the board or write firmware parameters. Use the ground station to see how the firmware handles arming and mission entry.

## Simulator links

| Mode | AppImage arguments | Autopilot side |
| --- | --- | --- |
| PX4 SITL | `--autopilot px4-sitl 127.0.0.1:4560` | Start PX4 with the MAVLink external simulator backend, such as `make px4_sitl none_iris` where that target is available. |
| PX4 HITL | `--autopilot px4-hitl /dev/ttyACM0:921600` | Enable the HIL Quadcopter X configuration on a supported controller. Match the device and baud to the HIL serial link. The bridge waits for a HIL-enabled PX4 heartbeat. |
| ArduPilot SITL | `--autopilot ardupilot-sitl 127.0.0.1:9002` | Run `Tools/autotest/sim_vehicle.py -v ArduCopter -f X --model JSON:127.0.0.1 --out udp:127.0.0.1:14550` from the ArduPilot checkout. Use the MAVProxy output for ground-station telemetry. |
| ArduPilot HITL | `--autopilot ardupilot-hitl 192.168.10.20:9002` | Use board-specific Simulation on Hardware firmware with its external JSON backend. Replace the example address with the Linux PC's bench-network address. |

Start the bridge first for network simulations. Use a separate telemetry link for the ground station in HITL and keep physical actuators disconnected. Stop the bridge with **Ctrl+C**. Restart both the bridge and autopilot simulation to reset a session.

Upstream setup details are in the [PX4 simulator API](https://docs.px4.io/main/en/simulation/index), [PX4 HITL guide](https://docs.px4.io/main/en/simulation/hitl), [ArduPilot JSON protocol](https://github.com/ArduPilot/ardupilot/blob/master/libraries/SITL/examples/JSON/readme.md), and [ArduPilot Simulation on Hardware guide](https://ardupilot.org/dev/docs/sim-on-hardware.html).

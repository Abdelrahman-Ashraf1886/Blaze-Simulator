# Linux AppImage and external autopilots

Download the `BlazeUAV-linux-x64` artifact from the [Linux AppImage workflow](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/actions/workflows/linux-appimage.yml) on `Boda`. Extract the artifact ZIP, make the AppImage executable with `chmod +x`, and open it.

Build on Linux x86-64 with Node.js 24 and stable Rust. Run `npm ci --ignore-scripts`, `npm exec -- install-electron`, and `npm run dist:linux`. The AppImage goes under `release/0.8.0/`.

## Mission control

The bridge simulates the vehicle, sends virtual sensor measurements to the autopilot, and advances the physics using the autopilot's motor outputs. Install PX4 or ArduPilot and QGroundControl or Mission Planner separately. Connect the ground station directly to the autopilot's MAVLink telemetry endpoint. Create, upload, execute and monitor autonomous missions in the ground station.

In Blaze UAV, open the vehicle's **Flight Simulator** and select **Export autopilot model** to use your design. Append the exported JSON path to the bridge command. Without that argument the bridge loads a demo Quad X and flat ground. External simulation runs in the terminal. Monitor it through the ground station's map and telemetry.

The model's `motorChannels` array maps each Blaze motor, in vehicle definition order, to a one-based autopilot output channel. Check output order and rotation against the simulated airframe. ArduPilot's default `pwmRange` is 1000–2000 µs. PX4 accepts an optional `home` object with `latitudeDeg`, `longitudeDeg`, and `altitudeM` (AMSL). ArduPilot gets its geographic origin from its own configuration.

## Simulator links

| Mode | AppImage arguments | Autopilot side |
| --- | --- | --- |
| PX4 SITL | `--autopilot px4-sitl 127.0.0.1:4560` | Start PX4 with the MAVLink external simulator backend, such as `make px4_sitl none_iris` where that target is available. |
| PX4 HITL | `--autopilot px4-hitl /dev/ttyACM0:921600` | Enable the HIL Quadcopter X configuration on a supported controller. Match the device and baud to the HIL serial link. The bridge waits for a HIL-enabled PX4 heartbeat. |
| ArduPilot SITL | `--autopilot ardupilot-sitl 127.0.0.1:9002` | Select Quad X and start ArduCopter with `--model JSON:127.0.0.1`. Use the MAVProxy output for ground-station telemetry. |
| ArduPilot HITL | `--autopilot ardupilot-hitl 192.168.10.20:9002` | Use board-specific Simulation on Hardware firmware with its external JSON backend. Replace the example address with the Linux PC's bench-network address. |

Start the bridge first for network simulations. Use a separate telemetry link for the ground station in HITL and keep physical actuators disconnected. Stop the bridge with **Ctrl+C**. Restart both the bridge and autopilot simulation to reset a session.

Upstream setup details are in the [PX4 simulator API](https://docs.px4.io/main/en/simulation/index), [PX4 HITL guide](https://docs.px4.io/main/en/simulation/hitl), [ArduPilot JSON protocol](https://github.com/ArduPilot/ardupilot/blob/master/libraries/SITL/examples/JSON/readme.md), and [ArduPilot Simulation on Hardware guide](https://ardupilot.org/dev/docs/sim-on-hardware.html).

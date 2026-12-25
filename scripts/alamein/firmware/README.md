# P06.0 · Run your own controller against Blaze

The example sends **only simulated IMU readings** to a standalone process and receives **four virtual motor commands**. It works without PX4, ArduPilot, a ground station or a renderer. The supplied probe exercises the link for 200 ms and then stops. It has no attitude stabilizer and must never drive hardware.

[Support matrix in Arabic](../../../documentation/alamein/firmware-support.md) · [Trace](../../../documentation/alamein/evidence/P06-custom.csv) · [Plot](../../../documentation/alamein/evidence/P06-custom.png)

## تجربة سريعة

من جذر المشروع، بعد تجهيز Rust وNode وPython 3.12 وMatplotlib ومترجم C++11، شغّل الأوامر دي. على Linux الاختبار الأخير بيشغّل كود السكتش بمنفذ افتراضي من غير فتح أي بورد.

```sh
npm ci
npm run engine:build
npm run test:firmware -- --out ../firmware-run
npm run test:firmware -- --out ../firmware-run --pty
```

## Connect a local program

Generate the P05 example under a fresh filename. It includes the Alamein courtyard, Quad X, four distinct channels and an IMU. Change the sensor mode to `ideal` to reproduce the clean reference. The benchmark does this automatically. Leave it as `faulted` to exercise the same link with noisy IMU readings. The injected range loss stays outside the v1 IMU packet.

```sh
npm run test:sensors -- --model ../courtyard.json
c++ -std=c++11 -O2 scripts/alamein/firmware/host.cpp -o ../probe
simulation-engine/target/app/drone-engine --autopilot custom-sitl 127.0.0.1:4570 ../courtyard.json
```

In a second terminal at the repository root, run the relay with the path to your own trusted native test executable. The relay launches it locally and forwards binary stdin and stdout. Send logs to stderr.

```sh
python3 -B scripts/alamein/firmware/connect.py ../probe --port 4570
```

After the final zero response the engine exits. Restart it to begin a new session. For your own firmware, replace the callback in [probe.h](BlazeBench/probe.h), rebuild the host program and reconnect. If your controller already implements the wire format, connect it directly as the TCP client.

- Build your estimator and controller as a host library. Replace sensor reads and clock access with values from `BzImu`. Use the sample timestamp to derive elapsed simulation time. Reset all controller state on the first sample.
- Call the controller once per sample. Return `BZ_IDLE` with zeros on the first sample. Subsequent replies can return `BZ_VIRTUAL` with four finite values from 0 to 1, or `BZ_IDLE` with zeros. Finish with `BZ_END` and zeros.
- Commands apply to the following interval. Channel numbers are 1-based. The model's `motorChannels[i]` selects the controller channel for virtual motor i. The firmware owns mixing. Do not send RC sticks or axis demands to this endpoint.
- The Autopilot panel can now open and stop this loopback listener. The test endpoint accepts Alamein P05 models and uses its own headless session. It rejects renderer options, extra sensor streams, disabled IMU, incompatible motor counts and non-loopback TCP addresses.

## Port to ESP32 or a custom board

The [Arduino sketch](BlazeBench/BlazeBench.ino) shares the [C99 header](BlazeBench/blaze_v1.h) and callback with the host. The sketch has only a serial transport. For ESP-IDF or a different MCU, provide a 44-byte receive buffer and separate transmit buffer, initialize `BzSession` to zero, call `bz_reply(&session, true, my_step, request, response)` once per complete frame and transmit only on success. On invalid input discard the session and wait for a new handshake. Ensure any watchdog clears stale state. Keep the test build separate from the real I/O implementation.

**Bench isolation comes first.** Disconnect actuators and propulsion power, remove propellers and exclude physical motor drivers from the test build. Use a dedicated board. Opening a serial port can reset it. The acknowledgement declares a simulation-only build and cannot verify physical isolation. No board is discovered, flashed or provisioned by Blaze. The Arduino sketch and the ESP-IDF build were cross-compiled and run on an [emulated ESP32](#emulated-esp32). Neither was tested on silicon.

The experimental endpoint accepts an explicitly selected serial device and the `--isolated-bench` flag. It uses 921600 baud, 8N1, waits two seconds for boot and clears buffered data before the handshake. Serial timing is strict. The 4 ms deadline includes the current exchange. The simulation ends on a missed deadline. The Linux PTY test runs only the adapter and sketch logic under host scheduling. It cannot establish physical link throughput, board timing or target compatibility.

## Wire format v1

All messages are 44 bytes, little-endian, with no native-struct padding. Floats are IEEE 754 binary32. This is a local development protocol. The checksum detects corruption and provides no authentication.

| Offset | Bytes | Meaning |
| --- | --- | --- |
| 0 | 2 | ASCII BZ |
| 2 | 1 | Version 1 |
| 3 | 1 | ASCII H (hello), R (ready), I (IMU) or M (motor response) |
| 4 | 8 | Opaque session ID issued by Blaze and echoed without change |
| 12 | 4 | Acquisition tick in ms. Zero at handshake, then 4, 8, 12 and so on |
| 16 | 24 | Six floats. I carries specific force xyz in m/s² then angular velocity xyz in rad/s, both FLU. M carries four channel values followed by two zeros. H and R use zero bytes |
| 40 | 2 | H selects 0 for TCP or 1 for serial. R echoes the selection with bit 7 set. I uses 0. M uses 0 for idle, 1 for simulated output, 2 to finish |
| 42 | 2 | CRC-16 over bytes 0 through 41, polynomial 0x1021, initial value 0xffff, no reflection or final XOR |

The engine permits one outstanding request. After H/R, it advances four 1 ms steps at zero command to initialize the collision queries. It starts the pacing clock with the first IMU sample. TCP waits for each reply with a two-second response budget. Serial uses a monotonic 250 Hz schedule. Disconnect, invalid flags, out-of-range values, wrong tick/session, CRC errors or an expired response end the simulation. No automatic reconnect or hardware fallback occurs.

## Optional auxiliary sensor batches

The original IMU-only mode is the default. The desktop **Include slow sensors** option and CLI `--aux-sensors` request the extension. Use [blaze_aux.h](BlazeBench/blaze_aux.h) with the C99 or C++ API. The example in [host_aux.c](host_aux.c) observes the readings without commanding thrust. The Arduino and ESP-IDF probes accept either mode. Only enable the additional traffic on a link whose timing has been qualified separately.

- H and R bit 1 select the extension. A legacy receiver rejects it. The simulator checks an exact echo instead of silently changing modes. Frame size, little-endian layout, CRC and motor response are unchanged.
- One update contains zero or more auxiliary frames, then I. Only I requires a motor reply. The low four bits of I declare exactly which measurements preceded it. A missing, duplicate, future, cross-session or corrupt frame aborts the exchange. Check the return from `bz_receive` and send the output buffer only on 1.
- The timestamp on an auxiliary frame is acquisition time in milliseconds. The following IMU time is delivery time. Read the receiver inside the callback. A zero timestamp means the instrument has never reported. Compute age from the timestamps. A no-fix event clears the old position, and a dropped event leaves the old timestamp unchanged.
- The low flag byte is validity. The high byte is the satellite count on G and zero elsewhere. Unused floats are zero. Measurements are simulated P05 outputs. The GNSS coordinates are local ENU relative to the map origin.

| Frame | I mask | Values in order |
|---|---|---|
| C | 1 | Body FLU magnetic field, µT, three components |
| P | 2 | Pressure in Pa, altitude in metres |
| D | 4 | Distance, lower and upper limits in metres |
| G | 8 | ENU position in metres and velocity in m/s |

```sh
python3 -B scripts/alamein/benchmarks/aux_sensors.py
cc -std=c99 scripts/alamein/firmware/host_aux.c -o ../aux
simulation-engine/target/app/drone-engine --autopilot custom-sitl 127.0.0.1:4570 ../courtyard.json --aux-sensors
# Second terminal
python3 -B scripts/alamein/firmware/connect.py ../aux --port 4570
```

The Linux C run matched 250 IMUs and 108 auxiliary events against the independent sensor stream over one simulated second, including GNSS loss and recovery. Missing, repeated and corrupt compass packets each caused rejection. The PTY test exercises both sketch modes. It makes no claim about a physical UART.

## Other stacks

[Native packet helpers](native_packets.py) exercise an offline Betaflight FDM/normalized motor profile and the INAV MSPv2 IMU / no-fix profile. The caller must supply each target's axis convention. No UDP sender, serial MSP device or upstream firmware is used by these tests. The Betaflight profile assumes virtual GPS disabled. The INAV decoder exposes signed control axes, not four motor outputs. Run the fixtures separately with `python3 -B scripts/alamein/firmware/test_native_packets.py -v`.

## Linux host firmware runs

The [PX4 mission and scorer](../../../documentation/alamein/px4-square.md) run separately from the idle probes. The [native harness](../benchmarks/native_sitl.py) starts two trusted SITL executables in separate temporary directories, in sequence, with no RC or arm command. It feeds each 250 calibrated IMU samples from a new Blaze session. Do this on an isolated development host with the simulator ports free. Upstream binaries may open additional listening sockets.

- Use Betaflight 2025.12.2 TARGET=SITL. Remove the `#define USE_VIRTUAL_GPS` line in `src/platform/SIMULATOR/target/SITL/target.h` for this fixture, rebuild from clean sources and keep the default injected attitude path. Set BF_SITL to the executable. State goes to UDP 9003. Idle motor floats return on 9002. There are no sequence numbers. Initial missing replies are counted explicitly.
- Use INAV 9.0.1 configured with `cmake -S . -B build -DSITL=ON`, then `cmake --build build --target SITL`. Set INAV_SITL to the resulting host executable. The harness exchanges MSPv2 SIMULATOR on TCP 5760. It checks armed state and idle throttle and keeps the signed axis reply separate from motor commands.

```sh
python3 -B scripts/alamein/benchmarks/native_sitl.py --betaflight "$BF_SITL" --inav "$INAV_SITL" --out ../native.json
```

These are disarmed, level transport tests with fixed auxiliary fields. Neither qualifies rate signs in motion, RC input or active mixing. Each Blaze reply stays idle. The earlier offline packet fixtures still run without external binaries.

## Active Quad X fixture

Run the same two host builds as above, one at a time. Use Linux with local procfs and the benchmark Python dependencies. Both binaries need TCP 5761 at startup, so the harness launches them sequentially. Use a private test environment since the upstream binaries may listen on all interfaces. All harness connections target loopback. The runner checks the child process owns each required listener and verifies the SITL identity and version over MSP. Never point the bench at a serial proxy.

```bash
python3 -B scripts/alamein/firmware/test_native_packets.py
python3 -B scripts/alamein/benchmarks/native_mixer.py --betaflight "$BF_SITL" --inav "$INAV_SITL" --out ../mixer
python3 -B scripts/alamein/benchmarks/plot_native.py ../mixer
```

To check the [published results](../../../documentation/alamein/firmware-support.md#native-mixer) offline, copy the entire `documentation/alamein/evidence/native-mixer` directory to a scratch folder and pass that folder to `plot_native.py`. This rechecks the recorded directions, disarm and gate data, compares the derived results to the scores and regenerates the figure.

- Betaflight receives level FDM on UDP 9003 and little-endian RC frames (double time, 16 unsigned 16-bit channels) on 9004. It uses TCP 5761 for MSP identification and a temporary AUX1 assignment. The four floats on 9002 are reordered from M2, M3, M4, M1. The protocol lacks a sequence number. A UDP response cannot prove a one-to-one match to the last FDM frame.
- INAV uses TCP 5760 for MSPv2. Its default SITL profile has no receiver selected and an empty mixer. The runner creates a disposable EEPROM file in its own temporary directory, selects the MSP receiver, stores the four Quad X rows and restarts the child. It verifies readback before the trial. In the motor-only configuration the [servo path](https://github.com/iNavFlight/inav/blob/9.0.1/src/main/flight/servos.c) populating the simulator axis fields does not run. The bench reads the first four post-mixer PWM values from `MSP_MOTOR` and checks the remaining four are zero. PWM normalization is `(pwm - 1000) / 1000`.
- The fixture uses level attitude, fixed pressure, no position feedback and synthetic measurements. Betaflight negates the pitch and yaw rate fields and all three accelerations internally. The packet rates for a body FLU sample are `(x, -y, -z)` for Betaflight and `(x, y, z)` for INAV. In both cases the controller sees positive roll right, pitch nose down and yaw left, the body FLU senses. An earlier version had the pitch sign wrong, and this stand's direction check accepted it. In closed loop that sign is positive feedback. A positive yaw stick requests yaw right. The observation is a local mixer response at fixed attitude. This does not qualify a moving airframe, position hold, hardware timing or native loss recovery.
- Simulation samples advance at 4 ms. Readout is every fourth tick. The six signed stick pulses use ±90 channel units from center. Six independent rate pulses use ±15 degrees/s. Each lasts 240 ms with starts 600 ms apart from 7.6 s. Columns RR, FR, RL and FL mean rear right, front right, rear left and front left. The three mixer directions are `--++`, `+-+-` and `-++-`. Each projection is the dot product divided by four. The score subtracts the median over the 84 ms before the pulse from the median at 100 to 232 ms, excluding the endpoint. The expected signed change must exceed 0.01 and dominate the two other axes. Positive FLU gyro pulses yield negative roll, pitch and yaw projections.
- The normal disarm and the separate RC interruption occur in the same process. After a second virtual activation, RC frames stop over [18.8, 20.0) s while the sensor link continues. The last RC frame is at 18.784 s. The bench latches its virtual output to zero at 18.884 s and requires a new session. The first CSV sample after cutoff is at 18.896 s. The four gate columns show the virtual output. The active flag means nonzero motor commands for Betaflight or the reported armed bit for INAV. Raw readings remain visible even after cutoff. This gate runs only in the test adapter. Host timing varies and the time axis is the injected schedule.

## Closed rate loop with Betaflight and INAV

The firmware estimates attitude, runs the rate PIDs and mixes. Blaze owns physics and the IMU. Truth goes only to the scorer. Both SITL builds read the host clock, so apply the matching patch first. It makes firmware time follow the simulator samples. The Betaflight patch also enables `USE_IMU_CALC` and removes virtual GPS.

```bash
# in a betaflight 2025.12.2 checkout
git apply /path/to/repo/scripts/alamein/firmware/betaflight-2025.12.2-sitl.patch
git submodule update --init --depth 1 src/config
make TARGET=SITL
# in an inav 9.0.1 checkout
git apply /path/to/repo/scripts/alamein/firmware/inav-9.0.1-sitl.patch
cmake -S . -B build -DSITL=ON && cmake --build build --target SITL
# in this repository
npm run engine:build
python3 -B scripts/alamein/benchmarks/native_flight.py --betaflight "$BF_SITL" --inav "$INAV_SITL" --seeds 42 7 1234 555 9001 --out ../flight
python3 -B scripts/alamein/benchmarks/native_flight.py --betaflight "$BF_SITL" --inav "$INAV_SITL" --wrong-pitch --out ../wrong  # must fail
python3 -B scripts/alamein/benchmarks/native_failsafe.py --inav "$INAV_STOCK_SITL" --out ../flight  # unpatched INAV
python3 -B scripts/alamein/benchmarks/test_native_flight.py
python3 -B scripts/alamein/benchmarks/native_flight_plot.py  # redraws from the committed CSVs
```

[native_ringing.py](../benchmarks/native_ringing.py) reproduces why INAV rang at the default loop time, one setting per run. Apply `inav-9.0.1-loop-log.patch` on top of the SITL patch in a separate INAV copy to also get the loop time and filter step from inside the firmware.

Run one bench at a time. They share ports. Results and limits are in [firmware-support.md](../../../documentation/alamein/firmware-support.md#closed-loop).

## Example controller

[example_controller.h](BlazeBench/example_controller.h) is a small stabiliser that uses [blaze_v1.h](BlazeBench/blaze_v1.h) unchanged. [host_controller.c](host_controller.c) builds it as C99 or C++11. It waits 2 s on the ground, then levels the vehicle and ends at 7 s.

```bash
cc -std=c99 -O2 scripts/alamein/firmware/host_controller.c -o ../controller -lm
python3 -B scripts/alamein/benchmarks/native_controller.py --out ../controller-run  # tilted starts and scorer
```

## Emulated ESP32

This runs the real Xtensa images on Espressif's QEMU fork (tested: `esp_develop_9.0.0_20240606`, ESP-IDF 5.4.2). It is not a board and proves no timing. Build in folders outside the repository and merge each build into a 2 MB flash image from inside its build folder: `python -m esptool --chip esp32 merge-bin -o ../flash-NAME.bin --pad-to-size 2MB @flash_args`.

```bash
F=/path/to/repo/scripts/alamein/firmware
idf.py -C $F/esp-idf -B ../build-probe -D SDKCONFIG=$PWD/../sdkconfig-probe -D IDF_TARGET=esp32 build
idf.py -C $F/esp-idf -B ../build-example -D SDKCONFIG=$PWD/../sdkconfig-example -D IDF_TARGET=esp32 -D BLAZE_EXAMPLE_CONTROLLER=1 build
# Arduino sketch as a component: copy the project out, add arduino-esp32 3.2.1 as components/arduino
cp -r $F/arduino-component ../sketch && git clone --depth 1 -b 3.2.1 https://github.com/espressif/arduino-esp32 ../sketch/components/arduino
idf.py -C ../sketch -B ../build-sketch -D SDKCONFIG=$PWD/../sdkconfig-sketch -D IDF_TARGET=esp32 -D BLAZE_BENCH_DIR=$F/BlazeBench build
python3 -B scripts/alamein/benchmarks/native_esp32.py --qemu "$QEMU_XTENSA" --probe flash-probe.bin --example flash-example.bin --sketch flash-sketch.bin --out ../esp32-run
```

The images accept only the serial handshake. The comparison runs the engine in lockstep over TCP and rewrites the mode byte of the two handshake frames. The same run also tries the unchanged 4 ms serial mode over a QEMU pseudo terminal and records each outcome. Some attempts miss the deadline.

## ESP-IDF build

The [ESP-IDF project](esp-idf/main/bench.c) uses the same C99 probe as the host. With ESP-IDF 5.4.2 activated, run these build-only commands in that directory.

```sh
idf.py set-target esp32
idf.py build
```

The tested target produced a 183344-byte application image. This dedicated example reserves UART1 for the binary bench link, with TX 17 and RX 16 on the selected ESP32 configuration. It keeps the console separate and provides no physical motor driver. Pin availability varies by module. A different board needs its own transport, resource review, isolation and timing qualification. No hardware has been flashed.

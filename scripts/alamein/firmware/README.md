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

**Bench isolation comes first.** Disconnect actuators and propulsion power, remove propellers and exclude physical motor drivers from the test build. Use a dedicated board. Opening a serial port can reset it. The acknowledgement declares a simulation-only build and cannot verify physical isolation. No board is discovered, flashed or provisioned by Blaze. The Arduino sketch was exercised using a host serial stub. The separate ESP-IDF build was cross-compiled. Neither was tested on silicon.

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

## ESP-IDF build

The [ESP-IDF project](esp-idf/main/bench.c) uses the same C99 probe as the host. With ESP-IDF 5.4.2 activated, run these build-only commands in that directory.

```sh
idf.py set-target esp32
idf.py build
```

The tested target produced a 183344-byte application image. This dedicated example reserves UART1 for the binary bench link, with TX 17 and RX 16 on the selected ESP32 configuration. It keeps the console separate and provides no physical motor driver. Pin availability varies by module. A different board needs its own transport, resource review, isolation and timing qualification. No hardware has been flashed.

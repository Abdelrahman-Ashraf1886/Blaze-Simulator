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
- The desktop GUI remains unchanged. The test endpoint accepts Alamein P05 models and uses its own headless session. It rejects renderer options, extra sensor streams, disabled IMU, incompatible motor counts and non-loopback TCP addresses.

## Port to ESP32 or a custom board

The [Arduino sketch](BlazeBench/BlazeBench.ino) shares the [C99 header](BlazeBench/blaze_v1.h) and callback with the host. The sketch has only a serial transport. For ESP-IDF or a different MCU, provide a 44-byte receive buffer and separate transmit buffer, initialize `BzSession` to zero, call `bz_reply(&session, true, my_step, request, response)` once per complete frame and transmit only on success. On invalid input discard the session and wait for a new handshake. Ensure any watchdog clears stale state. Keep the test build separate from the real I/O implementation.

**Bench isolation comes first.** Disconnect actuators and propulsion power, remove propellers and exclude physical motor drivers from the test build. Use a dedicated board. Opening a serial port can reset it. The acknowledgement declares a simulation-only build and cannot verify physical isolation. No board is discovered, flashed or provisioned by Blaze. The ESP32 target has not been compiled or tested on silicon.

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

## Other stacks

[Native packet helpers](native_packets.py) exercise an offline Betaflight FDM/normalized motor profile and the INAV MSPv2 IMU / no-fix profile. The caller must supply each target's axis convention. No UDP sender, serial MSP device or upstream firmware is used by these tests. The Betaflight profile assumes virtual GPS disabled. The INAV decoder exposes signed control axes, not four motor outputs. Run the fixtures separately with `python3 -B scripts/alamein/firmware/test_native_packets.py -v`.

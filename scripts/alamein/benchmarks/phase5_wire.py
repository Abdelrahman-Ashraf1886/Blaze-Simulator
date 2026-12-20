"""Read the initial simulator stream on loopback before actuator lockstep."""
import json
import math
from pathlib import Path
import socket
import struct
import subprocess
import tempfile
import time


def frame(stream):
    def exact(n):
        data = stream.read(n)
        if len(data) != n:
            raise ValueError("Truncated MAVLink frame")
        return data

    header = exact(10)
    if header[0] != 0xFD or header[2]:
        raise ValueError("Expected unsigned MAVLink 2")
    message = int.from_bytes(header[7:10], "little")
    payload = exact(header[1])
    exact(2)  # Rust's independent mavlink reader checks the serializer in the unit tests.
    return message, payload.ljust(64, b"\0")


def loopback(binary, model_path, zone):
    with tempfile.TemporaryDirectory() as folder:
        output = Path(folder) / "messages.ndjson"
        log = Path(folder) / "listener.log"
        with output.open("wb") as out, log.open("wb") as err:
            child = subprocess.Popen(
                [binary, "--autopilot", "px4-sitl", "127.0.0.1:0", model_path, "--emit-sensors"],
                stdout=out, stderr=err)
            try:
                prefix = "Waiting for PX4 SITL at 127.0.0.1:"
                deadline = time.monotonic() + 10
                while True:
                    lines = log.read_text(encoding="utf8")
                    if prefix in lines and lines.endswith("\n"):
                        port = int(lines.split(prefix)[1].splitlines()[0])
                        break
                    if time.monotonic() > deadline or child.poll() is not None:
                        raise RuntimeError(f"Listener did not start. {lines}")
                    time.sleep(.01)
                with socket.create_connection(("127.0.0.1", port), timeout=5) as conn, conn.makefile("rb") as stream:
                    imu, gps, ranges = [], [], []
                    for _ in range(100):
                        msg, data = frame(stream)
                        if msg == 107:
                            imu.append(struct.unpack_from("<Q6f", data))
                        elif msg == 113:
                            gps.append(struct.unpack_from("<QiiiHHHhhhHBB", data))
                            if len(gps) == 2:
                                break
                        elif msg == 132:
                            ranges.append(struct.unpack_from("<IHHH", data))
                        else:
                            raise ValueError(f"Unexpected simulator message {msg}")
            finally:
                if child.poll() is None:
                    child.terminate()
                child.wait(timeout=5)
        mirror = {}
        for line in output.read_bytes().splitlines(keepends=True):
            if line.endswith(b"\n"):
                row = json.loads(line)
                e = row["event"]
                mirror[e["sensor"], e["sample_ms"]] = row
        if [g[0] for g in gps] != [100000, 200000] or len(imu) != 69:
            raise ValueError("Unexpected delayed GNSS or IMU cadence")
        for us, *axes in imu:
            e = mirror["imu", us // 1000]["event"]
            for i, (v, expected) in enumerate(zip(axes, e["accel_mps2"] + e["gyro_radps"], strict=True)):
                if not math.isclose(v, expected if i % 3 == 0 else -expected, rel_tol=1e-6, abs_tol=1e-7):
                    raise ValueError("IMU mirror mismatch")
        for g in gps:
            row = mirror["gnss", g[0] // 1000]
            if row["receipt_ms"] != g[0] // 1000 + 80 or g[-1] != row["event"]["satellites"]:
                raise ValueError("GNSS mirror time or quality mismatch")
            if zone == "hall":
                if g[-2:] != (1, 0) or any(g[1:4]) or row["event"]["fix"] is not None:
                    raise ValueError("Indoor fix leaked through the simulator socket")
            else:
                if g[-2:] != (3, 12) or any(abs(v - x * scale) > .51 for v, x, scale in
                        zip(g[1:4], row["lla_deg_deg_amsl_m"], [1e7, 1e7, 1000], strict=True)):
                    raise ValueError("Outdoor position mismatch")
        if len(ranges) != 5:
            raise ValueError("Unexpected range cadence before the second GNSS packet")
        for t, lo, hi, d in ranges:
            e = mirror["range", t]["event"]
            if (lo, hi) != (10, 1200) or abs(d - 100 * e["distance_m"]) > .51:
                raise ValueError("Range mirror mismatch")
        return dict(imu=len(imu), distances=len(ranges), fixTypes=[g[-2] for g in gps],
                    sourceMs=[g[0] // 1000 for g in gps], receiptMs=[mirror["gnss", g[0] // 1000]["receipt_ms"] for g in gps])

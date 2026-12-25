"""Disarmed loopback tests using real host firmware and fresh Blaze v1 samples."""
import argparse
import hashlib
import json
from pathlib import Path
import socket
import struct
import sys
import tempfile
import time

from phase6 import FRAME, SOURCE, check, model, modify, process, require, simulator

sys.path.insert(0, str(SOURCE))
from native_packets import bf_fdm, bf_motors, bf_rates, inav_axes, inav_imu, inav_rates


def betaflight(link, tick, accel, gyro):
    # BF's virtual gyroscope inverts pitch and yaw in updateState().
    # Level fixture only. updateState() negates all three accelerometer axes. GPS must be compiled out.
    x, y, z = accel
    link.sendto(bf_fdm(tick / 1000., bf_rates(gyro), (-x, -y, -z), (1., 0., 0., 0.), 101325.),
                ("127.0.0.1", 9003))
    reply, source = link.recvfrom(256)
    require(source[0] == "127.0.0.1", "Unexpected UDP peer")
    values = bf_motors(reply)
    require(not any(values), "Expected idle virtual motors")
    return values


def read_msp(stream):
    header = stream.read(8)
    require(len(header) == 8 and header[:3] == b"$X>", "Missing native MSPv2 response")
    length = int.from_bytes(header[6:8], "little")
    require(21 <= length <= 1024, "Invalid MSP payload length")
    return inav_axes(header + stream.read(length + 1))


def inav(link, stream, accel, gyro):
    ax, ay, az = accel
    link.sendall(inav_imu((ax, ay, az), inav_rates(gyro), (21.5, 0., 42.7), 101325.))
    axes = read_msp(stream)
    require(not axes.armed and axes.throttle == -500, "Expected disarmed INAV")
    # Axis demands cannot be interpreted as post-mixer motor values.
    return axes.roll, axes.pitch, axes.yaw, axes.throttle


def exercise(executable, stack, work):
    path = work / "model.json"
    data = model(dict(ground=dict(friction=.65, restitution=.05), obstacles=[]),
                 [0., 0., .02], "calibrated", 42)
    path.write_text(json.dumps(data))
    bf = stack == "betaflight"
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM if bf else socket.SOCK_STREAM) as link, \
            (work / "firmware.log").open("wb") as log:
        link.settimeout(.08 if bf else .75)
        if bf:
            link.bind(("127.0.0.1", 9002))
        with process([executable], cwd=work, stdout=log, stderr=log) as firmware:
            time.sleep(1.5)
            require(firmware.poll() is None, f"{stack} did not start")
            if not bf:
                link.connect(("127.0.0.1", 5760))
                link.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            with simulator(path) as (engine, src, child, _), link.makefile("rb") as stream:
                hello = src.read(FRAME.size)
                h = check(hello, "H")
                require(h[4] == h[-2] == 0, "Expected SITL handshake")
                engine.sendall(modify(modify(hello, 2, ord("R")), -2, 128))
                ticks, delayed = [], []
                for tick in range(4, 1001, 4):
                    packet = src.read(FRAME.size)
                    values = check(packet, "I")
                    require(values[3:5] == (h[3], tick) and values[-2] == 0, "Session mismatch")
                    accel, gyro = values[5:8], values[8:11]
                    try:
                        response = betaflight(link, tick, accel, gyro) if bf else inav(link, stream, accel, gyro)
                        ticks.append(tick)
                    except TimeoutError:
                        # The BF target may skip an update during the first FDM exchanges.
                        if not bf or tick > 40:
                            raise
                        delayed.append(tick)
                    require(firmware.poll() is None, "Firmware exited during replay")
                    # Only idle and end replies are legal in this qualification.
                    reply = FRAME.pack(b"BZ", 1, ord("M"), h[3], tick, *([0.] * 6), 0, 0)
                    engine.sendall(modify(reply, -2, 2 if tick == 1000 else 0))
                    time.sleep(.004)
                require(child.wait(timeout=3) == 0 and len(ticks) >= 240, "Incomplete idle run")
                return dict(stack=stack, build="2025.12.2" if bf else "9.0.1",
                            binarySha256=hashlib.sha256(executable.read_bytes()).hexdigest(),
                            input="Blaze IMU, level fixture, constant auxiliary fields", virtualMs=1000,
                            sent=250, received=len(ticks), startupTimeoutMs=delayed,
                            armed=False, output="motors" if bf else "axes", lastReply=response)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--betaflight", type=Path, required=True, help="Pinned SITL binary without virtual GPS")
    parser.add_argument("--inav", type=Path, required=True, help="Pinned INAV SITL binary")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    results = []
    for stack in ("betaflight", "inav"):
        with tempfile.TemporaryDirectory() as folder:
            results.append(exercise(getattr(args, stack).resolve(strict=True), stack, Path(folder)))
    args.out.write_text(json.dumps(results, indent=2) + "\n")
    print(results)

"""Linux SITL only. Exercise the post-mixer outputs of two disposable Quad X processes."""
import argparse
import csv
import hashlib
import json
import math
import socket
import statistics
import struct
import tempfile
import time
from pathlib import Path

from native_sitl import bf_fdm, bf_motors, inav_axes, inav_imu, process, require
from native_packets import RcGate, bf_rates, crc8, inav_rates

HOST = "127.0.0.1"
# Rear right, front right, rear left, front left. Columns are roll, pitch, yaw.
QUAD = ((-1, 1, -1), (-1, -1, 1), (1, 1, 1), (1, -1, -1))
AXES = ("roll", "pitch", "yaw")
MIX = [struct.pack("<4H", 3000, *(2000 + 1000*x for x in row)) for row in QUAD]


def owned(child, protocol, port):
    """Do not send a bench command to an existing listener or a detached proxy."""
    require(child.poll() is None, "Firmware exited")
    root = Path("/proc") / str(child.pid)
    fds = {p.readlink().as_posix() for p in (root / "fd").iterdir() if p.is_symlink()}
    found = []
    for suffix in ("", "6"):
        table = root / "net" / (protocol + suffix)
        if not table.exists():
            continue
        for row in table.read_text().splitlines()[1:]:
            fields = row.split()
            if int(fields[1].split(":")[1], 16) == port and fields[3] == ("0A" if protocol == "tcp" else "07"):
                found.append("socket:[" + fields[9] + "]")
    require(len(found) == 1 and found[0] in fds, f"Expected a private SITL listener on {port}")


class MSP:
    def __init__(self, link, stream):
        self.link, self.stream = link, stream

    def exchange(self, packet):
        self.link.sendall(packet)
        header = self.stream.read(8)
        require(len(header) == 8 and header[:4] == b"$X>\0" and packet[4:6] == header[4:6],
                "Missing or unexpected MSP reply")
        size = int.from_bytes(header[6:], "little")
        require(size <= 2048, "Oversized reply")
        data = self.stream.read(size + 1)
        require(len(data) == size + 1 and crc8(header[3:] + data[:-1]) == data[-1], "Bad MSP response")
        return header + data

    def call(self, key, payload=b""):
        body = struct.pack("<BHH", 0, key, len(payload)) + payload
        return self.exchange(b"$X<" + body + bytes([crc8(body)]))[8:-1]

    def identify(self, bf):
        expected = (b"BTFL", bytes((25, 12, 2))) if bf else (b"INAV", bytes((9, 0, 1)))
        actual = (self.call(2), self.call(3)[:3])
        board = self.call(4)[:4]
        require(actual == expected and board == b"SITL", f"Wrong host firmware {actual} / {board}")


def configure(msp):
    # The stock INAV SITL EEPROM has no receiver or motor mix. Only this temporary
    # process writes its local profile. Reboot to recalculate the motor count.
    msp.identify(False)
    rx = msp.call(44)
    require(len(rx) == 24 and rx[-1] == 0, "Expected factory RX profile")
    msp.call(45, rx[:-1] + bytes([2]))
    for i, row in enumerate(MIX):
        msp.call(0x1006, bytes([i]) + row)
    msp.call(250)


def demand(k):
    # 4 ms sensor ticks. Six signed stick pulses and six independent gyro pulses.
    rc = [1500, 1500, 1000, 1500] + [1000] * 12
    gyro = [0., 0., 0.]
    if 1500 <= k < 3700 or 4050 <= k < 5000:
        rc[4] = 2000
    if 1700 <= k < 3700 or 4300 <= k < 5000:
        rc[2] = 1400
    pulse, step = divmod(k - 1900, 150)
    if 0 <= pulse < 12 and step < 60:
        axis, sign = pulse // 2 % 3, 1 if pulse % 2 == 0 else -1
        if pulse < 6:
            rc[(0, 1, 3)[axis]] += 90 * sign
        else:
            gyro[axis] = math.radians(sign * 15)
    return rc, gyro


def replay(msp, udp, child, bf):
    if not bf:
        msp.identify(False)
        require(msp.call(44)[-1] == 2 and msp.call(0x1005)[:32] == b"".join(MIX), "INAV profile mismatch")
        msp.call(35, bytes((0, 0, 0, 32, 48)))
    rows = []
    gate = RcGate()
    cut = None
    start = time.monotonic()
    for k in range(6400):
        t = k * .004
        rc, gyro = demand(k)
        fresh = k >= 300 and k % 4 == 0 and not 4700 <= k < 5000
        if not k % 50:
            require(child.poll() is None, "Firmware process exited")
        if bf:
            if k == 300:
                msp.identify(True)
                msp.call(35, bytes((0, 0, 0, 32, 48)))
            if fresh:
                udp.sendto(struct.pack("<d16H", t, *rc), (HOST, 9004))
            udp.sendto(bf_fdm(t, bf_rates(gyro), (0, 0, -9.80665), (1., 0., 0., 0.), 101325.), (HOST, 9003))
            try:
                raw, peer = udp.recvfrom(64)
            except TimeoutError:
                if k >= 5:
                    raise
                continue
            require(peer[0] == HOST, "Foreign motor reply")
            motors = bf_motors(raw)
        else:
            if fresh:
                msp.call(200, struct.pack("<16H", *rc))
            axes = inav_axes(msp.exchange(inav_imu((0, 0, 9.80665), inav_rates(gyro), (21.5, 0, 42.7), 101325.)))
            if k % 4 == 0:
                pwm = struct.unpack("<8H", msp.call(104))
                require(not any(pwm[4:]) and all(1000 <= n <= 2000 for n in pwm[:4]), "Expected Quad X PWM")
                motors = tuple((n - 1000) / 1000 for n in pwm[:4])
        gated = gate.apply(k * 4, fresh, motors)
        if gate.tripped and cut is None:
            cut = k
        if k % 4 == 0 and k >= 400:
            rows.append((k, *motors, int(any(motors) if bf else axes.armed), *gated))
        time.sleep(max(0, start + t + .004 - time.monotonic()))
    require(cut == 4696 + 25, "Unexpected gate deadline")
    return rows


def run(exe, bf, work):
    port = 5761 if bf else 5760
    cmd = [exe] if bf else [exe, "--path=" + str(work / "profile.bin")]
    for setup in ([False] if bf else [True, False]):
        with (work / "console.log").open("ab") as log, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
            udp.settimeout(.15)
            if bf:
                udp.bind((HOST, 9002))
            with process(cmd, cwd=work, stdout=log, stderr=log) as child:
                time.sleep(2 if (bf or setup) else 5)
                owned(child, "tcp", port)
                if bf:
                    owned(child, "udp", 9003)
                    owned(child, "udp", 9004)
                with socket.create_connection((HOST, port), timeout=.75) as link, link.makefile("rb") as stream:
                    link.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                    msp = MSP(link, stream)
                    if setup:
                        configure(msp)
                    else:
                        return replay(msp, udp, child, bf)
        time.sleep(.25)


def characterize(rows):
    def section(a, b):
        return [r for r in rows if a <= r[0] < b]
    require([r[0] for r in rows] == list(range(400, 6400, 4)), "Incomplete trace")
    require(all(not any(r[1:]) for r in section(500, 1400) + section(3950, 4050)), "Normal disarm failed")
    require(all(r[1:5] == r[6:] for r in section(400, 4721)), "Early cutoff")
    require(all(not any(r[6:]) for r in section(4721, 6400)), "RC timeout or latch failed")
    require(all(r[5] and any(r[1:5]) for r in section(4500, 4700)), "Expected active throttle before gap")
    require(all(r[5] and any(r[1:5]) for r in section(1800, 3700)), "Lost virtual arming")
    outputs = {}
    for i in range(12):
        a = 1900 + 150*i
        def projected(row, axis):
            return sum(row[j+1] * mix[axis] for j, mix in enumerate(QUAD)) / 4
        delta = []
        for axis in range(3):
            base = statistics.median(projected(r, axis) for r in section(a - 21, a))
            value = statistics.median(projected(r, axis) for r in section(a + 25, a + 58))
            delta.append(round(value - base, 5))
        key = ("stick" if i < 6 else "gyro") + "-" + AXES[i // 2 % 3] + ("+" if i % 2 == 0 else "-")
        direction = (1 if i % 2 == 0 else -1) * (-1 if i in (6, 7) else 1)
        axis = i // 2 % 3
        require(direction * delta[axis] > .01, f"Wrong sign or weak response for {key} {delta}")
        require(max(range(3), key=lambda j: abs(delta[j])) == axis, f"Swapped axis for {key} {delta}")
        outputs[key] = delta
    return dict(responseDelta=outputs, gateTimeoutMs=100, gateLatched=True, normalDisarm=True,
                rawNonzeroAtGapEnd=bool(any(section(4980, 5000)[-1][1:5])),
                rawNonzeroAtEnd=bool(any(rows[-1][1:5])))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ["betaflight", "inav", "out"]:
        parser.add_argument("--" + flag, type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    results = {}
    for stack in ["betaflight", "inav"]:
        exe = getattr(args, stack).resolve(strict=True)
        with tempfile.TemporaryDirectory() as tmp:
            rows = run(exe, stack == "betaflight", Path(tmp))
        with (args.out / (stack + ".csv")).open("w", newline="") as f:
            csv.writer(f, lineterminator="\n").writerows([("tick4ms", "RR", "FR", "RL", "FL", "active", "gateRR", "gateFR", "gateRL", "gateFL"), *rows])
        result = characterize(rows)
        result["binarySha256"] = hashlib.sha256(exe.read_bytes()).hexdigest()
        results[stack] = result
        print(stack, result, flush=True)
    (args.out / "metrics.json").write_text(json.dumps(results, indent=2) + "\n")

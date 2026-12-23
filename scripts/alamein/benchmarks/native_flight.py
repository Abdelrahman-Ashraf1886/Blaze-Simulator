"""Linux SITL only. Fly the Blaze Quad X with Betaflight or INAV closing the rate loop.

Blaze owns the physics and produces the IMU. The firmware owns attitude estimation, rate PIDs and
mixing. The controller side sees simulated IMU readings and scripted RC only. Truth from
--emit-trace goes to the scorer and never to the firmware. The engine waits for every reply
(software lockstep in simulated time). The stock SITL builds read the host clock, which made runs
fail under load, so build both with the lockstep clock patches in scripts/alamein/firmware. The
bridge still paces each 4 ms step to 4 ms of wall time and records how far it slipped.
"""
import argparse
import csv
import hashlib
import json
import math
import select
import socket
import struct
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from native_mixer import HOST, MIX, MSP
from phase5 import ROOT, model, require
from phase6 import BINARY, FRAME, check, owned, process

sys.path.insert(0, str(ROOT / "scripts/alamein/firmware"))
from native_packets import RcGate, bf_fdm, bf_motors, bf_rates, crc8, inav_imu, inav_rates

# Firmware order is RR, FR, RL, FL. Vehicle motors are m1 FR, m2 RL, m3 FL, m4 RR.
CHANNELS = [2, 3, 4, 1]
G = 9.80665
AXES = ("roll", "pitch", "yaw")
# Body FLU sign of a positive stick: roll right (+x), nose down (+y), nose right (-z).
STICK_SIGN = (1, 1, -1)
RC_AXIS = (0, 1, 3)

# ---------------------------------------------------------------------------------------------
# Acceptance limits, frozen before the first scored flight. Do not tune them to a result.
# Yaw asks for less: this airframe's yaw torque is 5 mm x thrust, and a full +/-100 deg/s
# reversal cannot finish inside one pulse even with the mixer saturated (development runs).
SETPOINT_DPS = (100., 100., 60.)  # requested roll, pitch, yaw body rate of each pulse
PULSE_MS = 400             # one sign of a doublet
HOLD_MS = (250, 400)       # hold window inside a pulse
TRACKING = (0.8, 1.2)      # mean measured / setpoint in the hold window, sign included
CROSS_MAX_DPS = 20.        # peak rate on the two uncommanded axes during a doublet
SETTLE_AFTER_MS = 500      # after release
SETTLE_MAX_DPS = 5.        # every axis, over [release + 500, release + 1000] ms
ZERO_AFTER_DISARM_MS = 500  # INAV holds idle for its 250 ms switch_disarm_delay
MIN_ALTITUDE_M = 1.        # stays airborne through every doublet, or the rates mean nothing
# Ringing limits, added after review and before any retune. A doublet has three edges:
# 0 -> +S, +S -> -S (size 2S) and -S -> 0, where S is the requested rate of that axis.
PEAK_MAX = 1.3             # |commanded-axis rate| / S, from the first edge to release + 1000 ms
OVERSHOOT = .1             # of the edge size: S, 2S for the reversal, S
OVERSHOOTS_MAX = 1         # per edge, see overshoots()
# ---------------------------------------------------------------------------------------------

ARM_MS, CLIMB_MS, CLIMB_FOR_MS = 7000, 7600, 2000
FIRST_DOUBLET_MS, DOUBLET_GAP_MS = 10400, 2400
DOUBLETS = [FIRST_DOUBLET_MS + DOUBLET_GAP_MS * i for i in range(3)]
DISARM_MS = DOUBLETS[-1] + DOUBLET_GAP_MS
END_MS = DISARM_MS + 1000
RC_LOSS_MS, RC_END_MS = 11000, 17000  # separate run: stick link stops, sensors continue


def vehicle_model(position=(0., 0., .02), mode="calibrated", seed=42, scene=None):
    scene = scene or dict(ground=dict(friction=.65, restitution=.05), obstacles=[])
    data = model(scene, list(position), mode, seed)
    data["motorChannels"] = CHANNELS
    return data


def bf_setpoint_rc(dps, center=70., maximum=670.):
    """Stick offset in µs for Betaflight ACTUAL rates with zero expo (fc/rc.c applyActualRates):
    rate = d*center + (maximum - center)*d*|d|, with d = (rc - 1500) / 500."""
    a, b = maximum - center, center
    return round(500 * (-b + math.sqrt(b * b + 4 * a * dps)) / (2 * a))


def bf_rate_of(offset, center=70., maximum=670.):
    d = offset / 500
    return d * center + (maximum - center) * d * abs(d)


def pilot(ms, offset, throttle, rc_lost=False):
    """Scripted sticks: AETR, AUX1 arms. None means the RC link is silent."""
    if rc_lost and ms >= RC_LOSS_MS:
        return None
    climb, hover = throttle
    rc = [1500, 1500, 1000, 1500] + [1000] * 12
    if ARM_MS <= ms < DISARM_MS:
        rc[4] = 2000
    if CLIMB_MS <= ms < DISARM_MS:
        rc[2] = climb if ms < CLIMB_MS + CLIMB_FOR_MS else hover
    for axis, start in enumerate(DOUBLETS):
        if start <= ms < start + 2 * PULSE_MS:
            rc[RC_AXIS[axis]] += offset[axis] if ms < start + PULSE_MS else -offset[axis]
    return rc


def setpoint_dps(ms, rate):
    out = [0., 0., 0.]
    for axis, start in enumerate(DOUBLETS):
        if start <= ms < start + 2 * PULSE_MS:
            out[axis] = STICK_SIGN[axis] * rate[axis] * (1 if ms < start + PULSE_MS else -1)
    return out


@contextmanager
def engine(path, trace):
    """Real desktop engine with its truth trace redirected to a scorer-only file."""
    with tempfile.TemporaryFile() as log, trace.open("wb") as out:
        cmd = [BINARY, "--autopilot", "custom-sitl", "127.0.0.1:0", path, "--emit-trace"]
        with process(cmd, stdout=out, stderr=log) as child:
            deadline = time.monotonic() + 8
            while True:
                log.seek(0)
                text = log.read().decode()
                if "Waiting for custom SITL at 127.0.0.1:" in text and text.endswith("\n"):
                    break
                require(child.poll() is None and time.monotonic() < deadline, text or "SITL start timeout")
                time.sleep(.01)
            with socket.create_connection(("127.0.0.1", int(text.strip().split(":")[-1])), timeout=4) as link:
                link.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                with link.makefile("rb") as src:
                    yield link, src, child, log


def serve(path, work, step):
    """Run one v1 session. step(tick_ms, accel_flu, gyro_flu) returns (state, four channels).
    Returns the truth rows written by the engine."""
    trace = work / "truth.ndjson"
    with engine(path, trace) as (link, src, child, log):
        hello = check(src.read(FRAME.size), "H")
        link.sendall(seal(b"R", hello[3], 0, [0.] * 6, 128))
        while True:
            packet = src.read(FRAME.size)
            values = check(packet, "I")
            tick = values[4]
            state, channels = step(tick, values[5:8], values[8:11])
            link.sendall(seal(b"M", hello[3], tick, [*channels, 0., 0.], state))
            if state == 2:
                break
        code = child.wait(timeout=5)
        log.seek(0)
        require(code == 0, log.read().decode())
    return [json.loads(line) for line in trace.read_text().splitlines()]


def seal(kind, session, tick, values, flags):
    body = FRAME.pack(b"BZ", 1, ord(kind), session, tick, *values, flags, 0)[:-2]
    crc = 0xffff
    for byte in body:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ (0x1021 if crc & 0x8000 else 0)) & 0xffff
    return body + struct.pack("<H", crc)


class Pace:
    """One wall deadline per simulated interval. A late step shifts the schedule."""
    def __init__(self):
        self.next = None
        self.slipped = 0.

    def wait(self, seconds):
        now = time.monotonic()
        if self.next is None:
            self.next = now
        self.next += seconds
        if now > self.next:
            self.slipped += now - self.next
            self.next = now
        else:
            time.sleep(self.next - now)


class Betaflight:
    name, version, substeps = "betaflight", "2025.12.2", 4
    # Airframe tune, set over the CLI. The stock 5 inch gains oscillate on this 1 kg, 80 N
    # airframe fed at 250 Hz. Tuned on seed 42. Scored seeds are reported separately.
    tune = dict(p_roll=25, i_roll=40, d_roll=20, d_max_roll=20, f_roll=0,
                p_pitch=25, i_pitch=40, d_pitch=20, d_max_pitch=20, f_pitch=0,
                p_yaw=120, i_yaw=180, d_yaw=0, d_max_yaw=0, f_yaw=0)
    throttle = (1430, 1340)  # open loop climb, then about hover

    def __init__(self, exe, work, accel_map=None, rate_map=None):
        self.exe, self.work = exe, work
        # sitl.c updateState() negates accel xyz, gyro y and gyro z on the way in. Internal axes
        # are body FLU, so the packet carries -accel_flu and (x, -y, -z) rates.
        self.accel_map = accel_map or (lambda a: (-a[0], -a[1], -a[2]))
        self.rate_map = rate_map or bf_rates
        self.offset = [bf_setpoint_rc(v) for v in SETPOINT_DPS]
        self.rate = [bf_rate_of(o) for o in self.offset]

    def configure(self, msp):
        """MSP_SET_PID (202) and MSP_SET_PID_ADVANCED (95), read back before flight."""
        pid = bytearray(msp.call(112))
        advanced = bytearray(msp.call(94))
        for axis, name in enumerate(AXES):
            for k, gain in enumerate("pid"):
                key = f"{gain}_{name}"
                if key in self.tune:
                    pid[3 * axis + k] = self.tune[key]
            if f"f_{name}" in self.tune:
                struct.pack_into("<H", advanced, 32 + 2 * axis, self.tune[f"f_{name}"])
            if f"d_max_{name}" in self.tune:
                advanced[39 + axis] = self.tune[f"d_max_{name}"]
        msp.call(202, bytes(pid))
        msp.call(95, bytes(advanced))
        require(msp.call(112) == bytes(pid) and msp.call(94) == bytes(advanced), "Tune was not applied")

    @contextmanager
    def start(self):
        with (self.work / "firmware.log").open("ab") as log, \
                socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
            udp.bind((HOST, 9002))
            udp.setblocking(False)
            with process([self.exe], cwd=self.work, stdout=log, stderr=log) as child:
                time.sleep(2)
                owned(child, "tcp", 5761)
                owned(child, "udp", 9003)
                owned(child, "udp", 9004)
                with socket.create_connection((HOST, 5761), timeout=2) as link, link.makefile("rb") as stream:
                    link.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                    msp = MSP(link, stream)
                    msp.identify(True)
                    msp.call(35, bytes((0, 0, 0, 32, 48)))
                    self.configure(msp)
                    tuning = msp.call(111)
                    require((tuning[0], tuning[2], tuning[3], tuning[4]) == (7, 67, 67, 67),
                            f"Unexpected rate profile {tuning.hex()}")
                    self.child, self.udp, self.msp = child, udp, msp
                    self.motors = (0.,) * 4
                    self.pace = Pace()
                    self.replies = 0
                    yield self

    def exchange(self, tick, accel, gyro, rc):
        require(self.child.poll() is None, "Firmware process exited")
        got = []
        for k in range(self.substeps):
            seconds = (tick - 4 + 4 * (k + 1) / self.substeps) / 1000
            if rc is not None and k == 0:
                self.udp.sendto(struct.pack("<d16H", seconds, *rc), (HOST, 9004))
            self.udp.sendto(bf_fdm(seconds, self.rate_map(gyro), self.accel_map(accel), (1., 0., 0., 0.),
                                   101325.), (HOST, 9003))
            self.pace.wait(.004 / self.substeps)
            self.drain(got, 0)
        # Never let the plant run ahead of a starved firmware process.
        if not got:
            self.drain(got, 1. if tick >= 2000 else .01)
            require(got or tick < 2000, f"Betaflight gave no motor reply within 1 s at {tick} ms")
        # One reply per FDM packet. The motors hold the mean of this interval's replies, so a
        # derivative spike on a fresh 250 Hz gyro sample is neither dropped nor held for 4 ms.
        if got:
            self.motors = tuple(sum(m) / len(got) for m in zip(*got))
        self.replies += len(got)
        return self.motors

    def drain(self, got, timeout):
        while select.select([self.udp], [], [], timeout)[0]:
            raw, peer = self.udp.recvfrom(64)
            require(peer[0] == HOST, "Foreign motor reply")
            got.append(bf_motors(raw))
            timeout = 0

    def estimate(self):
        """Firmware's own roll, pitch (deg). Diagnostic only, sampled before and after flight."""
        roll, pitch, _ = struct.unpack("<3h", self.msp.call(108)[:6])
        return roll / 10, pitch / 10


class Inav:
    name, version = "inav", "9.0.1"
    throttle = (1430, 1362)
    # Stored with MSP2_COMMON_SET_SETTING (uint16). Tuned on seed 42 only.
    # looptime matches the 250 Hz simulator frames. In HITL mode gyroFilter() filters the value the
    # simulator wrote, in place: at the default 500 us loop the 60 Hz low pass moved once per frame
    # with a 500 us coefficient (about 7 Hz) and roll and pitch rang. See native_ringing.py.
    # Roll and pitch P is below the stock 40. Yaw needs more gain on this low-yaw-torque airframe.
    tune = dict(looptime=4000, mc_p_roll=22, mc_p_pitch=22, mc_p_yaw=200, mc_i_yaw=130)

    def __init__(self, exe, work, accel_map=None, rate_map=None, settings=None):
        self.exe, self.work = exe, work
        self.settings = {k: struct.pack("<H", v) for k, v in self.tune.items()} | (settings or {})
        # fc_msp.c writes the fields straight into acc.accADCf (g) and gyro.gyroADCf (deg/s).
        # INAV's Quad X table raises the rear motors for positive pitch, so internal +y is nose
        # down, the same as FLU +y.
        self.accel_map = accel_map or (lambda a: tuple(a))
        self.rate_map = rate_map or inav_rates
        self.offset = [bf_setpoint_rc(v) for v in SETPOINT_DPS]  # replaced from the rate profile
        self.rate = list(SETPOINT_DPS)

    @contextmanager
    def connect(self, child):
        with socket.create_connection((HOST, 5760), timeout=2) as link, link.makefile("rb") as stream:
            link.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            yield link, stream, MSP(link, stream)

    @contextmanager
    def start(self):
        cmd = [self.exe, "--path=" + str(self.work / "profile.bin")]
        with (self.work / "firmware.log").open("ab") as log:
            with process(cmd, cwd=self.work, stdout=log, stderr=log) as child:
                time.sleep(5)
                owned(child, "tcp", 5760)
                with self.connect(child) as (_, _, msp):
                    msp.identify(False)
                    rx = msp.call(44)
                    msp.call(45, rx[:-1] + bytes([2]))  # MSP receiver
                    for i, row in enumerate(MIX):
                        msp.call(0x1006, bytes([i]) + row)
                    for name, value in self.settings.items():
                        msp.call(0x1004, name.encode() + b"\0" + value)
                    msp.call(250)
            time.sleep(.25)
            with process(cmd, cwd=self.work, stdout=log, stderr=log) as child:
                time.sleep(5)
                owned(child, "tcp", 5760)
                with self.connect(child) as (link, _, msp):
                    msp.identify(False)
                    require(msp.call(44)[-1] == 2 and msp.call(0x1005)[:32] == b"".join(MIX),
                            "INAV profile mismatch")
                    msp.call(35, bytes((0, 0, 0, 32, 48)))
                    self.read_rates(msp)
                    self.child, self.link, self.msp = child, link, msp
                    self.pace = Pace()
                    self.motors, self.attitude, self.armed = (0.,) * 4, (0., 0.), False
                    yield self

    def read_rates(self, msp):
        """control_profile rates are stored in units of 10 deg/s. Expo 0 and no thrust curve:
        the stick is linear, rate = rates[axis] * 10 * (rc - 1500) / 500 (fc/fc_core.c)."""
        tuning = msp.call(111)
        expo = tuning[1], tuning[10]
        rates = [10 * v for v in tuning[2:5]]
        require(all(rates), f"Unexpected INAV rate profile {tuning.hex()}")
        self.expo = expo
        self.maximum = rates
        self.offset, self.rate = [], []
        for axis, maximum in enumerate(rates):
            e = expo[1 if axis == 2 else 0] / 100
            def curve(d, e=e, maximum=maximum):
                return maximum * d * (1 + e * (d * d - 1))
            low, high = 0., 1.
            for _ in range(40):
                mid = (low + high) / 2
                low, high = (mid, high) if curve(mid) < SETPOINT_DPS[axis] else (low, mid)
            offset = round(500 * low)
            self.offset.append(offset)
            self.rate.append(curve(offset / 500))

    def request(self, key, payload=b""):
        body = struct.pack("<BHH", 0, key, len(payload)) + payload
        return b"$X<" + body + bytes([crc8(body)])

    def reply(self):
        header = self.msp.stream.read(8)
        require(len(header) == 8 and header[:4] == b"$X>\0", "Missing MSP reply")
        key, size = struct.unpack_from("<HH", header, 4)
        data = self.msp.stream.read(size + 1)
        require(len(data) == size + 1 and crc8(header[3:] + data[:-1]) == data[-1], "Bad MSP reply")
        return key, data[:-1]

    def exchange(self, tick, accel, gyro, rc):
        require(self.child.poll() is None, "Firmware process exited")
        batch = self.request(200, struct.pack("<16H", *rc)) if rc is not None and tick % 20 == 0 else b""
        batch += inav_imu(self.accel_map(accel), self.rate_map(gyro), (21.5, 0., 42.7), 101325.)
        self.link.sendall(batch + self.request(104))
        keys = {}
        while 104 not in keys:
            key, data = self.reply()
            keys[key] = data
        sim = keys[0x201f]
        self.armed = bool(sim[8] & 64)
        roll, pitch = struct.unpack_from("<2h", sim, 13)
        self.attitude = roll / 10, pitch / 10
        pwm = struct.unpack("<8H", keys[104])
        require(not any(pwm[4:]) and all(1000 <= v <= 2000 for v in pwm[:4]), f"Expected Quad X PWM {pwm}")
        self.motors = tuple((v - 1000) / 1000 for v in pwm[:4])
        self.pace.wait(.004)
        return self.motors

    def estimate(self):
        return self.attitude


def euler_deg(q):
    """Roll and pitch (deg) of body-to-ENU [x,y,z,w]. Pitch positive nose down (+body y)."""
    x, y, z, w = q
    roll = math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
    pitch = math.asin(max(-1., min(1., 2 * (w * y - z * x))))
    return math.degrees(roll), math.degrees(pitch)


def fly(stack, work, rc_loss=None, seed=42):
    """One mission. rc_loss: None, "gated" (bench cutoff drives physics) or "raw"."""
    path = work / "model.json"
    path.write_text(json.dumps(vehicle_model(seed=seed)))
    rows, gate = [], RcGate()
    end = RC_END_MS if rc_loss else END_MS
    with stack.start() as fw:
        def step(tick, accel, gyro):
            t0 = time.monotonic()
            rc = pilot(tick, fw.offset, fw.throttle, bool(rc_loss))
            raw = fw.exchange(tick, accel, gyro, rc)
            gated = gate.apply(tick, rc is not None, raw)
            sent = gated if rc_loss == "gated" else raw
            rows.append(dict(ms=tick, rc=rc, raw=raw, gated=gated, applied=sent if tick > 4 else (0.,) * 4,
                             estimate=fw.estimate() if fw.name == "inav" else None,
                             exchange_us=(time.monotonic() - t0) * 1e6, host_s=t0))
            if tick >= end:
                return 2, [0.] * 4
            if tick == 4:
                return 0, [0.] * 4
            return 1, sent
        truth = serve(path, work, step)
        slipped = fw.pace.slipped
    by_ms = {r["ms"]: r for r in truth}
    require(len(by_ms) == len(truth), "Duplicate truth rows")
    # A truth row at ms is the state after the duties chosen for tick ms - 4.
    for row in rows:
        row["truth"] = by_ms.get(row["ms"] + 4)
    return rows, slipped


def percentiles(values):
    ordered = sorted(values)
    def at(p):
        return round(ordered[min(len(ordered) - 1, math.ceil(p * len(ordered)) - 1)], 1)
    return dict(p50=at(.5), p95=at(.95), p99=at(.99), max=round(ordered[-1], 1), count=len(ordered))


def timing(rows, slipped):
    period = [(b["host_s"] - a["host_s"]) * 1e6 for a, b in zip(rows, rows[1:])]
    wall = rows[-1]["host_s"] - rows[0]["host_s"]
    return dict(exchangeUs=percentiles([r["exchange_us"] for r in rows]), stepPeriodUs=percentiles(period),
                wallOverSimulated=round(wall / ((rows[-1]["ms"] - rows[0]["ms"]) / 1000), 4),
                scheduleSlipS=round(slipped, 3))


def flight_table(rows, rate):
    """[ms, setpoint xyz deg/s, measured truth xyz deg/s]."""
    return [(r["truth"]["ms"], *setpoint_dps(r["ms"], rate),
             *(math.degrees(v) for v in r["truth"]["rates_flu_radps"])) for r in rows if r["truth"]]


def overshoots(values, start, target, size):
    """Separate excursions beyond the target, in the direction of the step, by more than
    OVERSHOOT x size. An excursion ends when the rate comes back to that line or inside it."""
    direction = 1 if target > start else -1
    beyond = [direction * (v - target) > OVERSHOOT * size for v in values]
    return sum(now and not before for before, now in zip([False] + beyond, beyond))


def score(table, rows, rate):
    """Truth-only scorer. table rows: (ms, sp x, sp y, sp z, rate x, rate y, rate z)."""
    def window(a, b):
        found = [r for r in table if a < r[0] <= b]
        require(found, f"No data in {a}..{b} ms")
        return found
    checks, pulses = {}, {}
    for axis, start in enumerate(DOUBLETS):
        for half, sign in enumerate((1, -1)):
            a = start + half * PULSE_MS
            demand = STICK_SIGN[axis] * rate[axis] * sign
            hold = window(a + HOLD_MS[0], a + HOLD_MS[1])
            means = [sum(r[4 + j] for r in hold) / len(hold) for j in range(3)]
            ratio = means[axis] / demand
            name = AXES[axis] + ("+" if sign > 0 else "-")
            pulses[name] = dict(setpointDps=round(demand, 2), meanDps=[round(v, 2) for v in means],
                                ratio=round(ratio, 4))
            checks[name + " sign and dominant axis"] = (
                ratio > 0 and abs(means[axis]) == max(map(abs, means)))
            checks[name + " tracking"] = TRACKING[0] <= ratio <= TRACKING[1]
        during = window(start, start + 2 * PULSE_MS)
        cross = max(abs(r[4 + j]) for r in during for j in range(3) if j != axis)
        release = start + 2 * PULSE_MS
        settle = max(abs(v) for r in window(release + SETTLE_AFTER_MS, release + 1000) for v in r[4:7])
        pulses[AXES[axis] + " doublet"] = dict(crossPeakDps=round(cross, 2), settledPeakDps=round(settle, 2))
        checks[AXES[axis] + " cross axis"] = cross <= CROSS_MAX_DPS
        checks[AXES[axis] + " settles"] = settle < SETTLE_MAX_DPS
        top = STICK_SIGN[axis] * rate[axis]
        peak = max(abs(r[4 + axis]) for r in window(start, release + 1000))
        edges = ((start, start + PULSE_MS, 0, top), (start + PULSE_MS, release, top, -top),
                 (release, release + 1000, -top, 0))
        counts = [overshoots([r[4 + axis] for r in window(a, b)], old, new, abs(new - old))
                  for a, b, old, new in edges]
        pulses[AXES[axis] + " doublet"].update(peakDps=round(peak, 2), peakOverSetpoint=round(peak / rate[axis], 4),
                                               overshootsPerEdge=counts)
        checks[AXES[axis] + " peak"] = peak <= PEAK_MAX * rate[axis]
        checks[AXES[axis] + " ringing"] = max(counts) <= OVERSHOOTS_MAX
    after = [r for r in rows if r["ms"] >= DISARM_MS + ZERO_AFTER_DISARM_MS]
    checks["zero motors after disarm"] = bool(after) and not any(v for r in after for v in r["applied"])
    armed = [r for r in rows if CLIMB_MS + 500 <= r["ms"] < DISARM_MS]
    checks["motors driven while armed"] = all(any(r["applied"]) for r in armed)
    flown = [r["truth"]["position_enu_m"][2] for r in rows
             if FIRST_DOUBLET_MS <= r["ms"] < DISARM_MS and r["truth"]]
    checks["airborne through the doublets"] = bool(flown) and min(flown) > MIN_ALTITUDE_M
    return dict(minAltitudeM=round(min(flown), 2) if flown else None, pulses=pulses, checks=checks, passed=all(checks.values()))


def rc_summary(rows):
    lost = [r for r in rows if r["ms"] >= RC_LOSS_MS]
    last = lost[-1]
    def first_zero(key):
        for r in lost:
            if not any(r[key]) and all(not any(x[key]) for x in lost if x["ms"] >= r["ms"]):
                return r["ms"] - RC_LOSS_MS
        return None
    return dict(lossAtMs=RC_LOSS_MS, endMs=last["ms"], rawZeroForGoodAfterMs=first_zero("raw"),
                gatedZeroForGoodAfterMs=first_zero("gated"), rawAtEnd=[round(v, 4) for v in last["raw"]],
                gatedAtEnd=list(last["gated"]),
                rawAt={ms: [round(v, 4) for v in next(r for r in lost if r["ms"] >= RC_LOSS_MS + ms)["raw"]]
                       for ms in (100, 500, 1000, 2000, 4000)})


def write_trace(path, rows, rate):
    with path.open("w", newline="") as fp:
        out = csv.writer(fp, lineterminator="\n")
        out.writerow("ms rc_roll rc_pitch rc_throttle rc_yaw rc_aux1 sp_x_dps sp_y_dps sp_z_dps "
                     "wx_dps wy_dps wz_dps truth_roll_deg truth_pitch_deg truth_up_m "
                     "raw_RR raw_FR raw_RL raw_FL gate_RR gate_FR gate_RL gate_FL exchange_us".split())
        for r in rows:
            t = r["truth"]
            if not t:
                continue
            rc = r["rc"] and [*r["rc"][:5]] or [""] * 5
            out.writerow([t["ms"], *rc, *(round(v, 3) for v in setpoint_dps(r["ms"], rate)),
                          *(round(math.degrees(v), 3) for v in t["rates_flu_radps"]),
                          *(round(v, 3) for v in euler_deg(t["quaternion_xyzw"])),
                          round(t["position_enu_m"][2], 3), *(round(v, 4) for v in r["raw"]),
                          *(round(v, 4) for v in r["gated"]), round(r["exchange_us"])])


def estimator_error(rows):
    """Firmware attitude against truth while armed (INAV reports it every step)."""
    errors = [abs(e - t) for r in rows if r["estimate"] and r["truth"] and CLIMB_MS < r["ms"] < DISARM_MS
              for e, t in zip(r["estimate"], euler_deg(r["truth"]["quaternion_xyzw"]))]
    return round(max(errors), 2) if errors else None


def run_stack(cls, exe, out, seeds, skip_rc, **maps):
    result = dict(build=cls.version, binarySha256=hashlib.sha256(exe.read_bytes()).hexdigest(),
                  pilotInput="simulated P05 IMU (calibrated) and scripted RC. No truth, no attitude injection",
                  flights={})
    for seed in seeds:
        with tempfile.TemporaryDirectory() as folder:
            stack = cls(exe, Path(folder), **maps)
            rows, slipped = fly(stack, Path(folder), seed=seed)
        table = flight_table(rows, stack.rate)
        entry = score(table, rows, stack.rate)
        entry.update(timing=timing(rows, slipped), peakAttitudeEstimateErrorDeg=estimator_error(rows),
                     maxAltitudeM=round(max(r["truth"]["position_enu_m"][2] for r in rows if r["truth"]), 2),
                     setpointDps=[round(v, 2) for v in stack.rate], stickOffsetUs=stack.offset,
                     firmwareSettings=stack.tune,
                     throttleUs=list(stack.throttle))
        result["flights"][str(seed)] = entry
        write_trace(out / f"{cls.name}-seed{seed}.csv", rows, stack.rate)
        print(cls.name, seed, json.dumps(dict(passed=entry["passed"], pulses=entry["pulses"],
                                              timing=entry["timing"],
                                              failed=[k for k, v in entry["checks"].items() if not v])), flush=True)
    for mode in () if skip_rc else ("gated", "raw"):
        with tempfile.TemporaryDirectory() as folder:
            stack = cls(exe, Path(folder))
            rows, slipped = fly(stack, Path(folder), rc_loss=mode)
        entry = rc_summary(rows)
        entry["timing"] = timing(rows, slipped)
        result["rcLoss_" + mode] = entry
        write_trace(out / f"{cls.name}-rcloss-{mode}.csv", rows, stack.rate)
        print(cls.name, "rc loss", mode, json.dumps(entry), flush=True)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--betaflight", type=Path, help="Pinned SITL built with USE_IMU_CALC, no virtual GPS")
    parser.add_argument("--inav", type=Path, help="Pinned INAV SITL binary")
    parser.add_argument("--seeds", type=int, nargs="+", default=[42])
    parser.add_argument("--skip-rc-loss", action="store_true")
    parser.add_argument("--wrong-pitch", action="store_true",
                        help="negative control: send the old, wrong pitch gyro sign. The flight must fail")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    summary = args.out / "metrics.json"
    results = json.loads(summary.read_text()) if summary.exists() else {}
    for cls, exe in ((Betaflight, args.betaflight), (Inav, args.inav)):
        if exe:
            maps = {}
            if args.wrong_pitch:  # the mapping used before this fix
                old = (lambda g: (g[0], g[1], -g[2])) if cls is Betaflight else (lambda g: (g[0], -g[1], g[2]))
                maps = dict(rate_map=old)  # body rates stay in rad/s, as bf_rates and inav_rates take them
            results[cls.name] = run_stack(cls, exe.resolve(strict=True), args.out, args.seeds,
                                          args.skip_rc_loss or args.wrong_pitch, **maps)
    summary.write_text(json.dumps(results, indent=2) + "\n")
    return 0 if all(f["passed"] for r in results.values() for f in r["flights"].values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())

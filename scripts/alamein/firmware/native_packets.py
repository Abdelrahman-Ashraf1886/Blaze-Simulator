"""Offline packet codecs for two pinned SITL candidates. No devices or network.
The packet encoders expect values in the target's axes. See firmware-support.md.
"""
from dataclasses import dataclass
import math
import struct


def _triple(values):
    if len(values) != 3 or not all(math.isfinite(v) for v in values):
        raise ValueError("expected three finite components")
    return values


def bf_rates(flu):
    """SITL negates packet pitch and yaw on the way in. The internal axes are body FLU:
    positive pitch is nose down, as the Quad X table raises the rear motors for it."""
    x, y, z = _triple(flu)
    return x, -y, -z


def inav_rates(flu):
    """INAV reads the payload straight into body FLU rates, positive pitch nose down."""
    return tuple(_triple(flu))


class RcGate:
    """One virtual session. Only a new instance can resume after an RC timeout."""
    def __init__(self):
        self.last_rc = None
        self.previous = None
        self.tripped = False

    def apply(self, ms, fresh, motors):
        if (not isinstance(ms, int) or ms < 0 or
                self.previous is not None and ms <= self.previous or
                len(motors) != 4 or not all(0 <= x <= 1 for x in motors)):
            self.tripped = True
            raise ValueError("Invalid mixer sample")
        self.previous = ms
        # Check age before accepting a new packet. A long pause must still trip.
        if self.last_rc is not None and ms - self.last_rc >= 100:
            self.tripped = True
        if fresh:
            self.last_rc = ms
        return (0.,) * 4 if self.tripped or self.last_rc is None else tuple(motors)


# Betaflight 2025.12.2. Normal Quad X, USE_VIRTUAL_GPS disabled.
# Fixed 18-double host layout. The active bench uses injected level attitude.
def bf_fdm(seconds, gyro_rpy, accel_body, attitude_wxyz, pressure_pa):
    if (not math.isfinite(seconds) or seconds < 0 or not math.isfinite(pressure_pa)
            or pressure_pa <= 0 or len(attitude_wxyz) != 4
            or not math.isclose(math.hypot(*attitude_wxyz), 1.0, abs_tol=1e-5)):
        raise ValueError("invalid FDM time, pressure or quaternion")
    return struct.pack("<18d", seconds, *_triple(gyro_rpy), *_triple(accel_body),
                       *attitude_wxyz, *([0.] * 6), pressure_pa)


def bf_motors(packet):
    """Undo the target's UDP 9002 reordering. No 3D/reverse-thrust interpretation."""
    if len(packet) != 16:
        raise ValueError("expected four Betaflight normalized motor values")
    m2, m3, m4, m1 = struct.unpack("<4f", packet)
    channels = m1, m2, m3, m4
    if not all(0 <= x <= 1 for x in channels):
        raise ValueError("unsupported motor range")
    return channels


# INAV 9.0.1, native MSPv2, SIMULATOR_MSP_VERSION 2.
SIMULATOR = 0x201f


def crc8(data):
    crc = 0
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = ((crc << 1) ^ (0xd5 if crc & 0x80 else 0)) & 255
    return crc


def _counts(values, scale):
    result = [round(x * scale) for x in _triple(values)]
    if any(x < -32768 or x > 32767 for x in result):
        raise ValueError("measurement exceeds signed simulator field")
    return result


def inav_imu(accel, gyro, mag_ut, pressure_pa, *, report_loss=False):
    """Use measured IMU. GPS slot is either skipped or explicitly invalid."""
    if not 0 < pressure_pa <= 2147483647:
        raise ValueError("invalid pressure")
    flags = 1 | 8 | (16 if report_loss else 0)
    # GPS block 24 bytes, bypassed attitude 6 bytes. No battery/airspeed extensions.
    payload = struct.pack("<BB24x6x3h3hi3h", 2, flags, *_counts(accel, 1000/9.80665),
                          *_counts(gyro, 16 * 180 / math.pi), round(pressure_pa), *_counts(mag_ut, 20))
    body = struct.pack("<BHH", 0, SIMULATOR, len(payload)) + payload
    return b"$X<" + body + bytes([crc8(body)])


@dataclass(frozen=True)
class AxisReply:
    roll: int
    pitch: int
    yaw: int
    throttle: int
    armed: bool


def inav_axes(packet):
    """Read only the control prefix. Keep display bytes outside the mixer."""
    if len(packet) < 30 or packet[:4] != b"$X>\0":
        raise ValueError("expected INAV simulator reply")
    command, size = struct.unpack_from("<HH", packet, 4)
    if command != SIMULATOR or size + 9 != len(packet) or packet[-1] != crc8(packet[3:-1]):
        raise ValueError("bad MSP command, length or checksum")
    roll, pitch, yaw, throttle, status = struct.unpack_from("<4hB", packet, 8)
    if status & 128:
        raise ValueError("airplane reply outside Quad X profile")
    return AxisReply(roll, pitch, yaw, throttle, bool(status & 64))

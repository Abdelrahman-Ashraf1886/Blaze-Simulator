"""Offline encoding/decoding checks only. No upstream firmware runs here."""
import math
import struct
import unittest

from native_packets import RcGate, bf_rates, inav_rates
from native_packets import AxisReply, bf_fdm, bf_motors, crc8, inav_axes, inav_imu

ZERO = (0., 0., 0.)


class Bench(unittest.TestCase):
    def test_flu_rates(self):
        self.assertEqual(bf_rates((1, 2, 3)), (1, 2, -3))
        self.assertEqual(inav_rates((1, 2, 3)), (1, -2, 3))

    def test_timeout_latches(self):
        gate = RcGate()
        on, off = (.25,) * 4, (0.,) * 4
        self.assertEqual(gate.apply(0, False, on), off)
        self.assertEqual(gate.apply(4, True, on), on)
        self.assertEqual(gate.apply(103, False, on), on)
        self.assertEqual(gate.apply(104, False, on), off)
        self.assertEqual(gate.apply(108, True, on), off)
        restarted = RcGate()
        self.assertEqual(restarted.apply(0, True, on), on)
        self.assertEqual(restarted.apply(105, True, on), off)

    def test_reject_rewind_and_invalid_motors(self):
        for ms, value in [(0, .5), (4, 1.1), (4, float("nan"))]:
            gate = RcGate()
            gate.apply(0, True, (.1,) * 4)
            with self.assertRaises(ValueError):
                gate.apply(ms, True, (value,) * 4)
            self.assertEqual(gate.apply(8, True, (.1,) * 4), (0.,) * 4)


class Betaflight(unittest.TestCase):
    def test_fdm_offsets_and_units(self):
        packet = bf_fdm(.004, (.1, -.2, .3), (0., 0., -9.80665), (1., 0., 0., 0.), 101325.)
        self.assertEqual(len(packet), 144)
        self.assertEqual(struct.unpack_from("<4d", packet), (.004, .1, -.2, .3))
        self.assertEqual(struct.unpack_from("<2d", packet, 48), (-9.80665, 1.))
        self.assertEqual(packet[88:136], bytes(48))
        self.assertEqual(struct.unpack_from("<d", packet, 136), (101325.,))
        with self.assertRaises(ValueError):
            bf_fdm(.004, ZERO, ZERO, (0.,) * 4, 101325.)

    def test_numbered_channels(self):
        for channel in range(4):
            network = [0.] * 4
            network[(channel - 1) % 4] = .75
            self.assertEqual(bf_motors(struct.pack("<4f", *network)).index(.75), channel)

    def test_reject_bad_output(self):
        for packet in [bytes(15), bytes(68)] + [struct.pack("<4f", bad, *ZERO)
                                                for bad in (math.nan, math.inf, -.01, 1.01)]:
            with self.assertRaises(ValueError):
                bf_motors(packet)


class Inav(unittest.TestCase):
    def test_native_msp_and_scales(self):
        self.assertEqual(crc8(b"123456789"), 0xbc)
        packet = inav_imu((0, 0, 9.80665), (math.pi/2, 0, -math.pi), (1, 2, -3), 101325)
        self.assertEqual(packet[:10], b"$X<\x00\x1f\x20\x36\x00\x02\x09")
        self.assertEqual(len(packet), 63)
        self.assertEqual(packet[10:40], bytes(30))
        self.assertEqual(struct.unpack_from("<6hi3h", packet, 40),
                         (0, 0, 1000, 1440, 0, -2880, 101325, 20, 40, -60))
        self.assertEqual(crc8(packet[3:]), 0)

    def test_no_fix_and_overflow(self):
        packet = inav_imu(ZERO, ZERO, ZERO, 101325, report_loss=True)
        self.assertEqual(packet[9:12], bytes([0x19, 0, 0]))
        with self.assertRaises(ValueError):
            inav_imu(ZERO, (100, 0, 0), ZERO, 101325)

    def test_control_axes_and_corruption(self):
        # Synthetic response with debug and attitude placeholders, no OSD payload.
        body = bytes.fromhex("00 1f 20 15 00") + struct.pack("<4hB", 100, -50, 25, 200, 64)
        body += bytes(10) + b"\xff\x00"
        packet = b"$X>" + body + bytes([crc8(body)])
        self.assertEqual(inav_axes(packet), AxisReply(100, -50, 25, 200, True))
        for i in range(len(packet)):
            bad = bytearray(packet)
            bad[i] ^= 1
            with self.assertRaises(ValueError):
                inav_axes(bad)


if __name__ == "__main__":
    unittest.main()

"""Synthetic bounds, processing and Rust parity checks for the AI-IO benchmark."""

from compression import zstd
import hashlib
from pathlib import Path
import struct
import tempfile
import unittest
import zlib

import numpy as np
from scipy.signal import butter

from ai_io_mcap import read_bag, verify_archive
from s03_ai_io import engine_plain, filtered_runs, fit_quadratic, interpolate, runs
from s03_output import BINARY, ROOT


def pack(fmt, *values):
    return struct.pack("<" + fmt, *values)


def blob(value, size="I"):
    return pack(size, len(value)) + value


def record(op, payload):
    return pack("B", op) + blob(payload, "Q")


def header(seconds, nanos, name):
    return pack("iI", seconds, nanos) + blob(name + b"\0")


def pad(data, alignment):
    return data + bytes(-len(data) % alignment)


def fixture(compression):
    chunks = b""
    date = 1755575373
    imu = pad(header(date, 12, b"imu_frame"), 8) + pack(
        "37d", *([0, 0, 0, 1] + [0]*9 + [2, 3, 4] + [0]*9 + [5, 6, 7] + [0]*9))
    pose = pad(pad(header(date, 34, b"world"), 4) + blob(b"\0"), 8) + pack(
        "85d", *([8, 9, 10, 0, 0, 0, 1] + [0]*36 + [11, 12, 13, 14, 15, 16] + [0]*36))
    esc = pad(header(0, 0, b""), 4) + pack("I", 4)
    for i in range(4):
        esc = pad(esc, 4) + header(date, 56 + i, b"")
        esc = pad(esc, 4) + pack("iff", 1000 + i, 15.5, 0.5)
    for channel, (topic, schema, payload) in enumerate((
        (b"/mavros/imu/data", b"sensor_msgs/msg/Imu", imu),
        (b"/mavros/esc", b"mavros_msgs/msg/ESCStatus", esc),
        (b"/odom/global", b"nav_msgs/msg/Odometry", pose),
    ), start=1):
        chunks += record(3, pack("H", channel) + blob(schema) + blob(b"ros2msg") + blob(b""))
        chunks += record(4, pack("HH", channel, channel) + blob(topic) + blob(b"cdr") + blob(b""))
        chunks += record(5, pack("HIQQ", channel, 0, date * 10**9 + 100, 0) + b"\0\1\0\0" + payload)
    compressed = zstd.compress(chunks) if compression == b"zstd" else chunks
    chunk = pack("QQQI", 0, 0, len(chunks), zlib.crc32(chunks)) + blob(compression) + blob(compressed, "Q")
    data = b"\x89MCAP0\r\n" + record(1, blob(b"ros2") + blob(b"synthetic")) + record(6, chunk)
    return (data + record(15, pack("I", zlib.crc32(data))) + record(2, pack("QQI", 0, 0, 0))
            + b"\x89MCAP0\r\n")


class McapTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory(dir=ROOT))
        self.path = Path(directory) / "synthetic.mcap"

    def test_round_trip_chunk_raw_and_zstd(self):
        for mode, expected in ((b"", ["none"]), (b"zstd", ["zstd"])):
            with self.subTest(mode=mode):
                self.path.write_bytes(fixture(mode))
                topics, compression = read_bag(self.path)
                self.assertEqual(compression, expected)
                imu, esc, pose = (topics[k] for k in ("imu", "esc", "pose"))
                np.testing.assert_array_equal(imu.values[0], [0, 0, 0, 1, 2, 3, 4, 5, 6, 7])
                np.testing.assert_array_equal(esc.values[0, :12], [1000, 1001, 1002, 1003] + [15.5]*4 + [.5]*4)
                np.testing.assert_array_equal(esc.values[0, 12:], [1, 1, 2, 3])
                np.testing.assert_array_equal(pose.values[0], [8, 9, 10, 0, 0, 0, 1, 11, 12, 13, 14, 15, 16])
                self.assertEqual(int(imu.stamp[0]) % 10**9, 12)
                self.assertEqual(int(esc.stamp[0]) % 10**9, 56)
                self.assertEqual(int(pose.stamp[0]) % 10**9, 34)
                self.assertEqual(int(esc.log[0]) % 10**9, 100)

    def test_refuses_unknown_compression(self):
        self.path.write_bytes(fixture(b"lz4"))
        with self.assertRaisesRegex(ValueError, "Unsupported MCAP compression"):
            read_bag(self.path)

    def test_refuses_truncated_file_or_corrupt_chunk(self):
        data = fixture(b"")
        corrupted = data.replace(b"imu_frame\0", b"IMU_FRAME\0")
        for value in (data[:-1], data[:99], corrupted):
            with self.subTest(length=len(value)):
                self.path.write_bytes(value)
                with self.assertRaises(ValueError):
                    read_bag(self.path)

    def test_refuses_wrong_archive_hash(self):
        data = fixture(b"")
        self.path.write_bytes(data)
        verify_archive(self.path, len(data), hashlib.sha256(data).hexdigest())
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            verify_archive(self.path, len(data), "0"*64)


class ProcessingTest(unittest.TestCase):
    def test_interpolation_does_not_bridge_any_topic_gap_or_extrapolate(self):
        grid = np.arange(-1, 14)
        masks = []
        for stamps in ([0, 2, 7, 9, 11, 13], [0, 2, 4, 9, 11, 13], [0, 2, 4, 6, 11, 13]):
            stamps = np.asarray(stamps)
            values, valid = interpolate(stamps, stamps[:, None], grid, max_gap=2)
            np.testing.assert_array_equal(values[valid, 0], grid[valid])
            self.assertTrue(np.isnan(values[~valid]).all())
            masks.append(valid)
        np.testing.assert_array_equal(grid[np.logical_and.reduce(masks)], [0, 1, 2, 11, 12, 13])

    def test_filter_cannot_cross_a_gap(self):
        values = np.r_[np.zeros(200), np.nan, np.full(200, 10.)]
        segments = runs(np.isfinite(values), 100)
        result = filtered_runs(values, segments, butter(4, 10, fs=400, output="sos"), 15)
        np.testing.assert_allclose(result[:200], 0., atol=1e-12)
        np.testing.assert_allclose(result[201:], 10., atol=1e-12)
        self.assertTrue(np.isnan(result[200]))

    def test_known_kt_and_engine_plain_equality(self):
        inputs = np.array([[200, 301, 420, 500, 1, 2, 3, .1, .2, .3],
                           [612, 720, 777, 340, 8, -5, 4, .4, .5, .2]])
        x = np.square(inputs[:, :4]).sum(axis=1)
        target = 1.23e-6 * x
        kt = fit_quadratic(x, target)
        self.assertAlmostEqual(kt, 1.23e-6, places=16)
        predicted, difference = engine_plain(BINARY, kt, inputs)
        np.testing.assert_allclose(predicted, target, rtol=0, atol=1e-10)
        self.assertLessEqual(difference, 1e-10)


if __name__ == "__main__":
    unittest.main()

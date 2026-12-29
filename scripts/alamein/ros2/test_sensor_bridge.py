"""Unit tests for sensor_bridge without ROS 2 installed."""
import copy
import math
from pathlib import Path
import struct
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sensor_bridge import SensorCursor, lidar_messages, messages, simulation_time_us


def sample_lidar_row():
    return dict(lidar=dict(
        version=1,
        scan=0,
        profile="scan-16",
        frame="lidar_link",
        start_us=1234567,
        period_us=100000,
        mount=dict(position_m=[0.0, 0.0, 0.05], sensor_to_flu_xyzw=[0.0, 0.0, 0.0, 1.0]),
        limits_m=[0.1, 40.0],
        elevations_rad=[-0.25, 0.35],
        azimuths_rad=[0.0, 0.5, -0.4],
        column_offset_us=[0, 250, 750],
        ranges_m=[2.5, None, None, 10.0, None, 0.1],
        status="HNUHCH",
    ))


class DeliveryTests(unittest.TestCase):
    def test_late_gnss_uses_receipt_clock_and_acquisition_header(self):
        cursor = SensorCursor()
        imu = dict(event=dict(sensor="imu", sample_ms=120, delivery_ms=120), receipt_ms=120)
        row = dict(event=dict(sensor="gnss", sample_ms=100, delivery_ms=180, fix=None),
                   receipt_ms=185)
        self.assertTrue(cursor.accept(imu))
        self.assertTrue(cursor.accept(row))
        self.assertEqual(simulation_time_us(row), 185000)
        self.assertEqual(dict(messages(row))["fix"]["header"]["stamp"],
                         dict(sec=0, nanosec=100000000))
        self.assertFalse(cursor.accept(row))
        self.assertFalse(cursor.accept(dict(row, event=dict(row["event"], sample_ms=90))))
        self.assertTrue(SensorCursor().accept(row))
        self.assertEqual(simulation_time_us(sample_lidar_row()), 1334567)

    def test_held_packet_with_new_id_is_suppressed_and_gap_stays_empty(self):
        cursor = SensorCursor()
        def row(acquisition, delivery, identifier):
            return dict(event=dict(sensor="gnss", id=identifier, sample_ms=acquisition,
                                   device_us=acquisition * 1000 + 2000,
                                   delivery_ms=delivery, fix=None), receipt_ms=delivery)
        stream = [row(100, 180, 1), row(100, 280, 2), row(400, 480, 4)]
        self.assertEqual([r["event"]["sample_ms"] for r in stream if cursor.accept(r)], [100, 400])

    def test_invalid_delivery_cannot_poison_next_sample(self):
        cursor = SensorCursor()
        for a, d, r in [(True, 1, 1), (0, 1, 1), (10, 9, 11), (10, 15, 11),
                        (10, 10, 10.0), (10, 10, (1 << 31) * 1000)]:
            with self.subTest(a=a, d=d, r=r), self.assertRaises(ValueError):
                cursor.accept(dict(event=dict(sensor="imu", sample_ms=a, delivery_ms=d),
                                   receipt_ms=r))
        self.assertTrue(cursor.accept(dict(event=dict(sensor="imu", sample_ms=1, delivery_ms=1),
                                           receipt_ms=1)))


class CameraTriggerTests(unittest.TestCase):
    def test_trigger_keeps_the_acquisition_stamp(self):
        row = dict(event=dict(sensor="camera", sample_ms=1034, delivery_ms=1034, frame=31, late_us=667), receipt_ms=1034)
        self.assertTrue(SensorCursor().accept(row))
        self.assertEqual(dict(messages(row)), dict(camera_trigger=dict(
            stamp=dict(sec=1, nanosec=34_000_000), frame_id="camera_link")))


class DatumTests(unittest.TestCase):
    def fix(self, **extra):
        event = dict(sensor="gnss", sample_ms=100, delivery_ms=180,
                     fix=dict(variance_m2=[1, 1, 4], velocity_enu_mps=[0, 0, 0]))
        return dict(event=event, receipt_ms=180, lla_deg_deg_amsl_m=[30.0, 29.0, 98.08], **extra)

    def altitude(self, row, geoid_m=None):
        return dict(messages(row, geoid_m))["fix"]["altitude"]

    def test_navsatfix_is_ellipsoidal_and_never_passes_amsl_off_as_it(self):
        self.assertTrue(math.isnan(self.altitude(self.fix())))
        self.assertAlmostEqual(self.altitude(self.fix(), 15.0), 113.08)
        self.assertAlmostEqual(self.altitude(self.fix(geoid_undulation_m=15.0)), 113.08)
        self.assertAlmostEqual(self.altitude(self.fix(geoid_undulation_m=-20.0), -20.0), 78.08)
        with self.assertRaises(ValueError):
            self.altitude(self.fix(geoid_undulation_m=15.0), 14.0)


class LidarBridgeTest(unittest.TestCase):
    def test_organized_cloud_fields_and_packing(self):
        row = sample_lidar_row()
        d = row["lidar"]
        items = list(lidar_messages(row))
        self.assertEqual(len(items), 1)
        key, cloud = items[0]
        self.assertEqual(key, "points")

        stamp = cloud["header"]["stamp"]
        self.assertEqual(cloud["header"]["frame_id"], "lidar_link")
        self.assertEqual(stamp, dict(sec=1, nanosec=234567000))
        self.assertIs(type(stamp["sec"]), int)
        self.assertIs(type(stamp["nanosec"]), int)

        self.assertEqual(cloud["height"], 2)
        self.assertEqual(cloud["width"], 3)
        self.assertFalse(cloud["is_bigendian"])
        self.assertEqual(cloud["point_step"], 20)
        self.assertEqual(cloud["row_step"], 60)
        self.assertFalse(cloud["is_dense"])
        self.assertEqual(cloud["fields"], [
            dict(name="x", offset=0, datatype=7, count=1),
            dict(name="y", offset=4, datatype=7, count=1),
            dict(name="z", offset=8, datatype=7, count=1),
            dict(name="t", offset=12, datatype=6, count=1),
            dict(name="ring", offset=16, datatype=4, count=1),
            dict(name="status", offset=18, datatype=2, count=1),
        ])

        data = cloud["data"]
        self.assertIsInstance(data, bytes)
        self.assertEqual(len(data), 2 * 3 * 20)

        channels = len(d["elevations_rad"])
        columns = len(d["azimuths_rad"])
        for ch in range(channels):
            el = d["elevations_rad"][ch]
            for col in range(columns):
                idx = ch * columns + col
                beam = col * channels + ch
                x, y, z, t, ring, status_code = struct.unpack_from("<fffIHBx", data, idx * 20)
                self.assertEqual(data[idx * 20 + 19], 0)
                self.assertEqual(t, d["column_offset_us"][col] * 1000)
                self.assertEqual(ring, ch)
                self.assertEqual(status_code, ord(d["status"][beam]))
                if d["status"][beam] == "H":
                    r = d["ranges_m"][beam]
                    az = d["azimuths_rad"][col]
                    self.assertTrue(math.isclose(x, r * math.cos(el) * math.cos(az), rel_tol=1e-6, abs_tol=1e-6))
                    self.assertTrue(math.isclose(y, r * math.cos(el) * math.sin(az), rel_tol=1e-6, abs_tol=1e-6))
                    self.assertTrue(math.isclose(z, r * math.sin(el), rel_tol=1e-6, abs_tol=1e-6))
                else:
                    self.assertTrue(math.isnan(x))
                    self.assertTrue(math.isnan(y))
                    self.assertTrue(math.isnan(z))

    def test_dense_when_all_hits(self):
        row = sample_lidar_row()
        row["lidar"]["ranges_m"] = [0.1, 1.0, 2.0, 5.0, 10.0, 40.0]
        row["lidar"]["status"] = "HHHHHH"
        _, cloud = next(lidar_messages(row))
        self.assertTrue(cloud["is_dense"])
        for idx in range(6):
            x, y, z, _, _, status_code = struct.unpack_from("<fffIHBx", cloud["data"], idx * 20)
            self.assertTrue(math.isfinite(x) and math.isfinite(y) and math.isfinite(z))
            self.assertEqual(status_code, ord("H"))

    def test_validation_errors(self):
        cases = [
            ("bad_version", dict(version=2)),
            ("bool_version", dict(version=True)),
            ("float_version", dict(version=1.0)),
            ("short_ranges", dict(ranges_m=[2.5, None, None, 10.0, None])),
            ("long_ranges", dict(ranges_m=[2.5, None, None, 10.0, None, 0.1, None])),
            ("short_status", dict(status="HNUHC")),
            ("long_status", dict(status="HNUHCHH")),
            ("short_offsets", dict(column_offset_us=[0, 250])),
            ("long_offsets", dict(column_offset_us=[0, 250, 750, 1000])),
            ("invalid_status_char", dict(status="XNUHCH")),
            ("lowercase_status_char", dict(status="hNUHCH")),
            ("hit_none", dict(ranges_m=[None, None, None, 10.0, None, 0.1])),
            ("hit_nan", dict(ranges_m=[math.nan, None, None, 10.0, None, 0.1])),
            ("hit_inf", dict(ranges_m=[math.inf, None, None, 10.0, None, 0.1])),
            ("hit_neg_inf", dict(ranges_m=[-math.inf, None, None, 10.0, None, 0.1])),
            ("hit_below_min", dict(ranges_m=[0.09, None, None, 10.0, None, 0.1])),
            ("hit_above_max", dict(ranges_m=[40.1, None, None, 10.0, None, 0.1])),
            ("hit_bool", dict(ranges_m=[True, None, None, 10.0, None, 0.1])),
            ("miss_n_with_range", dict(ranges_m=[2.5, 0.0, None, 10.0, None, 0.1])),
            ("miss_u_with_range", dict(ranges_m=[2.5, None, 1.5, 10.0, None, 0.1])),
            ("miss_c_with_range", dict(ranges_m=[2.5, None, None, 10.0, 0.05, 0.1])),
        ]
        for label, patch in cases:
            with self.subTest(label=label):
                row = copy.deepcopy(sample_lidar_row())
                row["lidar"].update(patch)
                with self.assertRaises(ValueError):
                    list(lidar_messages(row))


class EventBridgeRegressionTest(unittest.TestCase):
    def test_imu_event_unchanged(self):
        row = dict(event=dict(
            id=7,
            sensor="imu",
            sample_ms=1234,
            accel_mps2=[0.1, -0.2, 9.81],
            gyro_radps=[0.01, -0.02, 0.03],
        ))
        items = list(messages(row))
        self.assertEqual(items, [(
            "imu",
            dict(
                header=dict(stamp=dict(sec=1, nanosec=234_000_000), frame_id="imu_link"),
                orientation_covariance=[-1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                linear_acceleration=dict(x=0.1, y=-0.2, z=9.81),
                angular_velocity=dict(x=0.01, y=-0.02, z=0.03),
            ),
        )])

    def test_gnss_event_unchanged(self):
        row = dict(
            event=dict(
                id=9,
                sensor="gnss",
                sample_ms=2500,
                fix=dict(variance_m2=[1.5, 2.5, 4.0], velocity_enu_mps=[0.5, -1.0, 0.25]),
            ),
            lla_deg_deg_amsl_m=[30.83, 28.95, 15.0],
        )
        items = list(messages(row, geoid_m=12.5))
        self.assertEqual(items, [
            (
                "fix",
                dict(
                    header=dict(stamp=dict(sec=2, nanosec=500_000_000), frame_id="gnss_link"),
                    status=dict(status=0, service=1),
                    latitude=30.83,
                    longitude=28.95,
                    altitude=27.5,
                    position_covariance=[1.5, 0.0, 0.0, 0.0, 2.5, 0.0, 0.0, 0.0, 4.0],
                    position_covariance_type=2,
                ),
            ),
            (
                "velocity",
                dict(
                    header=dict(stamp=dict(sec=2, nanosec=500_000_000), frame_id="map"),
                    vector=dict(x=0.5, y=-1.0, z=0.25),
                ),
            ),
        ])
        no_geoid = dict(messages(row))
        self.assertTrue(math.isnan(no_geoid["fix"]["altitude"]))

        outage = dict(event=dict(id=10, sensor="gnss", sample_ms=3000, fix=None))
        outage_items = dict(messages(outage, geoid_m=12.5))
        self.assertEqual(list(outage_items), ["fix"])
        fix = outage_items["fix"]
        self.assertEqual(fix["header"], dict(stamp=dict(sec=3, nanosec=0), frame_id="gnss_link"))
        self.assertEqual(fix["status"], dict(status=-1, service=1))
        self.assertTrue(math.isnan(fix["latitude"]))
        self.assertTrue(math.isnan(fix["longitude"]))
        self.assertTrue(math.isnan(fix["altitude"]))


if __name__ == "__main__":
    unittest.main()

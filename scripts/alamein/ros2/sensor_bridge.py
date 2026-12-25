"""Publish the sidecar's P05 measurement stream on ROS 2. No truth inputs."""
import argparse
import array
import json
import math
from pathlib import Path
import struct
import sys
import time


def xyz(values, scale=1.0):
    return dict(zip("xyz", (float(v) * scale for v in values), strict=True))


class SensorCursor:
    """One P05 stream per bridge process. Sample IDs can reorder across devices."""

    def __init__(self):
        self.latest = {}

    def accept(self, row):
        event = row["event"]
        channel = event["sensor"]
        if channel not in ("imu", "mag", "baro", "range", "gnss", "camera"):
            raise ValueError(f"Unexpected sensor {channel}")
        sample, delivery, receipt = event["sample_ms"], event["delivery_ms"], row["receipt_ms"]
        if (any(type(x) is not int for x in (sample, delivery, receipt))
                or not 0 < sample <= delivery <= receipt < (1 << 31) * 1000):
            raise ValueError("Invalid acquisition, delivery or receipt timestamp")
        if sample <= self.latest.get(channel, 0):
            return False
        self.latest[channel] = sample
        return True


def simulation_time_us(row):
    # Headers retain acquisition time. A delayed fix cannot turn back /clock.
    if "lidar" in row:
        return row["lidar"]["start_us"] + row["lidar"]["period_us"]
    return row["receipt_ms"] * 1000


def messages(row, geoid_m=None):
    """Build ROS field dictionaries independently of ROS installation."""
    e = row["event"]
    sec, ms = divmod(e["sample_ms"], 1000)

    def header(frame):
        return dict(stamp=dict(sec=sec, nanosec=ms * 1_000_000), frame_id=frame)

    kind = e["sensor"]
    if kind == "imu":
        yield "imu", dict(header=header("imu_link"), orientation_covariance=[-1.] + [0.] * 8,
                          linear_acceleration=xyz(e["accel_mps2"]), angular_velocity=xyz(e["gyro_radps"]))
    elif kind == "mag":
        yield "mag", dict(header=header("mag_link"), magnetic_field=xyz(e["field_ut"], 1e-6))
    elif kind == "baro":
        yield "pressure", dict(header=header("baro_link"), fluid_pressure=float(e["pressure_pa"]))
    elif kind == "range":
        distance = e["distance_m"]
        lo, hi = e["limits_m"]
        yield "range", dict(header=header("range_link"), radiation_type=1, field_of_view=0.,
                            min_range=float(lo), max_range=float(hi),
                            range=math.nan if distance is None else float(distance))
    elif kind == "gnss":
        fix = e["fix"]
        if fix is None:
            yield "fix", dict(header=header("gnss_link"), status=dict(status=-1, service=1),
                              latitude=math.nan, longitude=math.nan, altitude=math.nan)
            return
        lat, lon, amsl = row["lla_deg_deg_amsl_m"]
        # The sidecar adds this only when the model's home declares a geoid.
        declared = row.get("geoid_undulation_m")
        if declared is not None:
            if geoid_m is not None and geoid_m != declared:
                raise ValueError(f"--geoid-m {geoid_m} disagrees with the model's {declared}")
            geoid_m = declared
        east, north, up = fix["variance_m2"]
        yield "fix", dict(header=header("gnss_link"), status=dict(status=0, service=1),
                          latitude=float(lat), longitude=float(lon),
                          altitude=math.nan if geoid_m is None else amsl + geoid_m,
                          position_covariance=[east, 0., 0., 0., north, 0., 0., 0., up],
                          position_covariance_type=2)
        yield "velocity", dict(header=header("map"), vector=xyz(fix["velocity_enu_mps"]))
    elif kind == "camera":
        # The trigger only. An image published for it must carry this same stamp.
        yield "camera_trigger", header("camera_link")
    else:
        raise ValueError(f"Unexpected sensor {kind}")


_LIDAR_STATUS = frozenset("HNUC")
_POINT_STRUCT = struct.Struct("<fffIHBx")
_POINT_FIELDS = (
    ("x", 0, 7),
    ("y", 4, 7),
    ("z", 8, 7),
    ("t", 12, 6),
    ("ring", 16, 4),
    ("status", 18, 2),
)


def lidar_messages(row):
    """Build PointCloud2 field dictionaries from a lidar stream row."""
    d = row["lidar"]
    if type(d.get("version")) is not int or d["version"] != 1:
        raise ValueError(f"Unsupported lidar version {d.get('version')}")
    elevations = d["elevations_rad"]
    azimuths = d["azimuths_rad"]
    offsets = d["column_offset_us"]
    ranges = d["ranges_m"]
    status = d["status"]
    channels = len(elevations)
    columns = len(azimuths)
    expected = channels * columns
    if len(ranges) != expected or len(status) != expected:
        raise ValueError(f"Expected {expected} beams, got {len(ranges)} ranges and {len(status)} status")
    if len(offsets) != columns:
        raise ValueError(f"Expected {columns} column offsets, got {len(offsets)}")
    if not isinstance(status, str) or any(ch not in _LIDAR_STATUS for ch in status):
        raise ValueError("Invalid lidar status")
    lo, hi = d["limits_m"]
    for r, st in zip(ranges, status, strict=True):
        if st == "H":
            if (isinstance(r, bool) or not isinstance(r, (int, float))
                    or not math.isfinite(r) or not (lo <= r <= hi)):
                raise ValueError(f"Invalid lidar hit range {r} for limits [{lo}, {hi}]")
        elif r is not None:
            raise ValueError(f"Non-hit status {st} must have None range, got {r}")

    sec, us = divmod(d["start_us"], 1_000_000)
    cos_az = [math.cos(az) for az in azimuths]
    sin_az = [math.sin(az) for az in azimuths]
    t_ns = [o * 1000 for o in offsets]
    pack = _POINT_STRUCT.pack
    chunks = []
    for ch, el in enumerate(elevations):
        cos_el = math.cos(el)
        sin_el = math.sin(el)
        for col in range(columns):
            beam = col * channels + ch
            st = status[beam]
            if st == "H":
                r = ranges[beam]
                x = r * cos_el * cos_az[col]
                y = r * cos_el * sin_az[col]
                z = r * sin_el
            else:
                x = y = z = math.nan
            chunks.append(pack(x, y, z, t_ns[col], ch, ord(st)))

    yield "points", dict(
        header=dict(stamp=dict(sec=sec, nanosec=us * 1000), frame_id=d["frame"]),
        height=channels,
        width=columns,
        fields=[dict(name=name, offset=offset, datatype=datatype, count=1)
                for name, offset, datatype in _POINT_FIELDS],
        is_bigendian=False,
        point_step=20,
        row_step=20 * columns,
        data=b"".join(chunks),
        is_dense=all(st == "H" for st in status),
    )


# Topic frames and the P05 profile holding each mount. IMU and magnetometer readings are
# already rotated to body FLU axes, so only the range beam (+x forward) keeps its rotation.
_MOUNTS = dict(imu_link="imu", mag_link="magnetometer", baro_link="barometer", range_link="range", gnss_link="gnss")
_PROFILES = Path(__file__).resolve().parents[3] / "simulation-engine/engine-core/profiles/p05"


def mount_transforms():
    """(child frame, translation in metres, xyzw rotation) from base_link, static."""
    for frame, name in _MOUNTS.items():
        mount = json.loads((_PROFILES / f"{name}.json").read_text(encoding="utf-8"))["mount"]
        rotation = mount["sensor_to_flu_xyzw"] if frame == "range_link" else [0., 0., 0., 1.]
        yield frame, mount["position_m"], rotation


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--geoid-m", type=float, help="Ellipsoid height minus AMSL at the origin, if the model's home has none")
    parser.add_argument("--receipt-log", type=argparse.FileType("x"), help="Write a new subscriber timing file")
    parser.add_argument("--clock", action="store_true", help="Publish simulation time on /clock")
    parser.add_argument("--tf", action="store_true", help="Publish static transforms from base_link to every sensor frame")
    parser.add_argument("--wait-for", type=int, default=0, metavar="N",
                        help="Print 'ready' and read input once N subscribers are matched on every topic. "
                             "Best-effort topics drop everything sent before that")
    parser.add_argument("--reliable", action="store_true",
                        help="Offer reliable, transient-local delivery with a 1000 message queue, for recording. "
                             "The default best-effort sensor QoS loses data when a reader stalls")
    args = parser.parse_args()
    if args.geoid_m is not None and not math.isfinite(args.geoid_m):
        parser.error("--geoid-m must be finite")
    import rclpy
    from rclpy.qos import DurabilityPolicy, QoSProfile, qos_profile_sensor_data
    from sensor_msgs.msg import Imu, MagneticField, FluidPressure, NavSatFix, Range, PointCloud2
    from geometry_msgs.msg import TransformStamped, Vector3Stamped
    from std_msgs.msg import Header
    from rosidl_runtime_py.set_message import set_message_fields

    types = dict(imu=Imu, mag=MagneticField, pressure=FluidPressure, range=Range,
                 fix=NavSatFix, velocity=Vector3Stamped, points=PointCloud2, camera_trigger=Header)
    rclpy.init(args=[])
    node = rclpy.create_node("blaze_sensor_bridge")
    try:
        # Transient local also hands the last 1000 messages to a reader that matches late.
        kept = QoSProfile(depth=1000, durability=DurabilityPolicy.TRANSIENT_LOCAL)
        qos = kept if args.reliable else qos_profile_sensor_data
        pubs = {key: node.create_publisher(cls, f"blaze/{key}", qos)
                for key, cls in types.items()}
        clock_pub = None
        last_clock_us = None
        if args.clock:
            from rosgraph_msgs.msg import Clock
            clock_pub = node.create_publisher(Clock, "/clock", kept if args.reliable else 10)
        tf_broadcaster = None
        tf_sent = False
        if args.tf:
            from tf2_ros import StaticTransformBroadcaster
            tf_broadcaster = StaticTransformBroadcaster(node)

            def transform(child, position, rotation):
                msg = TransformStamped()
                msg.header.frame_id, msg.child_frame_id = "base_link", child
                fields = dict(translation=xyz(position), rotation=dict(zip("xyzw", map(float, rotation), strict=True)))
                set_message_fields(msg.transform, fields)
                return msg

            mounts = list(mount_transforms())
            tf_broadcaster.sendTransform([transform(*m) for m in mounts])
        if args.wait_for:
            deadline = time.monotonic() + 30.
            while min(p.get_subscription_count() for p in [*pubs.values(), *filter(None, [clock_pub])]) < args.wait_for:
                if time.monotonic() > deadline:
                    raise SystemExit("Subscribers did not appear within 30 s")
                rclpy.spin_once(node, timeout_sec=.05)
            print("ready", flush=True)
        cursor = SensorCursor()
        for line in sys.stdin:
            receipt = time.monotonic_ns()
            row = json.loads(line)
            is_lidar = "lidar" in row
            if not is_lidar and not cursor.accept(row):
                continue
            if args.receipt_log and not is_lidar:
                print(json.dumps(dict(id=row["event"]["id"], bridge_monotonic_ns=receipt)),
                      file=args.receipt_log)
            items = list(lidar_messages(row) if is_lidar else messages(row, args.geoid_m))
            if tf_broadcaster is not None and is_lidar and not tf_sent:
                # A static broadcaster latches one message, so resend the whole set.
                d = row["lidar"]
                mounts.append((d["frame"], d["mount"]["position_m"], d["mount"]["sensor_to_flu_xyzw"]))
                tf_broadcaster.sendTransform([transform(*m) for m in mounts])
                tf_sent = True
            if clock_pub is not None:
                now_us = simulation_time_us(row)
                if last_clock_us is None or now_us > last_clock_us:
                    last_clock_us = now_us
                    sec, us = divmod(now_us, 1_000_000)
                    clock_msg = Clock()
                    clock_msg.clock.sec = sec
                    clock_msg.clock.nanosec = us * 1000
                    clock_pub.publish(clock_msg)
            for key, fields in items:
                msg = types[key]()
                data = fields.pop("data", None)
                set_message_fields(msg, fields)
                if data is not None:
                    msg.data = array.array("B", data)
                pubs[key].publish(msg)
            rclpy.spin_once(node, timeout_sec=0.)
    finally:
        if args.receipt_log:
            args.receipt_log.close()
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == "__main__":
    main()

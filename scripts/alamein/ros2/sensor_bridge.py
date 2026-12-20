"""Publish the sidecar's P05 measurement stream on ROS 2. No truth inputs."""
import argparse
import json
import math
import sys
import time


def xyz(values, scale=1.0):
    return dict(zip("xyz", (float(v) * scale for v in values), strict=True))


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
        east, north, up = fix["variance_m2"]
        yield "fix", dict(header=header("gnss_link"), status=dict(status=0, service=1),
                          latitude=float(lat), longitude=float(lon),
                          altitude=math.nan if geoid_m is None else amsl + geoid_m,
                          position_covariance=[east, 0., 0., 0., north, 0., 0., 0., up],
                          position_covariance_type=2)
        yield "velocity", dict(header=header("map"), vector=xyz(fix["velocity_enu_mps"]))
    else:
        raise ValueError(f"Unexpected sensor {kind}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--geoid-m", type=float, help="Ellipsoid height minus AMSL at the origin")
    parser.add_argument("--receipt-log", type=argparse.FileType("x"), help="Write a new subscriber timing file")
    args = parser.parse_args()
    import rclpy
    from rclpy.qos import qos_profile_sensor_data
    from sensor_msgs.msg import Imu, MagneticField, FluidPressure, NavSatFix, Range
    from geometry_msgs.msg import Vector3Stamped
    from rosidl_runtime_py.set_message import set_message_fields

    types = dict(imu=Imu, mag=MagneticField, pressure=FluidPressure, range=Range,
                 fix=NavSatFix, velocity=Vector3Stamped)
    rclpy.init(args=[])
    node = rclpy.create_node("blaze_sensor_bridge")
    try:
        pubs = {key: node.create_publisher(cls, f"blaze/{key}", qos_profile_sensor_data)
                for key, cls in types.items()}
        for line in sys.stdin:
            receipt = time.monotonic_ns()
            row = json.loads(line)
            if args.receipt_log:
                print(json.dumps(dict(id=row["event"]["id"], bridge_monotonic_ns=receipt)),
                      file=args.receipt_log)
            for key, fields in messages(row, args.geoid_m):
                msg = types[key]()
                set_message_fields(msg, fields)
                pubs[key].publish(msg)
            rclpy.spin_once(node, timeout_sec=0.)
    finally:
        if args.receipt_log:
            args.receipt_log.close()
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == "__main__":
    main()

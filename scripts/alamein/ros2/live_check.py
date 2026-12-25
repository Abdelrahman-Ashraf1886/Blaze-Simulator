"""Run the sensor bridge on a live ROS 2 graph and compare a separate subscriber with the
engine stream. Then record with rosbag2 and replay. Exit code 77 means ROS 2 is missing.

Rows are fed at simulated real time. With `--reliable` every message must arrive. The default
best-effort QoS may drop messages, so that session checks content and reports the loss.
"""
import argparse
from collections import Counter
import json
import math
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path[:0] = [str(HERE), str(ROOT / "scripts/alamein/benchmarks")]
SKIPPED = 77
TOPICS = ("imu", "mag", "pressure", "range", "fix", "velocity", "points", "camera_trigger")
OUTAGE_MS = [3000, 5000, 7000]
LIDAR = {"profile": "scan-16"}
GEOID_M = 15.62
ELEVATION_M = 11.  # SRTM 30 m at the V8 origin, not a survey. See frames-and-time.md
CAMERA_HZ = [30, 1]  # Does not divide 1 kHz


def require(ok, message):
    if not ok:
        raise ValueError(message)


def stamp_us(stamp):
    return stamp.sec * 1_000_000 + stamp.nanosec // 1000


def number(x):
    return None if math.isnan(x) else x


def listen(out, reliable):
    """Independent subscriber. Writes one JSON line per message until SIGINT."""
    import rclpy
    from rclpy.executors import ExternalShutdownException
    from rclpy.qos import DurabilityPolicy, QoSProfile, qos_profile_sensor_data
    from geometry_msgs.msg import Vector3Stamped
    from rosgraph_msgs.msg import Clock
    from sensor_msgs.msg import FluidPressure, Imu, MagneticField, NavSatFix, PointCloud2, Range
    from std_msgs.msg import Header
    from tf2_msgs.msg import TFMessage
    fields = dict(
        imu=(Imu, lambda m: [m.linear_acceleration.x, m.linear_acceleration.y, m.linear_acceleration.z,
                             m.angular_velocity.x, m.angular_velocity.y, m.angular_velocity.z]),
        mag=(MagneticField, lambda m: [m.magnetic_field.x, m.magnetic_field.y, m.magnetic_field.z]),
        pressure=(FluidPressure, lambda m: [m.fluid_pressure]),
        range=(Range, lambda m: [number(m.range), m.min_range, m.max_range]),
        fix=(NavSatFix, lambda m: [m.status.status, *map(number, (m.latitude, m.longitude, m.altitude)),
                                   *map(float, m.position_covariance[::4])]),
        velocity=(Vector3Stamped, lambda m: [m.vector.x, m.vector.y, m.vector.z]),
        points=(PointCloud2, lambda m: [m.width, m.height, m.point_step, len(m.data), sum(m.data[::97])]),
        camera_trigger=(Header, lambda m: []))
    kept = QoSProfile(depth=1000, durability=DurabilityPolicy.TRANSIENT_LOCAL)
    rclpy.init(args=[])
    node = rclpy.create_node("blaze_live_check")
    with open(out, "w", encoding="utf-8") as sink:
        def write(topic, stamp, frame, values):
            sink.write(json.dumps(dict(topic=topic, us=stamp, frame=frame, values=values)) + "\n")

        subs = []
        for key, (cls, pick) in fields.items():
            subs.append(node.create_subscription(cls, f"blaze/{key}", lambda m, k=key, f=pick: write(
                k, stamp_us(getattr(m, "header", m).stamp), getattr(m, "header", m).frame_id, f(m)), kept if reliable else qos_profile_sensor_data))
        subs.append(node.create_subscription(Clock, "/clock", lambda m: write("clock", stamp_us(m.clock), "", []), kept if reliable else 10))
        node.create_subscription(TFMessage, "/tf_static", lambda m: [write("tf", 0, t.child_frame_id, [
            t.header.frame_id, *(getattr(t.transform.translation, a) for a in "xyz"),
            *(getattr(t.transform.rotation, a) for a in "xyzw")]) for t in m.transforms], kept)
        print("listening", flush=True)
        try:
            # The writer can match seconds before the reader does. Report the reader's side too.
            while not all(sub.get_publisher_count() for sub in subs):
                rclpy.spin_once(node, timeout_sec=.05)
            print("matched", flush=True)
            rclpy.spin(node)
        except (KeyboardInterrupt, ExternalShutdownException):
            pass


class Listener:
    def __init__(self, path, reliable=True):
        self.path, self.reliable = path, reliable

    def __enter__(self):
        self.child = subprocess.Popen([sys.executable, "-B", __file__, "--listen", self.path,
                                       *(["--best-effort"] if not self.reliable else [])],
                                      stdout=subprocess.PIPE, text=True)
        require("listening" in self.child.stdout.readline(), "Subscriber did not start")
        time.sleep(1.)
        return self

    def __exit__(self, *_):
        time.sleep(1.)
        self.child.send_signal(signal.SIGINT)
        self.child.wait(timeout=10)

    def rows(self):
        return [json.loads(line) for line in Path(self.path).read_text(encoding="utf-8").splitlines()]


def stream(folder, seed, milliseconds):
    """Rows from the real engine. The vehicle idles on the ground in the open courtyard."""
    from phase5 import model
    from phase6 import BINARY
    data = model(dict(ground=dict(friction=.65, restitution=.05), obstacles=[
        dict(id="wall", center=[4., 0., 1.], halfExtents=[.1, 3., 1.], quaternion=[0., 0., 0., 1.], friction=.5, restitution=.1)]),
        [0., 0., .02], "calibrated", seed)
    data |= dict(gnssOutageMs=OUTAGE_MS, lidar=LIDAR, home=dict(
        latitudeDeg=30.828385, longitudeDeg=28.880146, altitudeM=ELEVATION_M, geoidUndulationM=GEOID_M))
    data["sensorSuite"]["cameraHz"] = CAMERA_HZ
    path = Path(folder) / f"model-{seed}.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    run = subprocess.run([BINARY, "--autopilot", "sensor-stream", str(milliseconds), path],
                         capture_output=True, text=True)
    require(run.returncode == 0, run.stderr)
    return run.stdout.splitlines()


def feed(lines, listener, subscribers, reliable=True):
    """Bridge process fed at simulated real time."""
    from sensor_bridge import simulation_time_us
    with subprocess.Popen([sys.executable, "-B", str(HERE / "sensor_bridge.py"), "--clock", "--tf",
                           "--wait-for", str(subscribers), *(["--reliable"] if reliable else [])],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as bridge:
        require("ready" in bridge.stdout.readline(), "Bridge did not match its subscribers")
        require("matched" in listener.child.stdout.readline(), "Subscriber did not match the bridge")
        start = time.monotonic()
        for line in lines:
            due = start + simulation_time_us(json.loads(line)) * 1e-6
            time.sleep(max(0., due - time.monotonic()))
            bridge.stdin.write(line + "\n")
            bridge.stdin.flush()
        time.sleep(.5)
        bridge.stdin.close()
    require(bridge.returncode == 0, "Bridge failed")


def expected(lines):
    """What must arrive, straight from engine rows and without the bridge's message code."""
    out = []
    for line in lines:
        row = json.loads(line)
        if "lidar" in row:
            d = row["lidar"]
            out.append(("points", d["start_us"], [len(d["azimuths_rad"]), len(d["elevations_rad"])]))
            continue
        e = row["event"]
        us, kind = e["sample_ms"] * 1000, e["sensor"]
        if kind == "imu":
            out.append(("imu", us, [*e["accel_mps2"], *e["gyro_radps"]]))
        elif kind == "mag":
            out.append(("mag", us, [x * 1e-6 for x in e["field_ut"]]))
        elif kind == "baro":
            out.append(("pressure", us, [e["pressure_pa"]]))
        elif kind == "range":
            out.append(("range", us, [e["distance_m"], *e["limits_m"]]))
        elif kind == "camera":
            out.append(("camera_trigger", us, []))
        elif e["fix"] is None:
            out.append(("fix", us, [-1, None, None, None]))
        else:
            lat, lon, amsl = row["lla_deg_deg_amsl_m"]
            out.append(("fix", us, [0, lat, lon, amsl + GEOID_M, *e["fix"]["variance_m2"]]))
            out.append(("velocity", us, e["fix"]["velocity_enu_mps"]))
    return out


def close(a, b):
    return a is b is None or (a is not None and b is not None and math.isclose(a, b, rel_tol=1e-6, abs_tol=1e-9))


def compare(lines, rows, lossless=True):
    """Every engine measurement must arrive once, with its acquisition stamp and value."""
    want = expected(lines)
    got = {(r["topic"], r["us"]): r for r in rows if r["topic"] in TOPICS}
    count = Counter(r["topic"] for r in rows)
    need = Counter(t for t, *_ in want)
    require(all(count[t] == need[t] for t in TOPICS) if lossless else all(0 < count[t] <= need[t] for t in TOPICS),
            f"Received {dict(count)}, expected {dict(need)}")
    require(set(got) <= {(t, us) for t, us, _ in want}, "Message without a source")
    for topic, us, values in want:
        if (topic, us) not in got and not lossless:
            continue
        row = got[topic, us]
        require(row["frame"] == dict(imu="imu_link", mag="mag_link", pressure="baro_link", range="range_link",
                                     fix="gnss_link", velocity="map", points="lidar_link", camera_trigger="camera_link")[topic], f"Frame of {topic}")
        require(all(close(a, b) for a, b in zip(row["values"], values)), f"{topic} at {us} us: {row['values']} vs {values}")
        if topic == "points":
            w, h, step, size, _ = row["values"]
            require(step == 20 and size == w * h * step, "PointCloud2 layout")
    # Frame k belongs to the first millisecond at or after k/30 s, with no drift.
    num, den = CAMERA_HZ
    frames = [us for t, us, _ in want if t == "camera_trigger"]
    require(frames == [-(-k * den * 1000 // num) * 1000 for k in range(1, len(frames) + 1)] and len(frames) > 100, "Camera schedule")
    clock = [r["us"] for r in rows if r["topic"] == "clock"]
    require(len(clock) > 100 and all(a < b for a, b in zip(clock, clock[1:])), "/clock must advance")
    if not lossless:
        return dict(lossPercent={t: round(100 * (1 - count[t] / need[t]), 2) for t in TOPICS})
    # /clock follows receipt, so it is never behind a stamp that was already published.
    latest = 0
    for r in rows:
        latest = max(latest, r["us"]) if r["topic"] == "clock" else latest
    require(latest >= max(us for _, us, _ in want), "/clock ended behind the data")
    fix = [(us, v) for t, us, v in want if t == "fix"]
    lost = [us for us, v in fix if v[0] == -1]
    require(lost and min(lost) == OUTAGE_MS[1] * 1000 and max(lost) < OUTAGE_MS[2] * 1000, "NO_FIX window")
    ramp = [got["fix", us]["values"][4] for us, v in fix if OUTAGE_MS[0] * 1000 <= us < OUTAGE_MS[1] * 1000]
    require(ramp[-1] > 4 * ramp[0], "Covariance must grow before the loss")
    tf = {r["frame"]: r["values"] for r in rows if r["topic"] == "tf"}
    require(set(tf) == {"imu_link", "mag_link", "baro_link", "range_link", "gnss_link", "lidar_link"}
            and all(v[0] == "base_link" for v in tf.values()), f"Static frames {sorted(tf)}")
    # The range beam is +x of its frame and must point to body -z. Rotate (1, 0, 0) by the quaternion.
    x, y, z, w = tf["range_link"][4:]
    beam = (1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w))
    require(math.dist(beam, (0, 0, -1)) < 1e-9, "Range beam direction")
    return dict(messages=dict(count), lostFixMs=[min(lost) // 1000, max(lost) // 1000],
                clockMessages=len(clock), staticFrames=sorted(tf))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--listen", help=argparse.SUPPRESS)
    parser.add_argument("--best-effort", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--seconds", type=int, default=10)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    try:
        import rclpy  # noqa: F401
    except ImportError:
        print("SKIPPED: ROS 2 (rclpy) is not available in this environment")
        return SKIPPED
    if args.listen:
        listen(args.listen, not args.best_effort)
        return 0
    os.environ.setdefault("ROS_AUTOMATIC_DISCOVERY_RANGE", "LOCALHOST")
    os.environ.setdefault("ROS_DOMAIN_ID", "77")
    report = {}
    with tempfile.TemporaryDirectory() as temp:
        first = stream(temp, 42, args.seconds * 1000)
        bag = Path(temp) / "bag"
        with Listener(f"{temp}/live.ndjson") as live:
            topics = [f"/blaze/{t}" for t in TOPICS] + ["/clock", "/tf_static"]
            recorder = subprocess.Popen(["ros2", "bag", "record", "-o", str(bag), "--topics", *topics],
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            feed(first, live, 2)
            time.sleep(1.)
            os.killpg(recorder.pid, signal.SIGINT)
            recorder.wait(timeout=20)
        if args.out:
            args.out.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(f"{temp}/live.ndjson", args.out / "live.ndjson")
        report["live"] = compare(first, live.rows())
        # A new session restarts at time zero with other noise. A fresh bridge must accept it.
        second = stream(temp, 7, args.seconds * 1000)
        with Listener(f"{temp}/second.ndjson") as again:
            feed(second, again, 1)
        report["secondSession"] = compare(second, again.rows())
        with Listener(f"{temp}/default.ndjson", reliable=False) as default:
            feed(second, default, 1, reliable=False)
        report["defaultBestEffort"] = compare(second, default.rows(), lossless=False)
        require(json.loads(first[0]) != json.loads(second[0]), "Seeds must differ")
        with Listener(f"{temp}/replay.ndjson") as replayed:
            subprocess.run(["ros2", "bag", "play", str(bag), "--delay", "2", "--disable-keyboard-controls"], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        report["bagReplay"] = compare(first, replayed.rows())
        key = lambda r: (r["topic"], r["us"], r["frame"], json.dumps(r["values"]))
        # Latched transforms repeat when a reader matches between two sends. Compare those once each.
        content = lambda rows: (sorted(key(r) for r in rows if r["topic"] != "tf"), {key(r) for r in rows if r["topic"] == "tf"})
        same = content(live.rows()) == content(replayed.rows())
        report["bagReplay"]["identicalToLive"] = same
        if args.out:
            args.out.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(f"{temp}/live.ndjson", args.out / "live.ndjson")
            (args.out / "P05-ros2-live.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(report, indent=2))
        require(same, "Replay differs from the live graph")
    return 0


if __name__ == "__main__":
    sys.exit(main())

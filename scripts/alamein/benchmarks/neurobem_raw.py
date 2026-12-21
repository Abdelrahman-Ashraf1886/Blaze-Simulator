"""P08 optional raw telemetry audit, Bauersfeld et al., NeuroBEM (RSS 2021).

1. From https://download.ifi.uzh.ch/rpg/NeuroBEM/raw_data.zip extract only
   raw_data/{2021-02-03-13-43-38,2021-02-23-17-27-24}.{BFL,bag} outside Git.
2. Build https://github.com/betaflight/blackbox-tools at the commit below
   with 'make obj/blackbox_decode'. Install numpy==2.3.5 scipy==1.17.0
   rosbags==0.11.11 in a Python 3.12 environment.
3. python3 neurobem_raw.py --raw-dir /path/to/raw_data \
       --decoder /path/to/obj/blackbox_decode --out /tmp/neurobem-raw.json

Both flights belong to the earlier diagnostic. This script only audits log ingestion.
Only Vicon selects the near-hover windows. No simulator model is fitted.
The decoder reports skipped loop iterations (BFL P interval 3). Reported
gaps below use differences of decoded timestamps, with no gap filling.
"""

import argparse
import hashlib
import io
import json
from pathlib import Path
import struct
import subprocess

import numpy as np
from rosbags.rosbag1 import Reader
from scipy.ndimage import gaussian_filter1d
from scipy.spatial.transform import Rotation

DECODER = "1ceaf145fdbb279e44936747210e4f94a716730f"
PAIRS = {
    "2021-02-03-13-43-38": {
        "BFL": "1780f266c227f724cc3b0ce1a45484982bfe343153d0db33adea01414bafe6e6",
        "bag": "e17c3778e55d5c759623663a40305d5dfc7faf96096a969d0a47bab7b78240db"},
    "2021-02-23-17-27-24": {
        "BFL": "7773fbbb9eef3dc344f9262496e295529e03251e18d37550981b620ebf0d4b89",
        "bag": "e26d3b68d2530dabe6bdc980f0d9021e43beec7d3fde378757402c0ddc7ebb37"},
}


def configuration(path):
    """Names match the original firmware headers. Protocol 7 is DShot600."""
    with path.open("rb") as log:
        lines = log.read(4096).splitlines()
    fields = dict(line[2:].decode("ascii").split(":", 1) for line in lines
                  if line.startswith(b"H ") and b":" in line and line.isascii())
    return {name: fields[name] for name in ("Firmware revision", "motorOutput", "motor_pwm_protocol",
                                           "currentSensor", "debug_mode", "P interval",
                                           "rollPID", "pitchPID", "yawPID")}


def blackbox(path, decoder):
    # Betaflight 4064a2fb5, src/main/blackbox/blackbox.c:451-452,1049-1053
    # and sensors/{voltage.h:45,current.h:39} use centivolts and centiamps.
    # This decoder's default BF 4.2 voltage conversion would give 167 V!
    output = subprocess.check_output(
        [decoder, "--unit-vbat", "raw", "--unit-amperage", "raw", "--stdout", path])
    header, body = output.split(b"\n", 1)
    names = [s.strip() for s in header.decode("ascii").split(",")]
    fields = ["time (us)", "setpoint[3]", "vbatLatest", "amperageLatest",
              *(f"gyroADC[{i}]" for i in range(3)), *(f"motor[{i}]" for i in range(4))]
    data = np.loadtxt(io.BytesIO(body), delimiter=",", usecols=[names.index(k) for k in fields])
    if not np.isfinite(data).all():
        raise ValueError("Non-finite Blackbox data")
    times = (data[:, 0] - data[0, 0]) * 1e-6
    return times, data[:, 1], data[:, 2] / 100, data[:, 3] / 100, data[:, 4:7], data[:, 7:11]


def vicon(path):
    # Fixed, hash-pinned ROS1 message layouts. Use pose header timestamps and
    # bag reception times for commands (their internal timestamp can be zero).
    poses, commands = [], []
    with Reader(path) as reader:
        for connection, ns, payload in reader.messages():
            if connection.topic == "/vicon/blackbird":  # geometry_msgs/PoseStamped
                _, sec, nsec, width = struct.unpack_from("<4I", payload)
                poses.append((sec * 10**9 + nsec, *struct.unpack_from("<7d", payload, 16 + width)))
            elif connection.topic == "/blackbird/laird_to_sbus/command":
                _, single_rotor, collective = struct.unpack_from("<d?d", payload)
                if single_rotor:
                    raise ValueError("Expected collective thrust commands")
                commands.append((ns, collective))
    start = poses[0][0]
    t = np.array([ns - start for ns, *_ in poses]) * 1e-9
    cmd_t = np.array([ns - start for ns, _ in commands]) * 1e-9
    return t, np.array([row[1:] for row in poses]), cmd_t, np.array([u for _, u in commands])


def runs(mask):
    """Inclusive endpoints, including runs that touch either log boundary."""
    changes = np.diff(np.r_[0, mask.astype(int), 0])
    return list(zip(np.flatnonzero(changes == 1), np.flatnonzero(changes == -1) - 1))


def anchors(t, values):
    active = runs(values > 0)
    if len(active) != 1:
        raise ValueError("Ambiguous collective-thrust timing markers")
    i, j = active[0]
    if i == j or i == 0 or j == len(t) - 1:
        raise ValueError("Missing command edge")
    return t[i], t[j]


def summarize(raw_dir, decoder, session):
    b, setpoint, volts, amps, gyro, motors = blackbox(raw_dir / (session + ".BFL"), decoder)
    v, pose, c, collective = vicon(raw_dir / (session + ".bag"))
    if any(np.any(np.diff(t) <= 0) for t in (b, v, c)):
        raise ValueError("Non-monotonic clock")
    ca, cb = anchors(c, collective)
    ba, bb = anchors(b, setpoint)
    scale = (bb - ba) / (cb - ca)
    offset = ba - scale * ca

    # Centered 20-sample differences (~50 ms). Reject gaps instead of bridging them.
    if np.diff(v).max() > .01 or np.diff(b).max() > .005:
        raise ValueError("Telemetry gap")
    q = Rotation.from_quat(pose[:, 3:])
    dt = v[20:] - v[:-20]
    speed = np.linalg.norm(pose[20:, :3] - pose[:-20, :3], axis=1) / dt
    omega = (q[:-20].inv() * q[20:]).magnitude() / dt
    tilt = np.degrees(np.arccos(np.clip(q.as_matrix()[10:-10, 2, 2], -1, 1)))
    t = v[10:-10]
    stable = (speed < .25) & (omega < .20) & (tilt <= 10) & (pose[10:-10, 2] > .80)
    starts = [t[i] + n for i, j in runs(stable) for n in range(int(t[j] - t[i]))]
    if not starts:
        raise ValueError("No complete near-hover window")

    # Correlation checks the fixed timing map. It never changes it.
    active = (t > ca) & (t < cb)
    rates = np.linalg.norm(gaussian_filter1d(gyro, 15, axis=0), axis=1)
    corr = np.corrcoef(omega[active], np.interp(offset + scale * t[active], b, rates))[0, 1]
    code = (motors.mean(axis=1) - 158) / (2047 - 158)  # bounds in both BFL headers

    def windows(shift):
        readings = []
        for start in starts:
            lo = offset + scale * start + shift
            if lo < b[0] or lo + scale > b[-1]:
                raise ValueError("Incomplete Blackbox window")
            inside = (b >= lo) & (b < lo + scale)
            readings.append([x[inside].mean() for x in (code, volts, amps)])
        return np.array(readings)

    base = windows(0)
    change = max(abs(windows(s)[:, 0] - base[:, 0]).max() for s in (-.05, .05))
    return dict(
        flight=session, sha256=PAIRS[session],
        clock=dict(command_bag_s=[ca, cb], setpoint_bfl_s=[ba, bb], bfl_offset_s=offset,
                   bfl_per_vicon_s=scale, apparent_drift_ppm=(scale - 1) * 1e6,
                   max_bfl_gap_ms=np.diff(b).max() * 1000, max_vicon_gap_ms=np.diff(v).max() * 1000,
                   angular_speed_correlation=corr),
        whole_bfl=dict(samples=len(b), duration_s=b[-1], motor_code=[motors.min(), motors.max()],
                       voltage_V=[volts.min(), volts.max()], current_A=[amps.min(), amps.max()],
                       charge_mAh=np.trapezoid(amps, b) / 3.6,
                       energy_Wh=np.trapezoid(amps * volts, b) / 3600),
        near_hover=dict(windows=len(starts), start_vicon_s=starts, mean_command=base[:, 0].mean(),
                        mean_voltage_V=base[:, 1].mean(), mean_current_A=base[:, 2].mean(),
                        max_command_change_for_50ms_shift=change))


def rounded(value):
    """Remove floating-point noise from the published measurements."""
    if isinstance(value, dict):
        return {k: rounded(v) for k, v in value.items()}
    if isinstance(value, list):
        return [rounded(item) for item in value]
    if isinstance(value, float):
        return round(float(value), 9)
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--raw-dir", type=Path, required=True)
    parser.add_argument("--decoder", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists() and args.out.samefile(args.decoder):
        parser.error("Choose a separate output path")
    for name, files in PAIRS.items():
        for extension, digest in files.items():
            path = args.raw_dir / f"{name}.{extension}"
            with path.open("rb") as f:
                if hashlib.file_digest(f, "sha256").hexdigest() != digest:
                    parser.error(f"Unexpected raw log: {path}")
            if args.out.exists() and args.out.samefile(path):
                parser.error("Choose a separate output path")

    configs = [configuration(args.raw_dir / (name + ".BFL")) for name in PAIRS]
    if configs[0] != configs[1] or configs[0]["motorOutput"] != "158,2047":
        parser.error("Review changed motor endpoints or configuration")
    result = dict(
        source="https://download.ifi.uzh.ch/rpg/NeuroBEM/raw_data.zip",
        reference_decoder=DECODER, common_bfl_header=configs[0],
        scope="Two physical sessions only. Unverified sensor calibration, battery and payload. "
              "Clock ratios include transport latency. No T08 acceptance.",
        clock="First and last positive thrust markers. Integrals use the full BFL clock.",
        windows="All complete consecutive 1 s windows per stable run. Vicon speed <0.25 m/s, "
                "angular speed <0.20 rad/s, tilt <=10 deg and z >0.8 m.",
        command="Mean of four (DShot code - 158)/1889, unclipped, then equal window means. "
                "Physical ESC duty is unknown.",
        sessions=[summarize(args.raw_dir, args.decoder.resolve(), name) for name in PAIRS])
    data = json.dumps(rounded(result), indent=2, allow_nan=False)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(data + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()

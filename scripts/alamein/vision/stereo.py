"""Ideal rectified pinhole stereo rig model, ROS CameraInfo, and pair checks."""

import argparse
import hashlib
import json
import math
from pathlib import Path

SCHEMA = "blaze.stereo-rig/1"
RIG_KEYS = {
    "schema", "rig_id", "width", "height", "horizontal_fov_deg", "baseline_m",
    "shutter", "exposure_ms", "distortion_model", "distortion", "left_mount",
}
MOUNT_KEYS = {"position_m", "camera_to_flu_xyzw"}
PAIR_KEYS = ("step", "timeS", "sessionId", "calibrationId")


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def _finite(value, name):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number")
    return float(value)


def _positive_int(value, name):
    if type(value) is not int or value <= 0:
        raise ValueError(f"{name} must be a positive integer")
    return value


def _nonempty_str(value, name):
    if not isinstance(value, str) or not value.strip() or not value.isprintable():
        raise ValueError(f"{name} must be a non-empty printable string")
    return value


def _vector(values, length, name):
    if not isinstance(values, list) or len(values) != length:
        raise ValueError(f"{name} must have {length} numbers")
    return [_finite(v, name) for v in values]


def validate_rig(rig):
    if not isinstance(rig, dict) or rig.keys() != RIG_KEYS:
        raise ValueError("rig keys do not match schema")
    if rig["schema"] != SCHEMA:
        raise ValueError(f"unsupported rig schema {rig['schema']!r}")
    _nonempty_str(rig["rig_id"], "rig_id")
    _positive_int(rig["width"], "width")
    _positive_int(rig["height"], "height")
    fov = _finite(rig["horizontal_fov_deg"], "horizontal_fov_deg")
    if not 0 < fov < 180:
        raise ValueError("horizontal_fov_deg must be between 0 and 180")
    if _finite(rig["baseline_m"], "baseline_m") <= 0:
        raise ValueError("baseline_m must be positive")
    if rig["shutter"] != "global":
        raise ValueError("only global shutter is supported")
    if _finite(rig["exposure_ms"], "exposure_ms") != 0:
        raise ValueError("only zero exposure_ms is supported")
    if rig["distortion_model"] != "plumb_bob":
        raise ValueError("only plumb_bob distortion_model is supported")
    distortion = _vector(rig["distortion"], 5, "distortion")
    if any(v != 0 for v in distortion):
        raise ValueError("only zero distortion is supported")
    mount = rig["left_mount"]
    if not isinstance(mount, dict) or mount.keys() != MOUNT_KEYS:
        raise ValueError("left_mount keys do not match schema")
    _vector(mount["position_m"], 3, "position_m")
    quat = _vector(mount["camera_to_flu_xyzw"], 4, "camera_to_flu_xyzw")
    if abs(math.hypot(*quat) - 1.0) > 1e-6:
        raise ValueError("camera_to_flu_xyzw must be a unit quaternion within 1e-6")
    return rig


def load_rig(path):
    path = Path(path)
    if path.stat().st_size > 1024 * 1024:
        raise ValueError(f"{path} exceeds 1 MiB")
    data = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)
    return validate_rig(data)


def calibration_id(rig):
    validate_rig(rig)
    return hashlib.sha256(canonical(rig).encode("ascii")).hexdigest()


def camera_info(rig):
    validate_rig(rig)
    width, height = rig["width"], rig["height"]
    fx = width / (2.0 * math.tan(math.radians(rig["horizontal_fov_deg"]) / 2.0))
    fy = fx
    cx = (width - 1) / 2.0
    cy = (height - 1) / 2.0
    tx_right = -fx * float(rig["baseline_m"])
    d = [float(v) for v in rig["distortion"]]
    k = [fx, 0.0, cx, 0.0, fy, cy, 0.0, 0.0, 1.0]
    r = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]

    def side(tx):
        return {
            "width": width,
            "height": height,
            "distortion_model": rig["distortion_model"],
            "d": list(d),
            "k": list(k),
            "r": list(r),
            "p": [fx, 0.0, cx, tx, 0.0, fy, cy, 0.0, 0.0, 0.0, 1.0, 0.0],
        }

    return {"left": side(0.0), "right": side(tx_right)}


def rotate_xyzw(quat, vector):
    qx, qy, qz, qw = quat
    vx, vy, vz = vector
    tx = 2.0 * (qy * vz - qz * vy)
    ty = 2.0 * (qz * vx - qx * vz)
    tz = 2.0 * (qx * vy - qy * vx)
    return (
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    )


def project(info, point_left_optical):
    x, y, z = (_finite(v, "point_left_optical") for v in point_left_optical)
    if z <= 0:
        return None
    p = info["p"]
    w = p[8] * x + p[9] * y + p[10] * z + p[11]
    if w <= 0:
        return None
    u = (p[0] * x + p[1] * y + p[2] * z + p[3]) / w
    v = (p[4] * x + p[5] * y + p[6] * z + p[7]) / w
    return (u, v)


def disparity(ul, ur):
    return _finite(ul, "ul") - _finite(ur, "ur")


def depth_from_disparity(info_right, d):
    d = _finite(d, "disparity")
    if d <= 0:
        raise ValueError("disparity must be positive")
    tx = _finite(info_right["p"][3], "P[3]")
    if tx >= 0:
        raise ValueError("right camera P[3] must be negative")
    return -tx / d


def axial_depth(range_m, u, v, info):
    range_m = _finite(range_m, "range_m")
    if range_m < 0:
        raise ValueError("range_m must be non-negative")
    u = _finite(u, "u")
    v = _finite(v, "v")
    k = info["k"]
    fx, cx, fy, cy = k[0], k[2], k[4], k[5]
    if fx <= 0 or fy <= 0:
        raise ValueError("focal lengths must be positive")
    return range_m / math.hypot((u - cx) / fx, (v - cy) / fy, 1.0)


def check_pair(left_meta, right_meta):
    if not isinstance(left_meta, dict) or not isinstance(right_meta, dict):
        raise ValueError("left and right metadata must be objects")
    for key in PAIR_KEYS:
        if key not in left_meta or key not in right_meta:
            raise ValueError(f"missing {key}")
        lv, rv = left_meta[key], right_meta[key]
        if key == "step":
            if type(lv) is not int or type(rv) is not int or lv < 0 or rv < 0:
                raise ValueError("step must be a non-negative integer")
        elif key == "timeS":
            _finite(lv, "timeS")
            _finite(rv, "timeS")
        else:
            _nonempty_str(lv, key)
            _nonempty_str(rv, key)
        if lv != rv:
            raise ValueError(f"{key} mismatch")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rig", type=Path, help="Path to stereo rig JSON file")
    args = parser.parse_args()
    try:
        rig = load_rig(args.rig)
    except (OSError, ValueError) as exc:
        parser.error(f"{args.rig}: {exc}")
    print(json.dumps({
        "calibration_id": calibration_id(rig),
        "camera_info": camera_info(rig),
    }, indent=2))


if __name__ == "__main__":
    main()

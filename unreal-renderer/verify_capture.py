"""Check the output of a Blaze Unreal camera and LiDAR recording."""

import argparse
import json
import math
from pathlib import Path
import struct


def verify(folder, depth_reference=None):
    frames = sorted(folder.glob("*.json"))
    if not frames:
        raise ValueError(f"No completed capture metadata in {folder}")
    last_step = -1
    session = None
    valid_depths = 0
    checked_reference = False
    for path in frames:
        metadata = json.loads(path.read_text(encoding="utf-8"))
        width, height = metadata["width"], metadata["height"]
        step, time_s = metadata["step"], metadata["timeS"]
        session = session or metadata["sessionId"]
        if metadata["sessionId"] != session or step <= last_step or abs(step / 1000 - time_s) > 1e-7:
            raise ValueError(f"{path.name}: invalid session or simulation timestamp")
        last_step = step
        if metadata.get("worldId") not in {"warehouse", "forest", "city-street", "alamein", "project"}:
            raise ValueError(f"{path.name}: invalid world ID")
        lidar = metadata.get("lidar")
        if lidar is not None:
            ranges = lidar["rangesM"]
            maximum = lidar["maxRangeM"]
            if (len(ranges) != 36 or not math.isfinite(maximum) or maximum <= 0
                    or any(value is not None and (not math.isfinite(value) or not 0 <= value <= maximum)
                           for value in ranges)):
                raise ValueError(f"{path.name}: invalid LiDAR ranges")
        pose = metadata["cameraQuaternionXyzw"]
        if len(pose) != 4 or abs(sum(value * value for value in pose) - 1) > 1e-5:
            raise ValueError(f"{path.name}: invalid camera quaternion")
        for key, extension in (("rgb", ".png"), ("depth", ".pfm")):
            if metadata[key] != path.stem + extension:
                raise ValueError(f"{path.name}: invalid {key} filename")
        with path.with_suffix(".png").open("rb") as rgb:
            header = rgb.read(24)
            if (len(header) != 24 or header[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR"
                    or struct.unpack(">II", header[16:24]) != (width, height)):
                raise ValueError(f"{path.name}: unexpected PNG dimensions")
        with path.with_suffix(".pfm").open("rb") as depth:
            if (depth.readline().strip() != b"Pf"
                    or depth.readline().split() != [str(width).encode(), str(height).encode()]
                    or depth.readline().strip() != b"-1.0"):
                raise ValueError(f"{path.name}: unexpected PFM header")
            pixels = depth.read()
            if len(pixels) != width * height * 4:
                raise ValueError(f"{path.name}: unexpected depth payload size")
            for (metres,) in struct.iter_unpack("<f", pixels):
                if not math.isfinite(metres) or metres < 0:
                    raise ValueError(f"{path.name}: invalid metric depth")
                valid_depths += metres > 0
            if depth_reference and step == depth_reference[0]:
                _, column, row, expected_m, tolerance_m = depth_reference
                if not 0 <= column < width or not 0 <= row < height:
                    raise ValueError(f"{path.name}: reference pixel is outside the image")
                pixel = ((height - 1 - row) * width + column) * 4
                (measured_m,) = struct.unpack_from("<f", pixels, pixel)
                if measured_m <= 0 or abs(measured_m - expected_m) > tolerance_m:
                    raise ValueError(f"{path.name}: depth {measured_m:.6g} m is outside the reference tolerance")
                checked_reference = True
    if not valid_depths:
        raise ValueError("All recorded depth samples are invalid")
    if depth_reference and not checked_reference:
        raise ValueError(f"No capture at reference step {depth_reference[0]}")
    return len(frames)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("session_directory", type=Path)
    parser.add_argument("--depth-reference", nargs=5, metavar=("STEP", "COLUMN", "ROW", "METRES", "TOLERANCE"))
    args = parser.parse_args()
    try:
        reference = None
        if args.depth_reference:
            step, column, row, metres, tolerance = args.depth_reference
            reference = int(step), int(column), int(row), float(metres), float(tolerance)
            if not math.isfinite(reference[3]) or not math.isfinite(reference[4]) or min(reference[3:]) <= 0:
                raise ValueError("Reference depth and tolerance must be finite and positive")
        count = verify(args.session_directory, reference)
    except (ValueError, OSError, KeyError) as error:
        parser.exit(1, f"{error}\n")
    print(f"Verified {count} paired RGB/depth captures")

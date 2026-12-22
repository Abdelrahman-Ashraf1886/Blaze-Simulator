"""Headless simulation-engine benchmark without a viewer."""

import argparse
import copy
import ctypes
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import queue
import statistics
import subprocess
import sys
import tempfile
import threading
import time

SCHEMA = "blaze.headless-bench/1"
ROOT = Path(__file__).resolve().parents[3]
HALL_POSITION_M = [404.33161, 115.38783, 1.79]
DEFAULT_ENGINE = ROOT / "simulation-engine/target/app" / (
    "drone-engine.exe" if os.name == "nt" else "drone-engine"
)
CASES = (
    ("sensors", True, None),
    ("ring", True, "reference-36"),
    ("scan16", True, "scan-16"),
    ("empty", False, None),
)


def percentile(values, pct):
    """Linear-interpolation percentile for p in [0, 100]."""
    if not values:
        raise ValueError("percentile requires at least one value")
    if not 0.0 <= pct <= 100.0:
        raise ValueError(f"percentile {pct} out of [0, 100]")
    ordered = sorted(float(v) for v in values)
    if len(ordered) == 1:
        return ordered[0]
    pos = (len(ordered) - 1) * (pct / 100.0)
    lo = math.floor(pos)
    hi = math.ceil(pos)
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (pos - lo)


def scene(rows=None):
    """Build the Alamein Rapier scene dictionary from colliders JSON."""
    if rows is None:
        rows = json.loads(
            (ROOT / "src/domain/alamein-colliders.json").read_text(encoding="utf8")
        )
    tile = {"friction": 0.65, "restitution": 0.05}
    obstacles = []
    for r in rows:
        half_yaw = r.get("yaw", 0.0) / 2.0
        shape = (
            {"halfExtents": [v / 2.0 for v in r["size"]]}
            if r["type"] == "box"
            else {"radius": r["radius"], "height": r["height"]}
        )
        obstacles.append({
            "id": r["id"],
            "type": r["type"],
            "center": r["center"],
            "quaternion": [0.0, 0.0, math.sin(half_yaw), math.cos(half_yaw)],
            **tile,
            **shape,
        })
    return {"ground": dict(tile), "obstacles": obstacles}


def build_models(root=ROOT):
    """Construct the four benchmark case models at the Hall station."""
    fixture = json.loads(
        (root / "scripts/release/fixtures/self-check.json").read_text(encoding="utf8")
    )
    rows = json.loads(
        (root / "src/domain/alamein-colliders.json").read_text(encoding="utf8")
    )
    full_env = scene(rows)
    empty_env = {"ground": dict(full_env["ground"]), "obstacles": []}

    vehicle = copy.deepcopy(fixture["vehicleLoad"])
    vehicle.pop("type")
    base_start = copy.deepcopy(fixture["flight"]["requests"][0])
    for key in ("type", "controller", "sensors", "sampleEverySteps"):
        base_start.pop(key)

    models = {}
    for name, with_obstacles, lidar_profile in CASES:
        start = copy.deepcopy(base_start)
        start.update(
            environment=copy.deepcopy(full_env if with_obstacles else empty_env),
            startPositionM=list(HALL_POSITION_M),
        )
        model = {
            "vehicleLoad": copy.deepcopy(vehicle),
            "flightStart": start,
            "motorChannels": [1, 2, 3, 4],
            "twinWorldId": "alamein",
            "sensorSuite": {"mode": "calibrated", "seed": 42},
        }
        if lidar_profile is not None:
            model["lidar"] = {"profile": lidar_profile}
        models[name] = model
    return models


def _sha256_file(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _windows_peak_memory(handle):
    if os.name != "nt" or handle is None:
        return None
    try:
        from ctypes import wintypes

        class ProcessMemoryCounters(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        fn = ctypes.WinDLL("psapi").GetProcessMemoryInfo
        fn.argtypes = [wintypes.HANDLE, ctypes.POINTER(ProcessMemoryCounters), wintypes.DWORD]
        fn.restype = wintypes.BOOL
        counters = ProcessMemoryCounters()
        counters.cb = ctypes.sizeof(counters)
        if not fn(int(handle), ctypes.byref(counters), counters.cb):
            return None
        peak = int(counters.PeakWorkingSetSize)
        return peak if peak > 0 else None
    except OSError:
        return None


def _cpu_name():
    if os.name == "nt":
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
            ) as key:
                val, _ = winreg.QueryValueEx(key, "ProcessorNameString")
                if isinstance(val, str) and val.strip():
                    return val.strip()
        except OSError:
            pass
    else:
        try:
            for line in Path("/proc/cpuinfo").read_text(encoding="utf-8").splitlines():
                if line.lower().startswith("model name"):
                    _, _, val = line.partition(":")
                    if val.strip():
                        return val.strip()
        except OSError:
            pass
    return platform.processor() or platform.machine() or "unknown"


def _ram_bytes():
    if os.name == "nt":
        try:
            from ctypes import wintypes

            class MemoryStatusEx(ctypes.Structure):
                _fields_ = [
                    ("dwLength", wintypes.DWORD),
                    ("dwMemoryLoad", wintypes.DWORD),
                    ("ullTotalPhys", ctypes.c_uint64),
                    ("ullAvailPhys", ctypes.c_uint64),
                    ("ullTotalPageFile", ctypes.c_uint64),
                    ("ullAvailPageFile", ctypes.c_uint64),
                    ("ullTotalVirtual", ctypes.c_uint64),
                    ("ullAvailVirtual", ctypes.c_uint64),
                    ("ullAvailExtendedVirtual", ctypes.c_uint64),
                ]

            fn = ctypes.WinDLL("kernel32").GlobalMemoryStatusEx
            fn.argtypes = [ctypes.POINTER(MemoryStatusEx)]
            fn.restype = wintypes.BOOL
            mem = MemoryStatusEx()
            mem.dwLength = ctypes.sizeof(mem)
            if fn(ctypes.byref(mem)) and mem.ullTotalPhys > 0:
                return int(mem.ullTotalPhys)
        except OSError:
            return None
        return None
    try:
        pages = os.sysconf("SC_PHYS_PAGES")
        page_size = os.sysconf("SC_PAGE_SIZE")
        if pages > 0 and page_size > 0:
            return int(pages * page_size)
    except (AttributeError, OSError, ValueError):
        pass
    try:
        for line in Path("/proc/meminfo").read_text(encoding="utf-8").splitlines():
            if line.startswith("MemTotal:"):
                kb = int(line.split()[1])
                return kb * 1024 if kb > 0 else None
    except (OSError, ValueError, IndexError):
        pass
    return None


def _os_name():
    release = platform.release()
    # Python 3.11 reports Windows 11 as release 10; only the build number tells them apart.
    if os.name == "nt" and release == "10" and sys.getwindowsversion().build >= 22000:
        release = "11"
    return f"{platform.system()} {release} ({platform.machine()})"


def _host_info():
    return {
        "os": _os_name(),
        "cpu": _cpu_name(),
        "logical_cpus": os.cpu_count(),
        "ram_bytes": _ram_bytes(),
        "python_version": platform.python_version(),
    }


def _run_once(cmd, ticks, has_lidar):
    t_start = time.perf_counter()
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    out_q = queue.SimpleQueue()
    stderr_chunks = []

    def read_stdout():
        try:
            for raw in iter(proc.stdout.readline, b""):
                out_q.put((time.perf_counter(), raw))
        finally:
            out_q.put((time.perf_counter(), None))

    def read_stderr():
        stderr_chunks.append(proc.stderr.read())

    t_out = threading.Thread(target=read_stdout, daemon=True)
    t_err = threading.Thread(target=read_stderr, daemon=True)
    t_out.start()
    t_err.start()

    total_bytes = 0
    t_first = None
    event_lines = 0
    lidar_lines = 0
    lidar_times = []
    prev_scan = None
    stream_error = None
    digest = hashlib.sha256()

    try:
        while True:
            ts, raw = out_q.get()
            if raw is None:
                # The engine closed its output. Parsing the backlog is not engine time.
                t_end = ts
                break
            total_bytes += len(raw)
            stripped = raw.strip()
            if not stripped:
                continue
            if t_first is None:
                t_first = ts
            if stream_error is not None:
                continue
            try:
                row = json.loads(stripped)
            except ValueError as exc:
                stream_error = f"invalid NDJSON line: {exc}"
                continue
            if not isinstance(row, dict):
                stream_error = "NDJSON line must be a JSON object"
                continue
            clean = {k: v for k, v in row.items() if k != "host_receipt_us"}
            canonical = json.dumps(clean, sort_keys=True, separators=(",", ":"), allow_nan=False)
            digest.update((canonical + "\n").encode("utf-8"))
            if "lidar" in row:
                lidar_lines += 1
                lidar_times.append(ts)
                lidar_obj = row["lidar"]
                scan = lidar_obj.get("scan") if isinstance(lidar_obj, dict) else None
                if type(scan) is not int:
                    stream_error = f"invalid lidar scan number {scan!r}"
                elif prev_scan is not None and scan <= prev_scan:
                    stream_error = f"non-increasing lidar scan {scan} after {prev_scan}"
                prev_scan = scan
            elif "event" in row:
                event_lines += 1
            else:
                stream_error = "NDJSON line has neither event nor lidar"

        t_out.join()
        t_err.join()
        if os.name == "nt":
            returncode = proc.wait()
            peak_mem = _windows_peak_memory(getattr(proc, "_handle", None))
        elif hasattr(os, "wait4"):
            _, status, rusage = os.wait4(proc.pid, 0)
            returncode = os.waitstatus_to_exitcode(status)
            proc.returncode = returncode
            rss = getattr(rusage, "ru_maxrss", 0)
            if rss and rss > 0:
                peak_mem = int(rss) if sys_is_darwin() else int(rss) * 1024
            else:
                peak_mem = None
        else:
            returncode = proc.wait()
            peak_mem = None
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        if proc.stdout:
            proc.stdout.close()
        if proc.stderr:
            proc.stderr.close()

    stderr_text = b"".join(stderr_chunks).decode("utf-8", errors="replace").strip()
    if returncode != 0:
        raise RuntimeError(f"engine exited with {returncode}: {stderr_text}")
    if stream_error is not None:
        raise RuntimeError(f"{stream_error}: {stderr_text}")

    expected_scans = ticks // 100
    if has_lidar:
        if lidar_lines not in (expected_scans, expected_scans + 1):
            raise RuntimeError(
                f"expected {expected_scans} or {expected_scans + 1} lidar lines, "
                f"got {lidar_lines}: {stderr_text}"
            )
    elif lidar_lines != 0:
        raise RuntimeError(f"unexpected {lidar_lines} lidar lines: {stderr_text}")

    wall_s = t_end - t_start
    first_line_s = None if t_first is None else (t_first - t_start)
    simulated_s = ticks / 1000.0
    active_s = None if first_line_s is None else (wall_s - first_line_s)
    rtf = simulated_s / active_s if active_s is not None and active_s > 0.0 else None

    intervals_ms = [
        (lidar_times[i] - lidar_times[i - 1]) * 1000.0
        for i in range(1, len(lidar_times))
    ]
    lidar_stats = None
    if intervals_ms:
        lidar_stats = {
            "p50": percentile(intervals_ms, 50.0),
            "p95": percentile(intervals_ms, 95.0),
            "p99": percentile(intervals_ms, 99.0),
            "max": max(intervals_ms),
        }

    return {
        "ticks": ticks,
        "simulated_s": simulated_s,
        "wall_s": wall_s,
        "first_line_s": first_line_s,
        "rtf": rtf,
        "bytes": total_bytes,
        "event_lines": event_lines,
        "lidar_lines": lidar_lines,
        "peak_memory_bytes": peak_mem,
        "output_sha256": digest.hexdigest(),
        "lidar_interval_ms": lidar_stats,
    }


def sys_is_darwin():
    return platform.system() == "Darwin"


def _median_or_none(values):
    present = [v for v in values if v is not None]
    return statistics.median(present) if present else None


def _summarize_case(case_runs):
    p99s = [r["lidar_interval_ms"]["p99"] for r in case_runs if r["lidar_interval_ms"]]
    return {
        "output_sha256": case_runs[0]["output_sha256"],
        "median_wall_s": _median_or_none(r["wall_s"] for r in case_runs),
        "median_first_line_s": _median_or_none(r["first_line_s"] for r in case_runs),
        "median_rtf": _median_or_none(r["rtf"] for r in case_runs),
        "median_bytes": _median_or_none(r["bytes"] for r in case_runs),
        "median_event_lines": _median_or_none(r["event_lines"] for r in case_runs),
        "median_lidar_lines": _median_or_none(r["lidar_lines"] for r in case_runs),
        "median_peak_memory_bytes": _median_or_none(r["peak_memory_bytes"] for r in case_runs),
        "worst_lidar_p99_ms": max(p99s) if p99s else None,
    }


def _format_matrix(report):
    other_os = "Linux" if os.name == "nt" else "Windows"
    ram = report["ram_bytes"]
    ram_str = f"{ram / (1024 ** 3):.1f} GiB" if ram is not None else "unknown"
    lines = [
        "# Headless Engine Benchmark",
        "",
        "Motors are idle throughout all runs; this benchmark is not a flight.",
        "",
        f"- OS: {report['os']}",
        f"- CPU: {report['cpu']} ({report['logical_cpus']} logical CPUs)",
        f"- RAM: {ram_str}",
        f"- Python: {report['python_version']}",
        f"- Simulated time per run: {report['simulated_s']:.3f} s ({report['ticks']} ticks), "
        f"repeated {report['repeat']} times",
        "",
        "| Case | Wall (s) | First line (ms) | RTF | Events | Lidar | Output (KiB) | "
        "Worst lidar p99 (ms) | Peak RSS (MiB) |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for name, _, _ in CASES:
        s = report["cases"][name]
        wall = f"{s['median_wall_s']:.3f}" if s["median_wall_s"] is not None else "n/a"
        first = (
            f"{s['median_first_line_s'] * 1000.0:.1f}"
            if s["median_first_line_s"] is not None else "n/a"
        )
        rtf = f"{s['median_rtf']:.2f}x" if s["median_rtf"] is not None else "n/a"
        events = f"{int(s['median_event_lines'])}"
        lidar = f"{int(s['median_lidar_lines'])}"
        kib = f"{s['median_bytes'] / 1024.0:.1f}"
        p99 = f"{s['worst_lidar_p99_ms']:.2f}" if s["worst_lidar_p99_ms"] is not None else "n/a"
        rss = (
            f"{s['median_peak_memory_bytes'] / (1024.0 ** 2):.1f}"
            if s["median_peak_memory_bytes"] is not None else "n/a"
        )
        lines.append(f"| {name} | {wall} | {first} | {rtf} | {events} | {lidar} | {kib} | {p99} | {rss} |")

    lines.extend([
        "",
        "## Not measured here",
        "",
        "- viewer frame rate",
        "- stereo images",
        "- 10-minute real-time run",
        f"- {other_os}",
        "- clean install",
        "",
    ])
    return "\n".join(lines)


def run_benchmark(engine, seconds=5.0, repeat=3, out_dir=None, cmd_prefix=(), root=ROOT):
    """Run all headless cases, verify determinism, and write JSON + Markdown outputs."""
    if out_dir is None:
        raise ValueError("--out directory is required")
    out_path = Path(out_dir)
    if out_path.exists() or out_path.is_symlink():
        raise FileExistsError(f"output directory already exists: {out_path}")
    if seconds <= 0:
        raise ValueError("--seconds must be positive")
    ticks = round(float(seconds) * 1000.0)
    if ticks < 1:
        raise ValueError("--seconds must produce at least 1 tick")
    if repeat < 1:
        raise ValueError("--repeat must be at least 1")

    engine_path = Path(engine).resolve()
    if not engine_path.is_file():
        raise FileNotFoundError(f"engine executable not found: {engine_path}")
    engine_sha256 = _sha256_file(engine_path)
    models = build_models(root)

    runs = []
    case_summaries = {}
    with tempfile.TemporaryDirectory(prefix="blaze-headless-") as tmp:
        tmp_dir = Path(tmp)
        for name, _, lidar_profile in CASES:
            model_path = tmp_dir / f"{name}.json"
            model_path.write_text(json.dumps(models[name]), encoding="utf8")
            cmd = [*cmd_prefix, str(engine_path), "--autopilot", "sensor-stream", str(ticks), str(model_path)]
            case_runs = []
            for rep in range(1, repeat + 1):
                result = _run_once(cmd, ticks, has_lidar=lidar_profile is not None)
                result["case"] = name
                result["repeat"] = rep
                case_runs.append(result)
                runs.append(result)
            hashes = {r["output_sha256"] for r in case_runs}
            if len(hashes) != 1:
                raise RuntimeError(f"nondeterministic output for case {name!r}: {sorted(hashes)}")
            case_summaries[name] = _summarize_case(case_runs)

    host = _host_info()
    report = {
        "schema": SCHEMA,
        "engine_sha256": engine_sha256,
        **host,
        "ticks": ticks,
        "simulated_s": ticks / 1000.0,
        "repeat": repeat,
        "position_m": list(HALL_POSITION_M),
        "cases": case_summaries,
        "runs": runs,
    }

    out_path.mkdir(parents=True, exist_ok=False)
    (out_path / "headless.json").write_text(
        json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )
    (out_path / "release-matrix.md").write_text(_format_matrix(report), encoding="utf-8")
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=DEFAULT_ENGINE, help="Path to drone-engine")
    parser.add_argument("--seconds", type=float, default=5.0, help="Simulated seconds per run")
    parser.add_argument("--repeat", type=int, default=3, help="Repeats per case")
    parser.add_argument("--out", type=Path, required=True, help="Output directory (must not exist)")
    args = parser.parse_args(argv)
    try:
        run_benchmark(args.engine, seconds=args.seconds, repeat=args.repeat, out_dir=args.out)
    except (OSError, ValueError, RuntimeError) as exc:
        parser.exit(1, f"error: {exc}\n")


if __name__ == "__main__":
    main()

"""Offline unit tests for the headless simulation benchmark."""

import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import statistics
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

RELEASE_DIR = Path(__file__).resolve().parent
if str(RELEASE_DIR) not in sys.path:
    sys.path.insert(0, str(RELEASE_DIR))

import headless_bench

FAKE_ENGINE_CODE = r"""
import json, os, sys, time
from pathlib import Path

args = sys.argv[1:]
assert len(args) == 4 and args[0] == "--autopilot" and args[1] == "sensor-stream", args
ticks = int(args[2])
model = json.loads(Path(args[3]).read_text(encoding="utf-8"))

stderr_msg = os.environ.get("FAKE_STDERR", "")
if stderr_msg:
    sys.stderr.write(stderr_msg + "\n")
    sys.stderr.flush()

exit_code = int(os.environ.get("FAKE_EXIT_CODE", "0"))
if exit_code:
    sys.exit(exit_code)

sleep_first = float(os.environ.get("FAKE_SLEEP_FIRST", "0"))
if sleep_first > 0:
    time.sleep(sleep_first)

nondet_file = os.environ.get("FAKE_NONDET_FILE")
seq = 0
if nondet_file:
    p = Path(nondet_file)
    seq = int(p.read_text(encoding="utf-8")) + 1 if p.exists() else 1
    p.write_text(str(seq), encoding="utf-8")

def emit(obj):
    data = (json.dumps(obj, separators=(",", ":")) + "\n").encode("utf-8")
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()

event_count = int(os.environ.get("FAKE_EVENTS", "4"))
for i in range(event_count):
    receipt_us = 100_000 + (time.monotonic_ns() // 1000 + i) % 800_000
    emit({
        "event": {"id": i + 1, "sensor": "imu", "sample_ms": (i + 1) * 4 + seq},
        "receipt_ms": (i + 1) * 4,
        "host_receipt_us": receipt_us,
    })

has_lidar = "lidar" in model or os.environ.get("FAKE_FORCE_LIDAR") == "1"
if has_lidar:
    base_scans = ticks // 100
    if model.get("lidar", {}).get("profile") == "reference-36" and os.environ.get("FAKE_N_PLUS_ONE") == "1":
        base_scans += 1
    delta = int(os.environ.get("FAKE_LIDAR_DELTA", "0"))
    total_scans = max(0, base_scans + delta)
    bad_scan = os.environ.get("FAKE_BAD_SCAN") == "1"
    sleep_scan = float(os.environ.get("FAKE_SLEEP_SCAN", "0"))
    for i in range(total_scans):
        if i > 0 and sleep_scan > 0:
            time.sleep(sleep_scan)
        scan_num = 1 if (bad_scan and i == 2) else i
        emit({"lidar": {"version": 1, "scan": scan_num}})
"""


class HeadlessBenchTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_dir = Path(self.tmp.name)
        self.engine = self.tmp_dir / "fake_engine.py"
        self.engine.write_text(FAKE_ENGINE_CODE, encoding="utf-8")
        self.prefix = [sys.executable, "-B"]

    def tearDown(self):
        self.tmp.cleanup()

    def test_percentile_small_lists(self):
        self.assertEqual(headless_bench.percentile([5.0], 50), 5.0)
        self.assertEqual(headless_bench.percentile([5.0], 99), 5.0)
        self.assertAlmostEqual(headless_bench.percentile([10.0, 20.0], 50), 15.0)
        self.assertAlmostEqual(headless_bench.percentile([10.0, 20.0], 95), 19.5)
        self.assertAlmostEqual(headless_bench.percentile([10.0, 20.0], 99), 19.9)
        self.assertAlmostEqual(headless_bench.percentile([40, 10, 30, 20], 50), 25.0)
        self.assertAlmostEqual(headless_bench.percentile([1, 2, 3, 4, 5], 95), 4.8)
        self.assertAlmostEqual(headless_bench.percentile([1, 2, 3, 4, 5], 99), 4.96)
        with self.assertRaises(ValueError):
            headless_bench.percentile([], 50)
        with self.assertRaises(ValueError):
            headless_bench.percentile([1.0], 101)

    def test_models_match_hall_cases(self):
        models = headless_bench.build_models()
        self.assertEqual(set(models), {"sensors", "ring", "scan16", "empty"})
        for name, m in models.items():
            self.assertEqual(m["sensorSuite"], {"mode": "calibrated", "seed": 42})
            self.assertEqual(m["flightStart"]["startPositionM"], [404.33161, 115.38783, 1.79])
            self.assertEqual(m["twinWorldId"], "alamein")
            if name == "empty":
                self.assertEqual(m["flightStart"]["environment"]["obstacles"], [])
            else:
                self.assertEqual(len(m["flightStart"]["environment"]["obstacles"]), 1240)
        self.assertNotIn("lidar", models["sensors"])
        self.assertNotIn("lidar", models["empty"])
        self.assertEqual(models["ring"]["lidar"], {"profile": "reference-36"})
        self.assertEqual(models["scan16"]["lidar"], {"profile": "scan-16"})

    def test_metrics_on_known_data_and_outputs(self):
        out_dir = self.tmp_dir / "out"
        env = {
            "FAKE_EVENTS": "4",
            "FAKE_SLEEP_FIRST": "0.01",
            "FAKE_SLEEP_SCAN": "0.008",
            "FAKE_N_PLUS_ONE": "1",
        }
        with mock.patch.dict(os.environ, env):
            report = headless_bench.run_benchmark(
                self.engine, seconds=0.5, repeat=2, out_dir=out_dir, cmd_prefix=self.prefix
            )

        self.assertEqual(report["schema"], "blaze.headless-bench/1")
        expected_engine_sha = hashlib.sha256(self.engine.read_bytes()).hexdigest()
        self.assertEqual(report["engine_sha256"], expected_engine_sha)
        self.assertEqual(len(report["runs"]), 8)

        expected_no_lidar_sha = hashlib.sha256(
            "".join(
                json.dumps(
                    {
                        "event": {"id": i + 1, "sample_ms": (i + 1) * 4, "sensor": "imu"},
                        "receipt_ms": (i + 1) * 4,
                    },
                    sort_keys=True,
                    separators=(",", ":"),
                ) + "\n"
                for i in range(4)
            ).encode("utf-8")
        ).hexdigest()

        expected_event_bytes = sum(
            len((
                json.dumps(
                    {
                        "event": {"id": i + 1, "sensor": "imu", "sample_ms": (i + 1) * 4},
                        "receipt_ms": (i + 1) * 4,
                        "host_receipt_us": 100000,
                    },
                    separators=(",", ":"),
                ) + "\n"
            ).encode("utf-8"))
            for i in range(4)
        )
        expected_lidar_line_bytes = len(
            (json.dumps({"lidar": {"version": 1, "scan": 0}}, separators=(",", ":")) + "\n").encode("utf-8")
        )

        by_case = {name: [] for name in ("sensors", "ring", "scan16", "empty")}
        for run in report["runs"]:
            by_case[run["case"]].append(run)
            self.assertEqual(run["simulated_s"], 0.5)
            self.assertEqual(run["event_lines"], 4)
            self.assertGreater(run["first_line_s"], 0.0)
            self.assertGreater(run["wall_s"], run["first_line_s"])
            self.assertAlmostEqual(
                run["rtf"], 0.5 / (run["wall_s"] - run["first_line_s"]), places=9
            )
            mem = run["peak_memory_bytes"]
            self.assertTrue(mem is None or (isinstance(mem, int) and mem > 0))
            if run["case"] in ("sensors", "empty"):
                self.assertEqual(run["lidar_lines"], 0)
                self.assertEqual(run["bytes"], expected_event_bytes)
                self.assertIsNone(run["lidar_interval_ms"])
                self.assertEqual(run["output_sha256"], expected_no_lidar_sha)
            elif run["case"] == "ring":
                self.assertEqual(run["lidar_lines"], 6)
                self.assertEqual(run["bytes"], expected_event_bytes + 6 * expected_lidar_line_bytes)
            elif run["case"] == "scan16":
                self.assertEqual(run["lidar_lines"], 5)
                self.assertEqual(run["bytes"], expected_event_bytes + 5 * expected_lidar_line_bytes)

            if run["case"] in ("ring", "scan16"):
                iv = run["lidar_interval_ms"]
                self.assertEqual(set(iv), {"p50", "p95", "p99", "max"})
                self.assertGreater(iv["p50"], 0.0)
                self.assertLessEqual(iv["p50"], iv["p95"])
                self.assertLessEqual(iv["p95"], iv["p99"])
                self.assertLessEqual(iv["p99"], iv["max"])

        for name, case_runs in by_case.items():
            summary = report["cases"][name]
            self.assertAlmostEqual(
                summary["median_wall_s"],
                statistics.median(r["wall_s"] for r in case_runs),
            )
            if name in ("ring", "scan16"):
                self.assertAlmostEqual(
                    summary["worst_lidar_p99_ms"],
                    max(r["lidar_interval_ms"]["p99"] for r in case_runs),
                )
            else:
                self.assertIsNone(summary["worst_lidar_p99_ms"])

        json_text = (out_dir / "headless.json").read_text(encoding="utf-8")
        md_text = (out_dir / "release-matrix.md").read_text(encoding="utf-8")
        self.assertEqual(json.loads(json_text), report)
        for name in ("sensors", "ring", "scan16", "empty"):
            self.assertIn(f"| {name} |", md_text)
        other_os = "Linux" if os.name == "nt" else "Windows"
        for expected in (
            "Not measured here",
            "viewer frame rate",
            "stereo images",
            "10-minute real-time run",
            other_os,
            "clean install",
            "motors are idle",
            "not a flight",
        ):
            self.assertIn(expected.lower(), md_text.lower())

        hostname = socket.gethostname()
        try:
            username = getpass.getuser()
        except Exception:
            username = ""
        for text in (json_text, md_text):
            if hostname:
                self.assertNotIn(hostname, text)
            if username and len(username) >= 2:
                self.assertNotIn(username, text)
            for forbidden in (
                str(self.tmp_dir),
                str(out_dir),
                str(self.engine),
                str(headless_bench.ROOT),
            ):
                self.assertNotIn(forbidden, text)
            self.assertIsNone(re.search(r"[A-Za-z]:[\\/]", text))

    def test_lidar_count_and_scan_order_checks(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", dir=self.tmp_dir, delete=False) as fh:
            json.dump({"lidar": {"profile": "scan-16"}}, fh)
            model_path = Path(fh.name)
        cmd = [*self.prefix, str(self.engine), "--autopilot", "sensor-stream", "500", str(model_path)]

        with mock.patch.dict(os.environ, {"FAKE_LIDAR_DELTA": "-1", "FAKE_STDERR": "short scan"}):
            with self.assertRaises(RuntimeError) as ctx:
                headless_bench._run_once(cmd, 500, has_lidar=True)
            self.assertIn("short scan", str(ctx.exception))

        with mock.patch.dict(os.environ, {"FAKE_LIDAR_DELTA": "2", "FAKE_STDERR": "extra scans"}):
            with self.assertRaises(RuntimeError) as ctx:
                headless_bench._run_once(cmd, 500, has_lidar=True)
            self.assertIn("extra scans", str(ctx.exception))

        with mock.patch.dict(os.environ, {"FAKE_BAD_SCAN": "1", "FAKE_STDERR": "dup scan"}):
            with self.assertRaises(RuntimeError) as ctx:
                headless_bench._run_once(cmd, 500, has_lidar=True)
            self.assertIn("dup scan", str(ctx.exception))

        with mock.patch.dict(os.environ, {"FAKE_FORCE_LIDAR": "1", "FAKE_STDERR": "unexpected"}):
            with self.assertRaises(RuntimeError) as ctx:
                headless_bench._run_once(cmd, 500, has_lidar=False)
            self.assertIn("unexpected", str(ctx.exception))

    def test_nonzero_exit_includes_stderr(self):
        out_dir = self.tmp_dir / "out-fail"
        with mock.patch.dict(os.environ, {"FAKE_EXIT_CODE": "2", "FAKE_STDERR": "boom from stderr"}):
            with self.assertRaises(RuntimeError) as ctx:
                headless_bench.run_benchmark(
                    self.engine, seconds=0.2, repeat=1, out_dir=out_dir, cmd_prefix=self.prefix
                )
        self.assertIn("boom from stderr", str(ctx.exception))
        self.assertFalse(out_dir.exists())

    def test_nondeterministic_output_rejected(self):
        out_dir = self.tmp_dir / "out-nondet"
        counter = self.tmp_dir / "seq.txt"
        with mock.patch.dict(os.environ, {"FAKE_NONDET_FILE": str(counter)}):
            with self.assertRaises(RuntimeError) as ctx:
                headless_bench.run_benchmark(
                    self.engine, seconds=0.2, repeat=2, out_dir=out_dir, cmd_prefix=self.prefix
                )
        self.assertIn("nondeterministic", str(ctx.exception).lower())
        self.assertFalse(out_dir.exists())

    def test_existing_out_folder_refused(self):
        out_dir = self.tmp_dir / "existing"
        out_dir.mkdir()
        with self.assertRaises(FileExistsError):
            headless_bench.run_benchmark(
                self.engine, seconds=0.2, repeat=1, out_dir=out_dir, cmd_prefix=self.prefix
            )
        proc = subprocess.run(
            [
                sys.executable, "-B", str(headless_bench.__file__),
                "--engine", str(self.engine), "--out", str(out_dir),
            ],
            capture_output=True, text=True, timeout=10,
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("already exists", proc.stderr)


if __name__ == "__main__":
    unittest.main()

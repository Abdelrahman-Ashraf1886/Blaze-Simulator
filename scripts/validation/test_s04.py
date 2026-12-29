"""Offline tests for S04 evidence and PX4 argument handling."""
import csv
import json
import lzma
from pathlib import Path
import struct
import tempfile
import unittest

from s04_output import chart, path_data, ticks
from s04_px4_logs import ARCHIVES, EVIDENCE, outage_report, read_ulog
from s04_sensors import OUT, ROOT, aggregate, csv_rows, percentile, poisson_interval, score_actions
from px4_receiver import RTK_WANDER_M, TRUE_WANDER_M, s04_runs
from px4_square import add_faults, read_faults, reference


class S04Tests(unittest.TestCase):
    def test_csv_keeps_empty_row_and_svg_splits_the_line(self):
        points = [(0, 1), (1, 2), (2, None), (3, 1), (4, 2)]
        paths = path_data(points, lambda x, y: (x, y))
        self.assertEqual(paths, "M0.0,1.0L1.0,2.0M3.0,1.0L4.0,2.0")
        with tempfile.TemporaryDirectory(dir=ROOT / "simulation-engine/target") as folder:
            file = Path(folder) / "gap.csv"
            csv_rows(file, [dict(time_s=x, value=y) for x, y in points])
            with file.open(newline="") as fp:
                self.assertEqual(list(csv.DictReader(fp))[2], {"time_s": "2", "value": ""})
            plot = Path(folder) / "gap.svg"
            chart(plot, "Dropped GNSS samples", "Time (s)", "Distance (m)",
                  [("GPS", {"Sample": points}, (1, 3))], (0, 4))
            self.assertIn('stroke="#146782"', plot.read_text())
        self.assertEqual(ticks(0, 46), [0, 10, 20, 30, 40])

    def test_detection_summary_keeps_a_miss_and_a_failed_recovery(self):
        protocol = json.loads((OUT / "protocol.json").read_text())
        sample = dict(mode="rtk", kind="stale", severity="high", peaks=[1., .3, 2.], notices=[],
                      post=[14., 1., 4.], final_error=[.2, .1, .8], diverged=1,
                      faulty_resets=0, resets=0, gnss_resets=0, matched_alarms=0)
        rows = [sample | dict(latency_ms=100, recovery_ms=200), sample | dict(latency_ms=None, recovery_ms=None)]
        score = aggregate(rows, protocol, .5, 1)
        self.assertEqual((score["detected"], score["undetected"], score["latency_p95_ms"]), (1, 1, 100))
        self.assertEqual((score["recovered"], score["recovery_worst_ms"], score["false_alarms_per_hour"]), (1, 200, 2.))
        self.assertFalse(score["passed"])
        self.assertEqual((score["post_peak_position_m"], score["final_position_m"], score["diverged"]), (14., .2, 2))
        self.assertEqual(percentile([1, 2, 3, 4], .95), 4)
        self.assertIsNone(percentile([], .95))

    def test_paired_detection_and_faulty_reset_use_different_clocks(self):
        case = dict(sensor="gnss", startMs=1000, endMs=4000)
        def event(t, action="rejected"):
            return dict(sensor="gnss", receipt_ms=t, action=action)
        control = [event(1080)]
        run = dict(notices=[event(1080), event(4060, "reset"), event(4080, "reset")])
        score_actions(run, case, control)
        self.assertIsNone(run["latency_ms"])
        self.assertEqual((run["matched_alarms"], run["gnss_resets"], run["faulty_resets"]), (1, 2, 1))
        run["notices"].insert(1, event(1200))
        score_actions(run, case, control)
        self.assertEqual(run["latency_ms"], 200)

    def test_poisson_limits_include_zero_counts(self):
        low, high = poisson_interval(0, 2.)
        self.assertEqual(low, 0.)
        self.assertAlmostEqual(high, 1.84444, places=5)
        low, high = poisson_interval(1, 1.)
        self.assertAlmostEqual(low, .025318, places=6)
        self.assertAlmostEqual(high, 5.57164, places=5)

    def test_revision_two_keeps_limits_and_separates_seeds(self):
        old = json.loads((OUT / "revision-1/protocol.json").read_text())
        new = json.loads((OUT / "protocol.json").read_text())
        for key in ("receiverLimitM", "rtkLimitM", "falseAlarmLimitPerHour", "detectionRateMin",
                    "p95DetectionLimitMs", "recoveryHoldMs", "recoveryLimitMs", "recoveryLimits",
                    "consistency", "cases"):
            self.assertEqual(old[key], new[key])
        seeds = new["tuningSeeds"] + new["falseAlarmSeeds"] + new["evaluationSeeds"]
        self.assertEqual(len(set(seeds)), len(seeds))
        self.assertGreaterEqual(min(seeds), old["benchSeeds"])
        self.assertGreaterEqual(len(new["tuningSeeds"]), 60)
        self.assertGreaterEqual(len(new["falseAlarmSeeds"]), 100)

    def test_px4_fault_argument_and_s04_matrix(self):
        protocol = json.loads((OUT / "protocol.json").read_text())
        runs = list(s04_runs(protocol))
        self.assertEqual(len(runs), 2 * (len(protocol["cases"]) + 3))
        self.assertEqual(len({r["name"] for r in runs}), len(runs))
        self.assertEqual(sum(r["loss"] for r in runs), 2)
        self.assertAlmostEqual(protocol["receiverLimitM"], TRUE_WANDER_M)
        self.assertEqual(protocol["rtkLimitM"], RTK_WANDER_M)
        self.assertEqual(reference(96)[0], (0., 0., -3.))
        with tempfile.TemporaryDirectory(dir=ROOT / "simulation-engine/target") as folder:
            file = Path(folder) / "faults.json"
            scheduled = next(r["faults"] for r in runs if r["faults"])
            file.write_text(json.dumps(scheduled))
            self.assertEqual(add_faults({"sensorSuite": {}}, read_faults(file))["sensorSuite"]["faults"], scheduled)
            self.assertEqual(add_faults({"sensorSuite": {}}, None), {"sensorSuite": {}})
            file.write_text('{"faults": []}')
            with self.assertRaisesRegex(ValueError, "list of objects"):
                read_faults(file)

    def test_ulog_parse_keeps_instance_and_rejects_truncation(self):
        def record(tag, payload):
            return struct.pack("<Hc", len(payload), tag) + payload
        base = b"ULog\x01\x12\x35\x01" + b"\0"*8
        base += record(b"F", b"estimator_status:uint64_t timestamp;float pos_test_ratio;uint8_t[4] _padding0;")
        base += record(b"A", b"\x02\x10\x00estimator_status")
        base += record(b"D", struct.pack("<HQf", 16, 500, .25))
        with tempfile.TemporaryDirectory(dir=ROOT / "simulation-engine/target") as folder:
            file = Path(folder) / "fixture.ulg.xz"
            file.write_bytes(lzma.compress(base))
            data, digest, dropouts = read_ulog(file)
            self.assertEqual(data["estimator_status", 2], [dict(timestamp=500, pos_test_ratio=.25)])
            self.assertEqual((len(digest), dropouts), (64, []))
            file.write_bytes(lzma.compress(base[:-1]))
            with self.assertRaisesRegex(ValueError, "Truncated ULog record"):
                read_ulog(file)

    def test_stored_px4_logs_have_status_ratios_and_outage_outcomes(self):
        for kind, source in ARCHIVES.items():
            with self.subTest(kind=kind):
                data, _, dropouts = read_ulog(EVIDENCE / source)
                self.assertGreater(len(data["estimator_innovations", 0]), 400)
                self.assertIn("pos_test_ratio", data["estimator_status", 0][0])
                self.assertIn("filter_fault_flags", data["estimator_status", 0][0])
                self.assertEqual(dropouts, [8] if kind == "receiver-outage" else [])
                if kind.endswith("outage"):
                    result = outage_report(data)
                    self.assertGreater(result["detectionLatencyS"], 0.)
                    self.assertEqual(result["outcome"], "recovered aiding" if kind == "receiver-outage"
                                     else "landed without recovery")


if __name__ == "__main__":
    unittest.main()

"""P07 regression tests, including an offline audit of the published DataFlash logs."""
import hashlib
import json
import lzma
from pathlib import Path
import tempfile
import unittest

import numpy as np

from arducopter_score import dataflash, limits, load_trace, reference, route_metrics, touchdown, vision_coverage
from phase6 import ROOT

EVIDENCE = ROOT / "documentation/alamein/evidence/P07"


class Acceptance(unittest.TestCase):
    def test_clock_and_idle(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            def write(time, thrust):
                rows = (dict(ms=t, ned=[0, 0, -.02], motors=[thrust]*4) for t in time)
                (folder / "trace.ndjson").write_text("".join(json.dumps(r) + "\n" for r in rows))
            write(range(2, 6002, 2), 0)
            load_trace(folder)
            write([*range(2, 3000, 2), *range(3002, 6002, 2)], 0)
            with self.assertRaisesRegex(ValueError, "Non-500"):
                load_trace(folder)
            write(range(2, 6002, 2), .1)
            with self.assertRaisesRegex(ValueError, "Inherited"):
                load_trace(folder)

    def test_reference_and_rejections(self):
        t = np.arange(0., 96.01, .002)
        p = np.array([reference(x)[0] for x in t])
        self.assertEqual(reference(42)[0], [10, 0, -3])
        self.assertEqual(reference(59)[0], [10, 10, -3])
        self.assertEqual(tuple(reference(96)[0]), (0, 0, -3))
        error = np.zeros(len(t))
        self.assertEqual(route_metrics(t, p, p, error)["routeRmseM"], 0)
        error[(t >= 42) & (t < 45)] = .51
        with self.assertRaisesRegex(ValueError, "Stable segment"):
            route_metrics(t, p, p, error)
        bad = p.copy()
        bad[t > 40, 0] += 1.
        with self.assertRaisesRegex(ValueError, "Position jump"):
            route_metrics(t, p, bad, error * 0)
        bad[t > 40, 2] = 0.
        with self.assertRaisesRegex(ValueError, "Premature"):
            route_metrics(t, bad, p, error * 0)

    def test_touchdown_requires_descent_arrest(self):
        t = np.arange(10) * .002
        p = np.zeros((10, 3))
        p[:, 2] = -.009 + .5 * t
        with self.assertRaisesRegex(ValueError, "ground contact"):
            touchdown(t, p, 0)
        p[-1, 2] = p[-2, 2] + .0001
        self.assertEqual(touchdown(t, p, 0), 9)

    def test_idle_log(self):
        meta = json.loads((EVIDENCE / "idle/summary.json").read_text())
        raw = lzma.decompress((EVIDENCE / "idle/idle.BIN.xz").read_bytes())
        self.assertEqual(hashlib.sha256(raw).hexdigest(), meta["dataFlashSha256"])
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "idle.BIN"
            log.write_bytes(raw)
            outputs = dataflash(log)["RCOU"]
        self.assertTrue(outputs)
        self.assertTrue(all(m.C1 == m.C2 == m.C3 == m.C4 == 1000 for m in outputs))

    def test_flight_logs(self):
        report = json.loads((EVIDENCE / "metrics.json").read_text())
        with tempfile.TemporaryDirectory() as tmp:
            for case in ("square", "gps", "compass", "external"):
                with self.subTest(case=case):
                    directory = EVIDENCE / case
                    meta = json.loads((directory / "run.json").read_text())
                    raw = lzma.decompress((directory / "flight.BIN.xz").read_bytes())
                    self.assertEqual(hashlib.sha256(raw).hexdigest(), report[case]["dataFlashSha256"])
                    path = Path(tmp) / (case + ".BIN")
                    path.write_bytes(raw)
                    messages = dataflash(path)
                    for key, value in limits(case, messages, meta).items():
                        self.assertEqual(value, report[case][key])
                    if case == "gps":
                        with self.assertRaisesRegex(ValueError, "landing policy"):
                            limits(case, messages, dict(meta, requestedLand=True))
                    if case == "external":
                        screen = json.loads((EVIDENCE / "vision-screen.json").read_text())
                        self.assertEqual(vision_coverage(messages), screen[-1]["routeAiding"])
                        self.assertEqual(report[case]["dataFlashSha256"], screen[-1]["dataFlashSha256"])
                        messages["VISV"] = []
                        with self.assertRaisesRegex(ValueError, "aiding gap"):
                            limits(case, messages, meta)


if __name__ == "__main__":
    unittest.main()

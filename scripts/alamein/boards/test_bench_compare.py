"""Synthetic scorer tests. These data never constitute a hardware result."""

from copy import deepcopy
import unittest

from bench_compare import compare, freeze, unique


def fixture():
    # Two separate 30 x 2 mm rails with taps at 15 and 30 mm.
    board = dict(sourceSha256="1" * 64, pads=[], unsupportedNets=[], tracks=[])
    for n, net in enumerate(("supply", "return"), start=1):
        y = 5 * n
        for x in (0, 15, 30):
            board["pads"].append(
                dict(id=f"J{x}.{n}", x=x, y=y, net=net, layers=["F.Cu"], contactMm=1, drillMm=0)
            )
            if x:
                board["tracks"].append(
                    dict(net=net, x1=x - 15, x2=x, y1=y, y2=y, layer="F.Cu", widthMm=2, lengthMm=15)
                )

    def case(amps):
        return dict(
            voltageV=16,
            tempC=20,
            copperUm=35,
            positivePad="J0.1",
            returnPad="J0.2",
            loads=[
                dict(currentA=amps, positivePad="J15.1", returnPad="J15.2"),
                dict(currentA=2, positivePad="J30.1", returnPad="J30.2"),
            ],
        )

    plan = dict(
        sourceSha256=board["sourceSha256"],
        specimen="synthetic",
        session="holdout",
        instruments="synthetic",
        calibrationSessions=["first"],
        cases={"low": case(1), "high": case(6)},
        bounds=dict(voltageV=0.001, currentA=0.001, tempC=0.2),
        limits=dict(inputV=0.01, inputA=0.02, outputV=0.02, outputA=0.02, tempC=1, efficiencyPp=0.5),
    )
    return board, plan


class Bench(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.snapshot = freeze(*fixture())

    def setUp(self):
        self.record = deepcopy(self.snapshot)
        self.registration = self.record["registration"]
        self.data = {
            k: self.record["plan"][k] for k in ("sourceSha256", "specimen", "session", "instruments")
        }
        self.data["cases"] = deepcopy(self.record["predictions"])
        for case in self.data["cases"].values():
            del case["efficiencyPct"]
        self.first = self.data["cases"]["low"]

    def score(self):
        return compare(self.record, self.registration, self.data)

    def test_multiple_outputs_and_worst_case_bounds(self):
        result = self.score()
        self.assertEqual(result["status"], "pass")
        e = result["cases"]["low"]["efficiencyPp"]
        self.assertAlmostEqual(e["error"], 0)
        lo = sum((tap["voltageV"] - 0.001) * (tap["currentA"] - 0.001) for tap in self.first["outputs"])
        self.assertAlmostEqual(e["interval"][1], e["predicted"] - 100 * lo / (16.001 * 3.001))

    def test_straddling_limit_is_inconclusive(self):
        self.first["outputs"][0]["voltageV"] -= 0.02
        self.assertEqual(self.score()["status"], "inconclusive")
        self.first["outputs"][0]["voltageV"] -= 0.005
        self.assertEqual(self.score()["status"], "fail")

    def test_temperature_counts(self):
        self.first["tempC"] += 2
        self.assertEqual(self.score()["status"], "fail")

    def test_rejects_changed_limits_and_foreign_session(self):
        self.data["session"] = "first"
        with self.assertRaisesRegex(ValueError, "session"):
            self.score()
        self.record["plan"]["limits"]["outputV"] = 0.8
        with self.assertRaisesRegex(ValueError, "registration"):
            self.score()

    def test_rejects_bad_measurements(self):
        for wrong in (float("nan"), float("inf"), 0, -0.5, 0.0005, True):
            self.first["inputA"] = wrong
            with self.assertRaises(ValueError):
                self.score()

    def test_rejects_incomplete_sweep_and_wrong_pad(self):
        self.first["outputs"].reverse()
        with self.assertRaisesRegex(ValueError, "pad"):
            self.score()
        del self.data["cases"]["high"]
        with self.assertRaisesRegex(ValueError, "cases"):
            self.score()

    def test_rejects_changed_cad_or_reused_data(self):
        board, plan = fixture()
        with self.assertRaisesRegex(ValueError, "different PCB"):
            freeze(board, dict(plan, sourceSha256="b" * 64))
        with self.assertRaisesRegex(ValueError, "calibration"):
            freeze(board, dict(plan, session="first"))
        with self.assertRaisesRegex(ValueError, "distinct loads"):
            freeze(board, dict(plan, cases={"x": plan["cases"]["low"], "y": plan["cases"]["low"]}))
        with self.assertRaisesRegex(ValueError, "Duplicate JSON"):
            unique([("id", 1), ("id", 2)])


if __name__ == "__main__":
    unittest.main()

"""P07 fix-triggered secondary navigation checks on synthetic telemetry."""

from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from arducopter_aided import COMMAND, EPOCH, FAULTS, Outage, verify_switch


def record(t, **fields):
    return SimpleNamespace(TimeUS=round(t * 1e6), **fields)


class Aided(unittest.TestCase):
    def setUp(self):
        self.meta = dict(
            changes=[[t + EPOCH + 0.01, k, v] for t, k, v in FAULTS["gps"]],
            sourceSet2S=61.31,
            ackS=61.32,
            gpsRawFix=1,
        )
        self.data = dict(
            GPA=[record(59, HAcc=2)],
            GPS=[record(t / 10, I=0, Status=1 if 613 <= t < 793 else 6) for t in range(501, 900, 2)],
            XKFS=[record(t / 10, C=0, SS=int(t >= 614)) for t in range(500, 900)],
            VISP=[record(t / 20, Ign=False) for t in range(1228, 1586)],
            VISV=[record(t / 20, Ign=False) for t in range(1228, 1586)],
        )

    def verify(self):
        return verify_switch(self.data, self.meta, 90)

    def test_switch_on_live_loss_only(self):
        link = Mock()
        monitor = Outage(link)

        def send(kind, system=1, **kwargs):
            link.recv_match.return_value = SimpleNamespace(
                get_type=lambda: kind, get_srcSystem=lambda: system, get_srcComponent=lambda: 1, **kwargs
            )
            monitor.recv_match()

        send("ATTITUDE", time_boot_ms=61000)
        send("GPS_RAW_INT", fix_type=1)
        send("GPS_RAW_INT", fix_type=6)
        send("GPS_RAW_INT", system=2, fix_type=1)
        self.assertIsNone(monitor.sent_at)
        send("ATTITUDE", time_boot_ms=61310)
        send("GPS_RAW_INT", fix_type=1)
        send("GPS_RAW_INT", fix_type=1)
        send("GPS_RAW_INT", fix_type=6)
        send("COMMAND_ACK", command=COMMAND, result=0)
        self.assertEqual(monitor.sent_at, 61.31)
        self.assertEqual(monitor.ack_at, 61.31)
        calls = [c.args for c in link.mav.command_long_send.call_args_list if c.args[2] == COMMAND]
        self.assertEqual([args[4] for args in calls], [2])

    def test_one_confirmed_outage(self):
        self.assertEqual(self.verify()["gpsNoFixSamples"], 90)

    def test_missing_ack(self):
        self.meta["ackS"] = None
        with self.assertRaisesRegex(ValueError, "ACK"):
            self.verify()

    def test_ack_cannot_replace_source_evidence(self):
        for m in self.data["XKFS"]:
            m.SS = 0
        with self.assertRaisesRegex(ValueError, "GPS then external"):
            self.verify()

    def test_no_fix_recovery_in_middle(self):
        self.data["GPS"][100].Status = 6
        with self.assertRaisesRegex(ValueError, "continuous GPS"):
            self.verify()

    def test_ignored_visual_velocity(self):
        for m in self.data["VISV"]:
            m.Ign = True
        with self.assertRaisesRegex(ValueError, "VISV"):
            self.verify()

    def test_missing_injection(self):
        self.meta["changes"].pop()
        with self.assertRaisesRegex(ValueError, "confirmation"):
            self.verify()


if __name__ == "__main__":
    unittest.main()

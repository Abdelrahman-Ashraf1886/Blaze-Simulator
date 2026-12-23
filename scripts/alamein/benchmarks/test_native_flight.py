"""Checks for the closed-loop flight scorer, the emulated-board comparison and the trace default.

No upstream firmware is needed. The last test needs `npm run engine:build`."""
import copy
import csv
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest

import native_flight as flight
from native_controller import build
from native_esp32 import compare, resealed

EVIDENCE = flight.ROOT / "documentation/alamein/evidence/native-flight"


def recorded(name, seed=42):
    """Rebuild the scorer's inputs from a committed flight CSV."""
    metrics = json.loads((EVIDENCE / "metrics.json").read_text())[name]["flights"][str(seed)]
    table, rows = [], []
    with (EVIDENCE / f"{name}-seed{seed}.csv").open() as source:
        for r in csv.DictReader(source):
            ms = int(r["ms"])
            table.append((ms, *(float(r[f"sp_{a}_dps"]) for a in "xyz"), *(float(r[f"w{a}_dps"]) for a in "xyz")))
            tick = ms - 4
            rows.append(dict(ms=tick, applied=[float(r[f"raw_{m}"]) for m in ("RR", "FR", "RL", "FL")],
                             truth=dict(position_enu_m=[0., 0., float(r["truth_up_m"])])))
    return table, rows, metrics["setpointDps"]


class Scorer(unittest.TestCase):
    def test_recorded_flights_pass_and_wrong_ones_fail(self):
        for name in ("betaflight", "inav"):
            table, rows, rate = recorded(name)
            # The ringing limits are newer than these recordings and are tested on their own below.
            ringing = {f"{axis} {kind}" for axis in flight.AXES for kind in ("peak", "ringing")}
            self.assertEqual([k for k, ok in flight.score(table, rows, rate)["checks"].items()
                              if not ok and k not in ringing], [], name)

            def failed(table=table, rows=rows):
                return [k for k, ok in flight.score(table, rows, rate)["checks"].items() if not ok]

            backwards = [(r[0], *r[1:4], r[4], -r[5], r[6]) for r in table]
            self.assertIn("pitch+ sign and dominant axis", failed(backwards))
            weak = [(*r[:4], r[4] * .5, r[5], r[6]) for r in table]
            self.assertIn("roll+ tracking", failed(weak))
            noisy = [(*r[:6], r[6] + 8.) for r in table]
            self.assertIn("yaw settles", failed(noisy))
            still_running = copy.deepcopy(rows)
            still_running[-1]["applied"] = [.04] * 4
            self.assertIn("zero motors after disarm", failed(rows=still_running))
            grounded = copy.deepcopy(rows)
            for r in grounded:
                r["truth"]["position_enu_m"][2] = .02
            self.assertIn("airborne through the doublets", failed(rows=grounded))

    def test_peak_and_overshoot_limits_on_hand_made_responses(self):
        # Step 0 -> 100: the line is 110. Two separate excursions count two, one long one counts one.
        self.assertEqual(flight.overshoots([50, 120, 130, 105, 90, 112, 100], 0, 100, 100), 2)
        self.assertEqual(flight.overshoots([50, 120, 115, 111, 108, 110, 90], 0, 100, 100), 1)
        # Reversal 100 -> -100: the size is 200, so the line is -120. Undershoot does not count.
        self.assertEqual(flight.overshoots([0, -115, -90, -125, -60, -121], 100, -100, 200), 2)
        self.assertEqual(flight.overshoots([0, -119, -100, -119, -100], 100, -100, 200), 0)
        # A perfect square response passes; the same with a 140 % spike on roll fails on the peak.
        rate = [100., 100., 60.]
        table = []
        for ms in range(8, flight.END_MS, 4):
            sp = flight.setpoint_dps(ms - 4, rate)
            table.append((ms, *sp, *sp))
        checks = flight.score(table, [], rate)["checks"]
        ringing = [f"{axis} {kind}" for axis in flight.AXES for kind in ("peak", "ringing")]
        self.assertTrue(all(checks[k] for k in ringing))
        spike = flight.FIRST_DOUBLET_MS + 100
        table = [(*r[:4], 140., r[5], r[6]) if r[0] == spike else r for r in table]
        checks = flight.score(table, [], rate)["checks"]
        self.assertEqual([k for k in ringing if not checks[k]], ["roll peak"])

    def test_stick_offsets_give_the_requested_rates(self):
        # Betaflight ACTUAL rates, expo 0: d*70 + 600*d*|d| deg/s for d = offset/500.
        for wanted in flight.SETPOINT_DPS:
            d = flight.bf_setpoint_rc(wanted) / 500
            self.assertAlmostEqual(70 * d + 600 * d * d, wanted, delta=1.)

    def test_rate_maps_reach_the_firmware_axes(self):
        sent = flight.bf_rates((1., 2., 3.))
        self.assertEqual((sent[0], -sent[1], -sent[2]), (1., 2., 3.))  # sitl.c negates y and z
        self.assertEqual(flight.inav_rates((1., 2., 3.)), (1., 2., 3.))


class ExampleController(unittest.TestCase):
    def test_motor_torque_opposes_each_body_rate_by_the_vehicle_geometry(self):
        model = flight.vehicle_model()
        motors = model["vehicleLoad"]["vehicle"]["motors"]

        def torque(channels):
            total = [0., 0., 0.]
            for motor, channel in zip(motors, model["motorChannels"]):
                x, y, _ = motor["position"]
                duty = channels[channel - 1]
                total[0] += y * duty   # r x F for thrust along +z
                total[1] -= x * duty
                total[2] += duty if motor["spin"] == "cw" else -duty  # reaction opposes the spin
            return total

        with tempfile.TemporaryDirectory() as folder:
            program = build(Path(folder), "c99")
            for axis in range(3):
                requests = [flight.seal(b"H", 5, 0, [0.] * 6, 0)]
                for tick in range(4, 2008, 4):
                    gyro = [.5 if tick == 2004 and i == axis else 0. for i in range(3)]
                    requests.append(flight.seal(b"I", 5, tick, [0., 0., 9.81, *gyro], 0))
                replies = subprocess.run([str(program)], input=b"".join(requests), stdout=subprocess.PIPE).stdout
                channels = struct.unpack("<4f", replies[-44:][16:32])
                got = torque(channels)
                self.assertLess(got[axis], -1e-4, (axis, channels))
                for other in {0, 1, 2} - {axis}:
                    self.assertAlmostEqual(got[other], 0., delta=1e-4)


class EmulatedComparison(unittest.TestCase):
    def test_compare_catches_value_order_and_count(self):
        frames = [flight.seal(b"M", 7, tick, [.3, .31, .32, .33, 0., 0.], 1) for tick in (8, 12)]
        self.assertTrue(compare(frames, list(frames))["pass"])
        off = [frames[0], flight.seal(b"M", 7, 12, [.3, .3105, .32, .33, 0., 0.], 1)]
        self.assertFalse(compare(frames, off)["pass"])
        self.assertFalse(compare(frames, frames[::-1])["pass"])
        self.assertFalse(compare(frames, frames[:1])["pass"])

    def test_handshake_rewrite_changes_only_mode_and_checksum(self):
        hello = flight.seal(b"H", 9, 0, [0.] * 6, 0)
        bench = resealed(hello, 1)
        self.assertEqual(bench[:40], hello[:40])
        self.assertEqual(struct.unpack_from("<H", bench, 40)[0], 1)
        self.assertEqual(resealed(bench, 0), hello)


class TraceDefault(unittest.TestCase):
    def test_stdout_stays_empty_without_emit_trace_and_physics_is_unchanged(self):
        def run(extra):
            replies, imu = [], []
            with tempfile.TemporaryDirectory() as folder:
                path, out = Path(folder) / "model.json", Path(folder) / "stdout"
                path.write_text(json.dumps(flight.vehicle_model()))
                with out.open("wb") as stdout, tempfile.TemporaryFile() as log:
                    command = [flight.BINARY, "--autopilot", "custom-sitl", "127.0.0.1:0", path, *extra]
                    with flight.process(command, stdout=stdout, stderr=log) as child:
                        port = listening(log, child)
                        with flight.socket.create_connection(("127.0.0.1", port), timeout=4) as link, \
                                link.makefile("rb") as source:
                            session = flight.check(source.read(44), "H")[3]
                            link.sendall(flight.seal(b"R", session, 0, [0.] * 6, 128))
                            for tick in range(4, 204, 4):
                                packet = source.read(44)
                                imu.append(packet[12:42])
                                state = 0 if tick == 4 else 2 if tick == 200 else 1
                                duty = [.4 if state == 1 else 0.] * 4 + [0., 0.]
                                link.sendall(flight.seal(b"M", session, tick, duty, state))
                            self.assertEqual(child.wait(timeout=5), 0)
                return imu, out.read_bytes()

        quiet_imu, quiet_out = run([])
        traced_imu, traced_out = run(["--emit-trace"])
        self.assertEqual(quiet_out, b"")
        self.assertEqual(quiet_imu, traced_imu)
        self.assertEqual(len(traced_out.splitlines()), 49)


def listening(log, child):
    deadline = flight.time.monotonic() + 8
    while True:
        log.seek(0)
        text = log.read().decode()
        if "Waiting for custom SITL at 127.0.0.1:" in text and text.endswith("\n"):
            return int(text.strip().split(":")[-1])
        flight.require(child.poll() is None and flight.time.monotonic() < deadline, text or "SITL start timeout")
        flight.time.sleep(.01)


if __name__ == "__main__":
    unittest.main()

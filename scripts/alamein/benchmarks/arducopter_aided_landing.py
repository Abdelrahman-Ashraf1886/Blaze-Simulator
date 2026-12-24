"""P07. GPS is lost for good and the vehicle lands in wind on an external position sensor.

Same firmware, route and loss times as the GPS-only case (arducopter_square.py `gps`), without the
restoration. When the live GPS_RAW_INT fix drops below 3D the harness asks for EKF source set 2:
position and velocity from the simulator's external tracker, such as a stereo camera's visual odometry
or motion capture. LAND is requested at the same time the GPS case ends its route. See gps-aided.md.
The tracker is ideal apart from white noise. This tests the hand-over and the landing, not a camera.
"""
import argparse
import json
import math
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path

import numpy as np
from pymavlink import mavutil

import arducopter_square as square
from arducopter_aided import COMMAND, SOURCES
from arducopter_conditions import start_of
from arducopter_electrical import sha
from arducopter_link import ARGS, BINARY, HOME, SIM
from arducopter_score import clock, dataflash, load_trace, touchdown
from phase6 import owned, process, require

CASE = "aided-landing"
LOST = [f for f in square.FAULTS["gps"] if f[0] <= 11]
LAND_AT = 42.
WINDS = {"calm": 0., "wind3": 3., "wind6": 6.}

# ---- Acceptance, frozen before the first flight ---------------------------------------------------
LAND_M = .5     # Touchdown from the commanded hold point, in every wind. The calm limit of the GPS-only
                # case, with no allowance for wind: a vehicle that knows its position must hold it.
OUTAGE_M = .5   # Largest horizontal distance from the moving target between the switch and LAND
SWITCH_S = 1.   # From the first message without a 3D fix to the acknowledged source set
# The vehicle must stay in GUIDED until the requested LAND, with no EKF failsafe, and disarm by itself.
# ----------------------------------------------------------------------------------------------------


class Switch:
    """Asks for source set 2 when the fix is lost. It never sees the simulator's position."""

    def __init__(self, link):
        self.link, self.mav = link, link.mav
        self.now = self.lost_at = self.ack_at = None
        self.asked = self.had_fix = False

    def recv_match(self, **kwargs):
        msg = self.link.recv_match(**kwargs)
        if msg is None or msg.get_srcSystem() != 1 or msg.get_srcComponent() != 1:
            return msg
        kind = msg.get_type()
        if kind == "ATTITUDE":
            self.now = msg.time_boot_ms / 1000
            if not self.asked:
                self.mav.command_long_send(1, 1, 511, 0, 24, 100000, 0, 0, 0, 0, 0)
                self.asked = True
        if kind == "GPS_RAW_INT" and self.now is not None and self.now >= square.EPOCH:
            if msg.fix_type >= 3:
                self.had_fix = True
            elif self.had_fix and self.lost_at is None:
                self.lost_at = self.now
                self.mav.command_long_send(1, 1, COMMAND, 0, 2, 0, 0, 0, 0, 0, 0)
        if kind == "COMMAND_ACK" and msg.command == COMMAND and msg.result == 0:
            self.ack_at = self.now
        return msg


def fly(exe, folder, wind):
    require(sha(exe) == square.FIRMWARE, "Unexpected firmware. A source build needs BLAZE_COPTER_SHA256.")
    folder.mkdir(parents=True)
    path = square.profile(folder, False)
    data = json.loads(path.read_text())
    data["flightStart"].update(start_of(wind) or {})
    path.write_text(json.dumps(data, indent=2) + "\n")
    with (folder / "defaults.parm").open("a") as parm:
        parm.write("".join(f"{k},{v}\n" for k, v in SOURCES.items()))
    args = [exe, "--model", "JSON:127.0.0.1", "--home", ",".join(map(str, HOME)), "--speedup", "4", "--rate", "500",
            "--defaults", folder / "defaults.parm", "--serial0", "none", "--serial1", "tcp:5761:nowait",
            "--serial2", "none", "--serial5", "sim:vicon"]
    square.FAULTS[CASE] = LOST
    with ExitStack() as stack:
        tmp = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=folder)))
        trace, bl, fw = [stack.enter_context((folder / name).open("wb"))
                         for name in ("trace.ndjson", "blaze.log", "firmware.log")]
        engine = stack.enter_context(process([BINARY, *SIM, "127.0.0.1:9002", path, *ARGS], stderr=bl, stdout=trace))
        for _ in range(250):
            if b"Waiting for ArduPilot" in (folder / "blaze.log").read_bytes():
                break
            time.sleep(.02)
        owned(engine, "udp", 9002)
        child = stack.enter_context(process(args, cwd=tmp, stdout=fw, stderr=fw))
        time.sleep(.4)
        owned(child, "tcp", 5761)
        link = mavutil.mavlink_connection("tcp:127.0.0.1:5761", source_system=255)
        stack.callback(link.close)
        switch = Switch(link)
        stats = square.drive(switch, child, engine, CASE)
        child.terminate()
        child.wait(timeout=5)
        log, = tmp.rglob("*.BIN")
        log.rename(folder / "flight.BIN")
    stats.update(case=CASE, windMps=wind, lostS=switch.lost_at, ackS=switch.ack_at,
                 firmwareSha256=square.FIRMWARE, engineSha256=sha(BINARY))
    (folder / "run.json").write_text(json.dumps(stats, indent=2) + "\n")


def score(folder, wind):
    meta = json.loads((folder / "run.json").read_text())
    require(meta["windMps"] == wind and meta["engineSha256"] == sha(BINARY), "Mislabeled run")
    model = json.loads((folder / "model.json").read_text())["flightStart"]
    require(model.get("wind") == (start_of(wind) or {}).get("wind"), "Wrong wind")
    data = dataflash(folder / "flight.BIN", "ARM MODE GPS ERR XKFS VISP DSF".split())
    require([m.ArmState for m in data["ARM"]] == [1, 0] and not any(m.Forced for m in data["ARM"]), "Abnormal arming")
    require(not any(m.Dp for m in data["DSF"]), "DataFlash drops")
    lost = square.EPOCH + LOST[-1][0]
    require(all(m.Status < 3 for m in data["GPS"] if clock(m) > lost + 1), "GPS came back")
    land, = [clock(m) for m in data["MODE"] if m.Mode == 9]
    sec, pos, _ = load_trace(folder)
    contact = touchdown(sec, pos, land)
    target = np.array(square.reference(LAND_AT)[0][:2])
    out = (sec >= meta["ackS"]) & (sec < land)
    route = np.array([square.reference(t - square.EPOCH)[0][:2] for t in sec[out]])
    off = pos[contact, :2] - target
    result = dict(
        windMps=wind, touchdownFromHoldPointM=round(float(np.hypot(*off)), 4), northEastM=[round(float(x), 4) for x in off],
        maxOutageErrorM=round(float(np.linalg.norm(pos[out, :2] - route, axis=1).max()), 4),
        switchS=round(meta["ackS"] - meta["lostS"], 3), landRequestedByHarness=meta["requestedLand"],
        landS=round(land, 3), landToContactS=round(float(sec[contact] - land), 3),
        ekfFailsafes=sum(m.Subsys in (16, 17) and m.ECode != 0 for m in data["ERR"]),
        visionSamplesInOutage=sum(meta["ackS"] <= clock(m) < land for m in data["VISP"]),
        dataFlashSha256=sha(folder / "flight.BIN"), traceSha256=sha(folder / "trace.ndjson"))
    result["passed"] = (result["touchdownFromHoldPointM"] <= LAND_M and result["maxOutageErrorM"] <= OUTAGE_M
                        and 0 <= result["switchS"] <= SWITCH_S and land >= square.EPOCH + LAND_AT - .05
                        and result["ekfFailsafes"] == 0 and result["visionSamplesInOutage"] > 0)
    require(math.isfinite(result["touchdownFromHoldPointM"]), "No touchdown")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--copter", type=Path, help="Capture missing flights, otherwise only rescore")
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    report = dict(firmwareSha256=square.FIRMWARE, pinnedBinary=square.FIRMWARE == square.PINNED, engineSha256=sha(BINARY),
                  limits=dict(touchdownM=LAND_M, outageM=OUTAGE_M, switchS=SWITCH_S), flights={})
    for name, wind in WINDS.items():
        folder = args.runs.resolve() / name
        if not folder.exists():
            require(args.copter, f"Missing recording {folder}")
            fly(args.copter.resolve(strict=True), folder, wind)
        report["flights"][name] = score(folder, wind)
        print(name, json.dumps(report["flights"][name]), flush=True)
    report["passed"] = all(f["passed"] for f in report["flights"].values())
    args.out.write_text(json.dumps(report, indent=2) + "\n")
    raise SystemExit(not report["passed"])

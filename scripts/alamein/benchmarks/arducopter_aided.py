"""P07 diagnostic. Fly the square with a GPS outage and a fix-triggered switch to simulated Vicon."""

import argparse
from contextlib import ExitStack
import json
from pathlib import Path
import subprocess
import tempfile
import time

from pymavlink import mavutil
import numpy as np

from arducopter_electrical import electrical, replay, sha
from arducopter_link import ARGS, BINARY, HOME, SIM
from arducopter_score import (
    TOPICS,
    check_gyro_drift,
    clock,
    dataflash,
    load_trace,
    rmse,
    route_metrics,
    touchdown,
)
from arducopter_drift import ground_gyro
from arducopter_square import EPOCH, FAULTS, FIRMWARE, drive, profile, reference
from phase6 import owned, process, require

COMMAND = mavutil.mavlink.MAV_CMD_SET_EKF_SOURCE_SET
SOURCES = dict(
    VISO_TYPE=1,
    SERIAL5_PROTOCOL=2,
    SIM_VICON_P_SD=0.025,
    SIM_VICON_V_SD=0.015,
    SIM_VICON_RATE=50,
    SIM_VICON_TMASK=16,
    EK3_SRC2_POSXY=6,
    EK3_SRC2_VELXY=6,
    EK3_SRC2_VELZ=6,
)


class Outage:
    """Decorate the pinned square driver with fault commands on its SITL clock."""

    def __init__(self, link):
        self.link = link
        self.mav = link.mav
        self.sent = set()
        self.gps_requested = self.had_fix = False
        self.lost_fix = None
        self.sent_at = self.ack_at = self.now = None

    def recv_match(self, **kwargs):
        msg = self.link.recv_match(**kwargs)
        if msg is None or msg.get_srcSystem() != 1 or msg.get_srcComponent() != 1:
            return msg
        if msg.get_type() == "ATTITUDE":
            self.now = msg.time_boot_ms / 1000
            if not self.gps_requested:
                self.mav.command_long_send(1, 1, 511, 0, 24, 100000, 0, 0, 0, 0, 0)
                self.gps_requested = True
            for at, key, value in FAULTS["gps"]:
                if self.now >= EPOCH + at and (at, key) not in self.sent:
                    self.mav.param_set_send(1, 1, key.encode(), value, 9)
                    self.sent.add((at, key))
        if msg.get_type() == "GPS_RAW_INT" and self.now is not None and self.now >= EPOCH:
            if msg.fix_type >= 3:
                self.had_fix = True
            elif self.had_fix and self.sent_at is None:
                self.lost_fix = int(msg.fix_type)
                self.mav.command_long_send(1, 1, COMMAND, 0, 2, 0, 0, 0, 0, 0, 0)
                self.sent_at = self.now
        if msg.get_type() == "COMMAND_ACK" and msg.command == COMMAND and msg.result == 0:
            self.ack_at = self.now
        return msg


def fly(exe, folder):
    require(sha(exe) == FIRMWARE, "Unexpected firmware")
    folder.mkdir(parents=True, exist_ok=False)
    model = profile(folder, False)
    defaults = folder / "defaults.parm"
    params = dict(line.split(",", 1) for line in defaults.read_text().splitlines())
    defaults.write_text("".join(f"{k},{v}\n" for k, v in (params | SOURCES).items()))
    args = [
        exe,
        "--model",
        "JSON:127.0.0.1",
        "--home",
        ",".join(map(str, HOME)),
        "--speedup",
        "6",
        "--rate",
        "500",
        "--defaults",
        defaults,
        "--serial0",
        "none",
        "--serial1",
        "tcp:5761:nowait",
        "--serial2",
        "none",
        "--serial5",
        "sim:vicon",
    ]
    with ExitStack() as stack:
        tmp = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=folder)))
        trace, bl, fw = [
            stack.enter_context((folder / name).open("wb"))
            for name in ("trace.ndjson", "blaze.log", "firmware.log")
        ]
        engine = stack.enter_context(
            process([BINARY, *SIM, "127.0.0.1:9002", model, *ARGS], stderr=bl, stdout=trace)
        )
        for _ in range(250):
            if b"Waiting for ArduPilot" in (folder / "blaze.log").read_bytes():
                break
            time.sleep(0.02)
        owned(engine, "udp", 9002)
        child = stack.enter_context(process(args, cwd=tmp, stdout=fw, stderr=fw))
        time.sleep(0.4)
        owned(child, "tcp", 5761)
        link = mavutil.mavlink_connection("tcp:127.0.0.1:5761", source_system=255)
        stack.callback(link.close)
        outage = Outage(link)
        stats = drive(outage, child, engine, "square")
        child.terminate()
        child.wait(timeout=5)
        (log,) = tmp.rglob("*.BIN")
        log.rename(folder / "flight.BIN")
    stats.update(
        case="aided",
        epoch=EPOCH,
        firmwareSha256=FIRMWARE,
        engineSha256=sha(BINARY),
        sourceSet2S=outage.sent_at,
        ackS=outage.ack_at,
        gpsRawFix=outage.lost_fix,
    )
    (folder / "run.json").write_text(json.dumps(stats, indent=2) + "\n")


def verify_switch(data, meta, stop):
    """Require a real sequence of receiver records and logged EKF bank selection."""
    for at, key, value in FAULTS["gps"]:
        require(
            any(0 <= stamp - EPOCH - at < 0.5 and key == p and value == x for stamp, p, x in meta["changes"]),
            f"Missing {key} confirmation",
        )
    gps = [m for m in data["GPS"] if m.I == 0 and EPOCH <= clock(m) < stop]
    require(gps and max(np.diff([EPOCH, *(clock(m) for m in gps), stop])) < 0.25, "GPS record gap")
    loss = [clock(m) for m in gps if m.Status < 3]
    require(
        loss and 61 <= loss[0] < 62 and 79 <= loss[-1] < 80 and max(np.diff(loss)) < 0.25,
        "Expected one continuous GPS outage",
    )
    first = loss[0]
    recovered = next(clock(m) for m in gps if clock(m) > loss[-1])
    require(
        79 <= recovered < 80 and any(m.HAcc >= 1.9 for m in data["GPA"] if 58 <= clock(m) < 61),
        "GPS degradation or recovery missing",
    )
    sent, ack = meta["sourceSet2S"], meta["ackS"]
    # GCS receipt timestamps use the preceding 50 Hz ATTITUDE frame.
    require(
        meta["gpsRawFix"] in (0, 1, 2)
        and sent is not None
        and ack is not None
        and first - 0.021 <= sent <= ack < first + 0.5,
        "Missing fix-driven switch or ACK",
    )
    sel = [m for m in data["XKFS"] if m.C == 0 and EPOCH <= clock(m) <= stop]
    require(sel and max(np.diff([EPOCH, *(clock(m) for m in sel), stop])) < 0.25, "EKF selection log gap")
    banks = [(clock(m), m.SS) for i, m in enumerate(sel) if i == 0 or m.SS != sel[i - 1].SS]
    require(
        [s for _, s in banks] == [0, 1] and max(first, sent) <= banks[1][0] < first + 0.5,
        "Expected GPS then external navigation through landing",
    )
    selected = banks[1][0]
    coverage = {}
    for topic in ("VISP", "VISV"):
        times = [clock(m) for m in data[topic] if not m.Ign and selected <= clock(m) < recovered]
        gap = max(np.diff([selected, *times, recovered]))
        require(len(times) > 180 and gap < 0.8, f"Insufficient {topic} during GPS loss")
        coverage[topic] = dict(samples=len(times), maxGapMs=round(float(gap) * 1000))
    return dict(
        noFixS=first,
        gpsRawFix=meta["gpsRawFix"],
        sentS=sent,
        ackS=ack,
        firstBank2S=selected,
        fixRestoredS=recovered,
        gpsNoFixSamples=len(loss),
        aidingDuringLoss=coverage,
    )


def score(folder):
    meta = json.loads((folder / "run.json").read_text())
    require(
        meta["case"] == "aided"
        and meta["epoch"] == EPOCH
        and meta["firmwareSha256"] == FIRMWARE
        and meta["engineSha256"] == sha(BINARY)
        and meta["requestedLand"],
        "Mislabeled run",
    )
    plant = json.loads((folder / "model.json").read_text())
    with tempfile.TemporaryDirectory() as tmp:
        require(plant == json.loads(profile(Path(tmp), False).read_text()), "Unexpected plant")
    data = dataflash(folder / "flight.BIN", [*TOPICS, "XKFS", "IMU"])
    params = {m.Name: round(m.Value, 6) for m in data["PARM"] if clock(m) < 5}
    for name, expected in dict(
        **SOURCES,
        SIM_GPS1_ENABLE=1,
        GPS1_TYPE=1,
        SIM_GPS2_ENABLE=0,
        SIM_GPS1_HZ=5,
        SIM_GPS1_LAG_MS=100,
        AHRS_EKF_TYPE=3,
        ARMING_SKIPCHK=0,
        SIM_IMU_COUNT=1,
        EK3_SRC_OPTIONS=0,
        EK3_SRC1_POSXY=3,
        EK3_SRC1_VELXY=3,
        EK3_SRC1_VELZ=3,
        EK3_SRC1_POSZ=1,
        EK3_SRC2_POSZ=1,
        EK3_SRC1_YAW=1,
        EK3_SRC2_YAW=1,
    ).items():
        require(params.get(name) == expected, f"Unexpected {name}")
    check_gyro_drift(data["PARM"], False)
    require(any("using GPS" in m.Message and clock(m) < EPOCH for m in data["MSG"]), "No initial GPS aiding")
    require(
        data["DSF"] and not any(m.Dp for m in data["DSF"]) and not any(m.ECode for m in data["ERR"]),
        "DataFlash errors",
    )
    require(
        [m.ArmState for m in data["ARM"]] == [1, 0] and not any(m.Forced for m in data["ARM"]),
        "Bad arm sequence",
    )
    arm, stop = map(clock, data["ARM"])
    modes = [m for m in data["MODE"] if clock(m) >= arm - 0.1]
    require(
        46.9 <= arm < 49
        and [m.Mode for m in modes] == [4, 9]
        and modes[-1].Rsn == 2
        and 146 <= clock(modes[-1]) < 147 < stop,
        "Expected GUIDED throughout and requested LAND",
    )
    land = clock(modes[-1])
    health = [m for m in data["XKF4"] if arm <= clock(m) <= stop]
    require(
        len(health) > 1000
        and all(m.FS == 0 for m in health)
        and not any("EKF3" in m.Message and "reset" in m.Message.lower() for m in data["MSG"]),
        "EKF fault",
    )
    switch = verify_switch(data, meta, stop)
    sec, pos, motors = load_trace(folder)
    require(not motors[-50:].any() and abs(pos[-1, 2]) < 0.03, "Expected touchdown and idle")
    contact = touchdown(sec, pos, land)
    ekf = data["XKF1"]
    times = np.array([clock(m) for m in ekf])
    require(times[0] < arm and times[-1] > stop and np.max(np.diff(times)) < 0.25, "EKF log gap")
    estimate = np.array([np.interp(sec, times, [getattr(m, f) for m in ekf]) for f in ("PN", "PE", "PD")]).T
    estimate -= estimate[np.searchsorted(sec, EPOCH)].copy()
    target = np.array([reference(x)[0] for x in sec - EPOCH])
    error = np.linalg.norm(pos - target, axis=1)
    route = route_metrics(sec - EPOCH, pos, estimate, error)
    lost = (sec >= switch["noFixS"]) & (sec < switch["fixRestoredS"])
    route["outageRmseM"] = rmse(error[lost])
    route["outageMaxHorizontalErrorM"] = round(
        float(np.linalg.norm((pos - target)[lost, :2], axis=1).max()), 5
    )
    samples = replay(folder, sec, motors)
    battery = plant["vehicleLoad"]["propulsion"]["battery"]
    return dict(
        purpose="Linux SITL diagnostic only. Fix-triggered EKF source set 2. No physical sensors.",
        firmwareSha256=FIRMWARE,
        engineSha256=sha(BINARY),
        dataFlashSha256=sha(folder / "flight.BIN"),
        traceSha256=sha(folder / "trace.ndjson"),
        matchedFrames=len(sec),
        drift=dict(simDriftSpeed=params["SIM_DRIFT_SPEED"], **ground_gyro(data["IMU"])),
        switch=switch,
        route=route,
        landModeS=land,
        landReason=modes[-1].Rsn,
        disarmedS=stop,
        touchdownS=sec[contact],
        touchdownOffsetM=round(float(np.linalg.norm(pos[contact, :2])), 5),
        electrical=electrical(sec, samples, battery, data, False),
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--copter", type=Path, help="Capture a fresh flight before scoring")
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    root = args.runs.resolve()
    if args.copter:
        fly(args.copter.resolve(strict=True), root)
    result = score(root)
    args.out.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    print("Aided flight", result["switch"], result["route"])

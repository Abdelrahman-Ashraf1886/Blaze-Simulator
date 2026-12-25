"""Linux SITL only. Why INAV's raw motor output stays near 0.081 after RC loss on the fixed stand.

The same fixed-stand replay as native_mixer.py runs four times. Each variant changes one INAV
setting from stock: none, throttle_idle, failsafe_throttle, failsafe_stick_threshold. The script reads
back the stored value and reports raw motor output at the end (RC silent for 1.2 s, then idle sticks again).
"""
import argparse
import json
import socket
import struct
import tempfile
import time
from pathlib import Path

from native_mixer import HOST, MSP, configure, replay
from phase5 import require
from phase6 import owned, process

TAIL = (6200, 6400)  # 4 ms ticks: the end of the recording, where the earlier trace showed 0.081
VARIANTS = (("stock", None, None), ("throttle_idle 4 %", "throttle_idle", struct.pack("<f", 4.)),
            ("failsafe_throttle 1300", "failsafe_throttle", struct.pack("<H", 1300)),
            ("failsafe_stick_threshold 0", "failsafe_stick_threshold", struct.pack("<H", 0)))


def trial(exe, name, value, work):
    cmd = [exe, "--path=" + str(work / "profile.bin")]
    for setup in (True, False):
        with (work / "console.log").open("ab") as log:
            with process(cmd, cwd=work, stdout=log, stderr=log) as child:
                time.sleep(5)
                owned(child, "tcp", 5760)
                with socket.create_connection((HOST, 5760), timeout=2) as link, link.makefile("rb") as stream:
                    link.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                    msp = MSP(link, stream)
                    if setup:
                        if name:
                            msp.identify(False)
                            msp.call(0x1004, name.encode() + b"\0" + value)
                        configure(msp)  # ends with an EEPROM write
                    else:
                        stored = {key: msp.call(0x1003, key.encode() + b"\0").hex()
                                  for key in ("throttle_idle", "failsafe_throttle", "failsafe_procedure",
                                              "failsafe_stick_threshold")}
                        if name:
                            require(stored[name] == value.hex(), f"{name} was not stored: {stored[name]}")
                        return replay(msp, None, child, False), stored
        time.sleep(.25)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inav", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    results = {}
    for label, name, value in VARIANTS:
        with tempfile.TemporaryDirectory() as folder:
            rows, stored = trial(args.inav.resolve(strict=True), name, value, Path(folder))
        tail = [v for r in rows if TAIL[0] <= r[0] < TAIL[1] for v in r[1:5]]
        results[label] = dict(storedHex=stored, rawMinAtEnd=round(min(tail), 4),
                              rawMaxAtEnd=round(max(tail), 4), armedAtEnd=bool(rows[-1][5]))
        print(label, results[label], flush=True)
    (args.out / "inav-failsafe.json").write_text(json.dumps(results, indent=2) + "\n")


if __name__ == "__main__":
    main()

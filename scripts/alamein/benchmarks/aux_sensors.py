"""Check C99 auxiliary sensor decoding against the independent P05 event mirror."""
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile

from phase6 import BINARY, FRAME, SOURCE, check, model, process, require, simulator


def replay(path, binary, fault=None):
    with simulator(path, "--aux-sensors") as (link, src, engine, _), tempfile.TemporaryFile() as log, \
            process([binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log) as host:
        for tick in range(0, 1001, 4):
            while True:
                packet = src.read(FRAME.size)
                kind = chr(packet[3])
                check(packet, kind)
                if kind == "C" and tick == 20:
                    if fault == "missing":
                        continue
                    if fault == "duplicate":
                        host.stdin.write(packet)
                    if fault == "crc":
                        packet = packet[:-1] + bytes([packet[-1] ^ 1])
                host.stdin.write(packet)
                if kind in ("H", "I"):
                    break
            host.stdin.flush()
            if fault and tick == 20:
                require(host.wait(timeout=2) == 2, "Invalid batch accepted")
                return
            reply = host.stdout.read(FRAME.size)
            require(check(reply, "M" if tick else "R")[4] == tick, "Bad reply time")
            link.sendall(reply)
        require(host.wait(timeout=2) == engine.wait(timeout=3) == 0, "Run failed")
        log.seek(0)
        return [list(map(float, line.split())) for line in log]


def verify(path, received):
    output = subprocess.check_output([BINARY, "--autopilot", "sensor-stream", "1000", path], timeout=5)
    events = [json.loads(line) for line in output.splitlines()]
    latest = {}
    index = 0
    count = 0
    for tick in range(4, 1001, 4):
        while index < len(events) and events[index]["receipt_ms"] <= tick:
            event = events[index]["event"]
            latest[event["sensor"]] = event
            index += 1
            count += int(event["sensor"] != "imu")
        c, p, d, g = [latest.get(k, {}) for k in ("mag", "baro", "range", "gnss")]
        fix = g.get("fix")
        expected = [tick, c.get("sample_ms", 0), p.get("sample_ms", 0), d.get("sample_ms", 0),
                    int(d.get("distance_m") is not None), g.get("sample_ms", 0), int(fix is not None),
                    g.get("satellites", 0), c.get("field_ut", [0])[0], p.get("pressure_pa", 0),
                    d.get("distance_m") or 0, fix["position_enu_m"][0] if fix else 0]
        require(all(math.isclose(a, b, abs_tol=1e-7, rel_tol=2e-7)
                    for a, b in zip(expected, received[tick//4-1], strict=True)), f"Mismatch at {tick} ms")
    require(len(received) == 250 and received[74][6] == 1 and received[124][6] == 0
            and received[199][6] == 1, "Missing loss and recovery transitions")
    print(f"250 IMU samples, {count} auxiliary events, GNSS loss and recovery verified")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        binary = folder / "host_aux"
        path = folder / "model.json"
        data = model(dict(ground=dict(friction=.65, restitution=.05), obstacles=[]), [2., 1., 1.], "reference", 42)
        data["gnssOutageMs"] = [200, 400, 700]
        path.write_text(json.dumps(data))
        subprocess.run([os.environ.get("CC", "cc"), "-std=c99", "-Wall", "-Wextra", "-Werror", SOURCE / "host_aux.c",
                        "-o", binary], check=True)
        verify(path, replay(path, binary))
        for error in ("missing", "duplicate", "crc"):
            replay(path, binary, error)
        print("Missing, duplicated and corrupt compass packets rejected")

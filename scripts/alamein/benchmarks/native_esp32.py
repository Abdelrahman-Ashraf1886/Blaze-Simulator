"""T06.8 style, emulated: the ESP-IDF image runs on Espressif's QEMU ESP32 and talks to Blaze.

This shows that the Xtensa binary executes and answers the v1 frames like the host build. It
says nothing about board timing, the physical UART or silicon. See firmware/README.md."""
import argparse
import json
from pathlib import Path
import re
import socket
import struct
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from native_controller import FIRMWARE, STARTS, build, ramp_model, score  # noqa: E402
from native_flight import engine, percentiles, seal, vehicle_model  # noqa: E402
from phase6 import BINARY  # noqa: E402

# Frozen before the first run: same number of frames, same type, tick and state in each, and
# every channel within this of the host build. Bit-identical frames are counted separately.
CHANNEL_TOLERANCE = 1e-4
SERIAL_TRIALS = 3


def resealed(frame, mode):
    """Change only the handshake mode byte (offset 40) and its checksum. I and M pass untouched."""
    head = struct.unpack("<2sBcQI6fHH", frame)
    return seal(head[2], head[3], head[4], head[5:11], mode)


class Board:
    """QEMU with the bench link on a TCP socket or a pseudo terminal.

    The ESP-IDF image uses UART1 and logs to UART0. The Arduino sketch uses UART0 itself."""
    def __init__(self, qemu, image, work, serial, sketch=False):
        self.sketch = sketch
        flash = work / "flash.bin"
        flash.write_bytes(image.read_bytes())  # QEMU writes to its flash file
        self.boot = work / "uart0.log"
        self.boot.write_bytes(b"")
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        link = "pty" if serial else f"tcp:127.0.0.1:{self.port},server=on,wait=off,nodelay=on"
        self.log = (work / "qemu.log").open("w+")
        self.child = subprocess.Popen(
            [str(qemu), "-machine", "esp32", "-display", "none", "-monitor", "none",
             "-drive", f"file={flash},if=mtd,format=raw",
             *([] if sketch else ["-serial", f"file:{self.boot}"]), "-serial", link],
            stdout=self.log, stderr=subprocess.STDOUT)

    def connect(self):
        """Open the TCP link. On UART0 the boot messages share the wire, so drain them first."""
        deadline = time.monotonic() + 30
        while True:
            try:
                uart = socket.create_connection(("127.0.0.1", self.port), timeout=2)
                break
            except OSError:
                if time.monotonic() > deadline:
                    raise
                time.sleep(.01)
        if self.sketch:
            try:
                while uart.recv(4096):
                    pass
            except TimeoutError:
                pass
            uart.settimeout(5)
        return uart

    def __enter__(self):
        if self.sketch:
            return self
        deadline = time.monotonic() + 30
        while b"Calling app_main" not in self.boot.read_bytes():
            if self.child.poll() is not None or time.monotonic() > deadline:
                self.log.seek(0)
                raise RuntimeError("emulated board did not boot: " + self.log.read())
            time.sleep(.05)
        time.sleep(.3)  # the UART driver install follows app_main
        return self

    def pty(self):
        self.log.seek(0)
        return re.search(r"redirected to (\S+) \(label serial1\)", self.log.read()).group(1)

    def __exit__(self, *exc):
        self.child.kill()
        self.child.wait()
        self.log.close()


def lockstep(qemu, image, model, work, sketch=False):
    """Engine in lockstep over TCP, emulated UART1 as the controller."""
    path, trace = work / "model.json", work / "truth.ndjson"
    path.write_text(json.dumps(model))
    requests, replies, latency = [], [], []
    with Board(qemu, image, work, serial=False, sketch=sketch) as board, board.connect() as uart, \
            uart.makefile("rb") as answer, engine(path, trace) as (link, src, sim, log):
        while True:
            request = src.read(44)
            if len(request) != 44:
                break
            hello = request[3:4] == b"H"
            start = time.monotonic()
            uart.sendall(resealed(request, 1) if hello else request)
            reply = answer.read(44)
            if len(reply) != 44:
                raise RuntimeError("no reply from the emulated board")
            if hello:
                reply = resealed(reply, 0x80)
            else:
                latency.append((time.monotonic() - start) * 1e6)
            requests.append(request)
            replies.append(reply)
            link.sendall(reply)
            if reply[3:4] == b"M" and reply[40] == 2:
                break
        code = sim.wait(timeout=5)
        log.seek(0)
        if code:
            raise RuntimeError(log.read().decode())
    rows = [json.loads(line) for line in trace.read_text().splitlines()]
    return rows, requests, replies, latency


def replay_host(program, requests):
    child = subprocess.run([str(program)], input=b"".join(requests), stdout=subprocess.PIPE, timeout=20)
    if child.returncode:
        raise RuntimeError(f"host build rejected the recorded stream: {child.returncode}")
    return [child.stdout[i:i + 44] for i in range(0, len(child.stdout), 44)]


def compare(board, host):
    worst, identical, structure = 0., 0, len(board) == len(host)
    for a, b in zip(board, host):
        identical += a == b
        structure &= a[:16] == b[:16] and a[40:42] == b[40:42]
        worst = max(worst, max(abs(x - y) for x, y in zip(struct.unpack("<6f", a[16:40]),
                                                        struct.unpack("<6f", b[16:40]))))
    return dict(frames=len(board), hostFrames=len(host), bitIdentical=identical,
                maxChannelDifference=worst, sameOrderTickState=structure,
                **{"pass": structure and worst <= CHANNEL_TOLERANCE})


def strict_serial(qemu, image, model, work):
    """The unchanged engine serial bench, 4 ms deadline and all. Returns what it printed."""
    path = work / "model.json"
    path.write_text(json.dumps(model))
    with Board(qemu, image, work, serial=True) as board:
        run = subprocess.run([BINARY, "--autopilot", "custom-hitl", board.pty(), path, "--isolated-bench"],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60, text=True)
    return dict(exitCode=run.returncode, message=run.stderr.strip().splitlines()[-1])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--qemu", type=Path, required=True, help="Espressif qemu-system-xtensa")
    parser.add_argument("--probe", type=Path, required=True, help="merged 2 MB flash image, default build")
    parser.add_argument("--example", type=Path, required=True, help="same with BLAZE_EXAMPLE_CONTROLLER=1")
    parser.add_argument("--sketch", type=Path, help="merged image of BlazeBench.ino built as an arduino-esp32 component")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    report = dict(target="ESP32 emulated by QEMU, not hardware", channelTolerance=CHANNEL_TOLERANCE)
    with tempfile.TemporaryDirectory() as temporary:
        work = Path(temporary)
        probe_host = work / "probe-host"
        subprocess.run(["c++", "-std=c++11", "-O2", str(FIRMWARE / "host.cpp"), "-o", str(probe_host)], check=True)
        cases = [("probe", args.probe, probe_host, vehicle_model())]
        cases += [(f"example-{name}", args.example, build(work, "c99"), ramp_model(axis))
                  for name, axis in STARTS.items()]
        if args.sketch:
            cases.append(("arduino-sketch", args.sketch, probe_host, vehicle_model()))
        for name, image, host, model in cases:
            rows, requests, replies, latency = lockstep(args.qemu, image, model, work, name == "arduino-sketch")
            result = compare(replies, replay_host(host, requests))
            result["emulatedRoundTripUs"] = percentiles(latency)
            if name.startswith("example"):
                result["flight"] = score(rows)
                result["pass"] = result["pass"] and result["flight"]["pass"]
            report[name] = result
            if name in ("probe", "example-roll"):  # request, reply pairs as exchanged with the engine
                (args.out / f"{name}.frames").write_bytes(b"".join(a + b for a, b in zip(requests, replies)))
        report["strictSerial"] = [strict_serial(args.qemu, args.probe, vehicle_model(), work)
                                  for _ in range(SERIAL_TRIALS)]
    report["pass"] = all(v["pass"] for v in report.values() if isinstance(v, dict))
    (args.out / "metrics.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=1))
    return 0 if report["pass"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

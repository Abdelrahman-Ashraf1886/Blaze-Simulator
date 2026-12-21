"""Run the P06 custom-controller contract without external boards or firmware downloads."""
import argparse
import binascii
import csv
import json
import math
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager

from p02 import BLUE, INK, MUTED, TEAL, plt
from phase5 import ENGINE, EXE, ROOT, campus, model, require

SOURCE = ROOT / "scripts/alamein/firmware"
FRAME = struct.Struct("<2sBBQI6fHH")
BINARY = ENGINE / "target/app" / EXE


def build(work, name):
    target = work / name
    subprocess.run([os.environ.get("CXX", "c++"), "-std=c++11", "-O2", "-Wall", "-Wextra", "-Werror",
                    SOURCE / f"{name}.cpp", "-o", target], check=True)
    return target


def check(packet, kind):
    data = FRAME.unpack(packet)
    require(data[:3] == (b"BZ", 1, ord(kind)), "Wrong message kind")
    require(data[-1] == binascii.crc_hqx(packet[:-2], 0xffff), "CRC mismatch")
    return data


def modify(packet, index, value):
    fields = list(FRAME.unpack(packet))
    fields[index] = value
    body = FRAME.pack(*fields)[:-2]
    return body + struct.pack("<H", binascii.crc_hqx(body, 0xffff))


def owned(child, protocol, port):
    """Do not send a bench command to an existing listener or a detached proxy."""
    require(child.poll() is None, "Firmware exited")
    root = Path("/proc") / str(child.pid)
    fds = {p.readlink().as_posix() for p in (root / "fd").iterdir() if p.is_symlink()}
    found = []
    for suffix in ("", "6"):
        table = root / "net" / (protocol + suffix)
        if not table.exists():
            continue
        for row in table.read_text().splitlines()[1:]:
            fields = row.split()
            if int(fields[1].split(":")[1], 16) == port and fields[3] == ("0A" if protocol == "tcp" else "07"):
                found.append("socket:[" + fields[9] + "]")
    require(len(found) == 1 and found[0] in fds, f"Expected a private SITL listener on {port}")


@contextmanager
def process(cmd, **opts):
    child = subprocess.Popen(cmd, **opts)
    try:
        yield child
    finally:
        if child.poll() is None:
            child.kill()
        child.wait(timeout=3)
        for pipe in (child.stdin, child.stdout, child.stderr):
            if pipe:
                pipe.close()


@contextmanager
def simulator(path, *extra):
    with tempfile.TemporaryFile() as log:
        with process([BINARY, "--autopilot", "custom-sitl", "127.0.0.1:0", path, *extra], stderr=log) as child:
            deadline = time.monotonic() + 8
            while True:
                log.seek(0)
                text = log.read().decode()
                if "Waiting for custom SITL at 127.0.0.1:" in text and text.endswith("\n"):
                    break
                require(child.poll() is None and time.monotonic() < deadline, text or "SITL start timeout")
                time.sleep(.01)
            port = int(text.strip().split(":")[-1])
            with socket.create_connection(("127.0.0.1", port), timeout=4) as link:
                with link.makefile("rb") as src:
                    yield link, src, child, log


def transfer(path, client, fault=None):
    rows = []
    with simulator(path) as (link, src, engine, log), process(
            [client], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as controller:
        for tick in range(0, 201, 4):
            request = src.read(FRAME.size)
            sample = check(request, "I" if tick else "H")
            require(sample[4] == tick and sample[-2] == 0, "Bad clock or mode")
            controller.stdin.write(request)
            controller.stdin.flush()
            reply = controller.stdout.read(FRAME.size)
            motors = check(reply, "M" if tick else "R")
            require(motors[3:5] == sample[3:5], "Wrong session or time")
            if not tick and fault == "ready":
                link.sendall(modify(reply, -2, 0))
                break
            if tick == 8 and fault:
                if fault == "partial":
                    link.sendall(reply[:7])
                elif fault == "stale":
                    link.sendall(modify(reply, 4, 4))
                elif fault == "session":
                    link.sendall(modify(reply, 3, sample[3] ^ 1))
                elif fault == "crc":
                    link.sendall(reply[:-1] + bytes([reply[-1] ^ 1]))
                elif fault == "disconnect":
                    link.shutdown(socket.SHUT_WR)
                else:
                    raise ValueError(fault)
                break
            if tick:
                expected = 0 if tick == 4 else 2 if tick == 200 else 1
                require(motors[-2] == expected, "Virtual arming or release sequence")
                demand = max(0., min(.5, .34 - .015 * sample[7])) if expected == 1 else 0.
                require(all(math.isclose(v, demand, abs_tol=1e-6) for v in motors[5:9]), "Controller response")
                rows.append((tick, *sample[5:11], motors[-2], *motors[5:9]))
            link.sendall(reply)
        code = engine.wait(timeout=5)
        log.seek(0)
        message = log.read().decode()
        if fault:
            require(code != 0 and "Autopilot simulation:" in message, message)
            return
        require(code == 0 and controller.wait(timeout=2) == 0 and "stopped at 200 ms" in message, message)
    require(len(rows) == 50 and all(math.isfinite(x) for r in rows for x in r), "Incomplete response")
    return rows


def serial_test(path, work, *extra):
    """Use only a new PTY pair. Do not discover or open any physical serial port."""
    import pty
    import tty

    stub = build(work, "serial_stub")
    master, slave = pty.openpty()
    try:
        tty.setraw(slave)
        with process([stub], stdin=master, stdout=master) as client:
            proc = subprocess.run([BINARY, "--autopilot", "custom-hitl", os.ttyname(slave), path,
                                   "--isolated-bench", *extra], capture_output=True, text=True, timeout=10)
            require(proc.returncode == 0 and "stopped at 200 ms" in proc.stderr, proc.stderr)
            require(client.wait(timeout=1) == 0, "Unexpected sketch exit")
            print("Linux PTY only.", proc.stderr.strip())
    finally:
        os.close(master)
        os.close(slave)


def plot(out, rows, idle_z):
    t = [r[0] for r in rows]
    fig, axes = plt.subplots(2, 1, figsize=(10.8, 6.8))
    fig.subplots_adjust(left=.11, right=.95, top=.77, bottom=.17, hspace=.5)
    fig.text(.07, .92, "BLAZE    /    P06     •     CUSTOM FIRMWARE", weight="bold", color=MUTED, size=10)
    fig.text(.95, .92, "SITL    /    250 Hz", weight="bold", ha="right", color=TEAL, size=11)
    fig.text(.07, .84, "One controller, four virtual motors", weight="bold", color=INK, size=21)
    for ax, title in zip(axes, ("Normalized command per motor", "IMU specific force on body z (m/s²)"), strict=True):
        ax.spines[:].set_visible(False)
        ax.set_title(title, loc="left", color=INK, weight="bold", size=12, pad=10)
        ax.tick_params(colors=MUTED, length=0, pad=6)
        ax.set_xlim(0, 202)
        ax.set_xticks(range(0, 201, 20))
        ax.grid(axis="y", color="#dfe8ed")
    axes[0].step(t, [r[8] for r in rows], where="post", color=BLUE, lw=2.3)
    axes[0].set_ylim(-.025, .4)
    axes[0].text(113, .32, "All four commands coincide", size=10, color=BLUE)
    axes[1].plot(t, [r[3] for r in rows], color=TEAL, label="Controller connected", lw=2.5)
    axes[1].plot(t, [idle_z[v] for v in t], color=MUTED, label="Idle reference", ls="--", lw=2)
    axes[1].legend(frameon=False, loc="center right", fontsize=10)
    axes[1].set_ylim(-.3, 6)
    axes[1].set_xlabel("Simulation time (ms)", color=MUTED)
    fig.text(.07, .045, "Ideal IMU   •   V8 courtyard   •   Commands apply to the next 4 ms. The final zero ends the probe.", color=MUTED)
    fig.savefig(out / "P06-custom.png", facecolor="white", dpi=145)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT.parent / "firmware-run")
    parser.add_argument("--pty", action="store_true", help="Also test the serial path on an unloaded Linux host")
    args = parser.parse_args()
    if args.pty and sys.platform != "linux":
        parser.error("The pseudoterminal test is Linux only")
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        controller = build(work, "host")
        path = work / "model.json"
        data = model(campus(), [437.76407, 99.96612, 1.79], "ideal", 42)
        path.write_text(json.dumps(data), encoding="utf8")
        for mode, endpoint, error in [("custom-hitl", "unused", "--isolated-bench"),
                                      ("custom-sitl", "0.0.0.0:4570", "loopback")]:
            proc = subprocess.run([BINARY, "--autopilot", mode, endpoint, path],
                                  capture_output=True, text=True, timeout=5)
            require(proc.returncode != 0 and error in proc.stderr, "Unexpected endpoint acceptance")
        if args.pty:
            serial_test(path, work)
            serial_test(path, work, "--aux-sensors")
        for fault in ("ready", "stale", "session", "crc", "disconnect", "partial"):
            transfer(path, controller, fault)
        rows = transfer(path, controller)
        require(rows == transfer(path, controller), "Fresh-session replay changed the measurements")
        idle = subprocess.check_output([BINARY, "--autopilot", "sensor-stream", "200", path],
                                       text=True, timeout=5)
        control = [json.loads(line)["event"] for line in idle.splitlines()]
        idle_z = {e["sample_ms"]: e["accel_mps2"][2] for e in control if e["sensor"] == "imu"}
        delta = [r[3] - idle_z[r[0]] for r in rows]
        require(max(map(abs, delta[:2])) < 1e-6 and max(delta[2:]) > .1, "No virtual actuator effect")
        args.out.mkdir(parents=True, exist_ok=True)
        with (args.out / "P06-custom.csv").open("w", encoding="utf8", newline="") as fp:
            writer = csv.writer(fp, lineterminator="\n")
            writer.writerow("sample_ms ax_mps2 ay_mps2 az_mps2 wx_radps wy_radps wz_radps state ch1 ch2 ch3 ch4 idle_az_mps2".split())
            for row in rows:
                writer.writerow((*row, idle_z[row[0]]))
        plot(args.out, rows, idle_z)
        print(f"50 samples matched on replay, 6 link failures and 2 endpoint guards checked. Peak delta {max(delta):.4f} m/s^2")


if __name__ == "__main__":
    main()

"""Exercise the staged local PX4 transport with controlled faults and no firmware."""
import json
from pathlib import Path
import socket
import subprocess
import tempfile
import time

from pymavlink.dialects.v20 import common

from phase6 import BINARY, model, process, require


def session(path, trace):
    with process([BINARY, "--autopilot", "px4-sitl", "127.0.0.1:0", path,
                  *(["--emit-trace"] if trace else [])], stdout=subprocess.PIPE,
                 stderr=subprocess.PIPE) as child:
        ready = child.stderr.readline().decode()
        require("Waiting for PX4 SITL at 127.0.0.1:" in ready, ready)
        with socket.create_connection(("127.0.0.1", int(ready.rsplit(":", 1)[1])), timeout=3) as sock, \
                sock.makefile("wb", buffering=0) as sink:
            mav = common.MAVLink(sink, srcSystem=1, srcComponent=1)
            samples = []

            def imu():
                while True:
                    for packet in mav.parse_buffer(sock.recv(4096)) or []:
                        require(packet.get_type() in {"HIL_SENSOR", "HIL_GPS", "DISTANCE_SENSOR"},
                                "Unexpected truth or non-sensor input")
                        if packet.get_type() == "HIL_SENSOR":
                            samples.append((packet.time_usec, packet.xacc, packet.yacc, packet.zacc))
                            return packet.time_usec

            require(imu() == 4000, "Session did not start at a fresh step")
            mav.heartbeat_send(2, common.MAV_AUTOPILOT_PX4, 0, 0, 3)
            for tick in range(1, 61):
                mav.hil_actuator_controls_send(tick * 4000, [0.] * 16, 0, 1)
                require(imu() == (tick+1)*4000, "Repeated or skipped step")
            # Duplicate, old and wrong-source controls must leave the plant waiting.
            for system, stamp in [(1, 240000), (1, 236000), (2, 244000)]:
                mav.srcSystem = system
                mav.hil_actuator_controls_send(stamp, [1.] * 16, 128, 1)
            mav.srcSystem = 1
            sock.settimeout(.10)
            try:
                while True:
                    data = sock.recv(4096)
                    require(data, "Unexpected early close")
                    for packet in mav.parse_buffer(data) or []:
                        require(packet.get_type() in {"HIL_GPS", "DISTANCE_SENSOR"}, "Invalid command advanced time")
            except TimeoutError:
                pass
            sock.settimeout(3)
            mav.hil_actuator_controls_send(244000, [1.] * 16, 0, 1)
            require(imu() == 248000, "Delayed command was not accepted")
            start = time.monotonic()
            out, err = child.communicate(timeout=4)
            duration = time.monotonic() - start
            require(1.8 < duration < 3.5 and child.returncode and b"actuator stream timed out" in err,
                    "Expected two-second watchdog")
            if trace:
                require(all(row["motors"] == [0.]*4 for row in map(json.loads, out.splitlines())), "Disarmed thrust")
            return samples


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "quad.json"
        path.write_text(json.dumps(model(dict(ground=dict(friction=.65, restitution=.05), obstacles=[]),
                                        [0., 0., .02], "reference", 42)))
        require(session(path, True) == session(path, False), "Observer changed samples")
        print("Two fresh sessions, 62 IMUs each. Replays, foreign source, delay, disarm, timeout and trace isolation passed.")

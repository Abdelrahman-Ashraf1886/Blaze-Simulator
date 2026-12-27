"""Plays the ground station against a running ArduCopter SITL. One JSON line per step; reads the next command on stdin."""
import json
import sys
import time
from pymavlink import mavutil

m = mavutil.mavlink_connection("tcp:127.0.0.1:5760", source_system=255, autoreconnect=False)
texts = []
last_beat = 0


def pump(kind=None, accept=lambda _: True, seconds=30, repeat=None, every=1.0):
    global last_beat
    until, again = time.monotonic() + seconds, 0
    while time.monotonic() < until:
        now = time.monotonic()
        if now - last_beat >= 1:
            m.mav.heartbeat_send(6, 8, 0, 0, 0)
            last_beat = now
        if repeat and now >= again:
            repeat()
            again = now + every
        msg = m.recv_match(blocking=True, timeout=.2)
        if msg is None or (msg.get_srcSystem() != 1 and msg.get_type() != "STATUSTEXT"):
            continue
        if msg.get_type() == "STATUSTEXT":
            texts.append(msg.text)
        if msg.get_type() == kind and accept(msg):
            return msg
    return None


def get(name):
    ask = lambda: m.mav.param_request_read_send(1, 1, name.encode(), -1)
    msg = pump("PARAM_VALUE", lambda p: p.param_id == name, 10, ask)
    return None if msg is None else round(msg.param_value, 6)


def put(name, value):
    pump("PARAM_VALUE", lambda p: p.param_id == name and abs(p.param_value - value) < 1e-6, 10,
         lambda: m.mav.param_set_send(1, 1, name.encode(), value, 9))


def mode(number, seconds=10):
    ask = lambda: m.mav.command_long_send(1, 1, 176, 0, 1, number, 0, 0, 0, 0, 0)
    return pump("HEARTBEAT", lambda h: h.type == 2 and h.custom_mode == number, seconds, ask) is not None


def arm(seconds=40):
    ask = lambda: m.mav.command_long_send(1, 1, 400, 0, 1, 0, 0, 0, 0, 0, 0)
    return pump("HEARTBEAT", lambda h: h.type == 2 and h.base_mode & 128, seconds, ask, 2) is not None


def position(seconds=10, accept=lambda _: True):
    m.mav.request_data_stream_send(1, 1, 0, 5, 1)
    p = pump("GLOBAL_POSITION_INT", accept, seconds)
    return None if p is None else dict(lat=p.lat / 1e7, lon=p.lon / 1e7, alt=p.alt / 1e3, up=p.relative_alt / 1e3)


def upload(items):
    m.mav.mission_count_send(1, 1, len(items), 0)
    while True:
        msg = m.recv_match(type=["MISSION_REQUEST", "MISSION_REQUEST_INT", "MISSION_ACK"], blocking=True, timeout=8)
        if msg is None:
            raise RuntimeError("mission upload stalled")
        if msg.get_type() == "MISSION_ACK":
            return msg.type
        command, x, y, z = items[msg.seq]
        m.mav.mission_item_int_send(1, 1, msg.seq, 3, command, 0, 1, 0, 0, 0, 0, x, y, z, 0)


def count():
    msg = pump("MISSION_COUNT", lambda c: c.mission_type == 0, 10, lambda: m.mav.mission_request_list_send(1, 1, 0))
    return None if msg is None else msg.count


def run(c):
    kind = c["do"]
    if kind == "get": return get(c["name"])
    if kind == "put": put(c["name"], c["value"]); return get(c["name"])
    if kind == "position": return position(c.get("seconds", 10), lambda p: p.lat != 0)
    if kind == "ready":
        return pump("EKF_STATUS_REPORT", lambda e: e.flags & 16 and e.flags & 8, c["seconds"],
                    lambda: m.mav.request_data_stream_send(1, 1, 0, 5, 1), 5) is not None
    if kind == "upload": return upload(c["items"])
    if kind == "count": return count()
    if kind == "mode": return mode(c["mode"], c.get("seconds", 10))
    if kind == "arm": return arm(c.get("seconds", 40))
    if kind == "takeoff":
        m.mav.command_long_send(1, 1, 22, 0, 0, 0, 0, 0, 0, 0, c["height"])
        return position(30, lambda p: p.relative_alt / 1e3 > c["height"] - 1)
    if kind == "wait-mode":
        h = pump("HEARTBEAT", lambda h: h.type == 2 and h.custom_mode in c["modes"], c["seconds"])
        return None if h is None else h.custom_mode
    if kind == "wait-text":
        if not any(c["text"] in t for t in texts):
            pump("STATUSTEXT", lambda t: c["text"] in t.text, c["seconds"])
        return any(c["text"] in t for t in texts)
    if kind == "beat":
        h = pump("HEARTBEAT", lambda h: h.type == 2, 5)
        return None if h is None else dict(mode=h.custom_mode, armed=bool(h.base_mode & 128))
    if kind == "texts": return texts
    raise ValueError(kind)


if pump("HEARTBEAT", lambda h: h.type == 2, 20) is None:
    raise SystemExit("no heartbeat")
print(json.dumps("ready"), flush=True)
for line in sys.stdin:
    print(json.dumps(run(json.loads(line))), flush=True)

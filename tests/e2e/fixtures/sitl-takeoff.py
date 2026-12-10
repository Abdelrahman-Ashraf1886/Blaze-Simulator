from pymavlink import mavutil
import time
m = mavutil.mavlink_connection("tcp:127.0.0.1:5760", source_system=255)
def wait(kind, predicate, seconds):
    until = time.monotonic() + seconds
    next_heartbeat = 0
    while time.monotonic()<until:
        if time.monotonic() >= next_heartbeat:
            m.mav.heartbeat_send(6, 8, 0, 0, 0)
            next_heartbeat = time.monotonic() + 1
        msg=m.recv_match(type=list({kind, 'STATUSTEXT', 'COMMAND_ACK'}),blocking=True,timeout=1)
        if msg and msg.get_type() in ('STATUSTEXT','COMMAND_ACK'):
            print(msg, flush=True)
        if msg and msg.get_type()==kind and predicate(msg):
            return
    raise RuntimeError(kind)
wait('HEARTBEAT',lambda h:h.type==2,20)
m.set_mode('GUIDED')
wait('HEARTBEAT',lambda h:h.custom_mode==4,45)
for _ in range(20):
    m.arducopter_arm()
    try:
        wait('HEARTBEAT',lambda h:h.base_mode&128,4)
        break
    except RuntimeError:
        pass
else:
    raise RuntimeError('arm')
m.mav.command_long_send(m.target_system,m.target_component,22,0,0,0,0,0,0,0,4)
wait('COMMAND_ACK', lambda ack: ack.command == 22 and ack.result == 0, 10)

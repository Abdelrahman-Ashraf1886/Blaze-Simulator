"""Exercise Blaze's live session with a deterministic simulated command outage.

The timeout is a test-harness policy. The sidecar receives a setpoint every
step. No hardware, network, wall clock or external autopilot is involved.
"""
import argparse
import csv
import json
import math
import os
from pathlib import Path
import subprocess
import sys

from baseline import check, environment, identity
from capture_pair import encode

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / 'scripts/release/fixtures/self-check.json'
DT = 0.001
TX = 20                     # 50 Hz command source, ticks per packet
LOSS, RECOVERY = 13500, 14500
TIMEOUT = 200
LAND, END = 17500, 27500
SEED = 721
HOLD = {'command': {'type': 'hold'}}
FIELDS = ('state.com.x', 'state.com.y', 'state.com.z', 'state.velocity.z',
          'sensor.gps.position.z', 'sensor.barometer.pressure',
          'sensor.gps.acquiredStep', 'sensor.gps.deliveredStep',
          'sensor.barometer.acquiredStep', 'sensor.barometer.deliveredStep')


def start():
    surface = dict(friction=0.5, restitution=0)
    walls = []
    for axis in (0, 1):
        for sign in (-1, 1):
            center, half = [0, 0, 2], [5.1, 5.1, 2]
            center[axis], half[axis] = sign * 5.05, 0.05
            walls.append(dict(surface, type='box', id=f'wall-{len(walls)}',
                              center=center, halfExtents=half, quaternion=[0, 0, 0, 1]))
    return dict(type='flight.session.start', controller=dict(mode='position'),
                environment=dict(ground=surface, obstacles=walls),
                startPositionM=[0, 0, 0.02], airDensityKgM3=1.225,
                cutoff=dict(type='chargeMah', value=1000), sampleEverySteps=10, includeSensorTiming=True,
                sensors=dict(seed=SEED, gyro=None, accelerometer=None,
                             barometer=dict(referenceAltitudeM=0, referenceTemperatureK=None,
                                            sigmaPa=0.3, biasPa=None, periodSteps=40, delaySteps=16),
                             gps=dict(positionSigmaHorizontalM=None, positionSigmaVerticalM=None,
                                      velocitySigmaMps=None, periodSteps=200, delaySteps=70)))


def packet(tick):
    if LOSS <= tick < RECOVERY:
        return None
    if tick < 1000 or tick >= LAND:
        return {'command': {'type': 'land'}}
    if tick < 12000:
        return {'command': {'type': 'takeoff', 'altitudeM': 1.5}}
    if 13000 <= tick < LOSS:
        return dict(mode='position', sticks=dict(forward=0, right=0, yawRight=0, throttle=0.5))
    return HOLD


def profile(timeout):
    """Resolve each 20 ms slot, independent of sidecar batching."""
    last, received = None, None
    for tick in range(0, END, TX):
        incoming = packet(tick)
        if incoming is not None:
            last, received = incoming, tick
        check(last is not None, 'Missing first command')
        expired = timeout is not None and tick - received >= timeout
        yield tick, received, HOLD if expired else last


def session(timeout, max_steps):
    check(1 <= max_steps <= 100, 'Invalid batch size')
    yield start()
    slots = list(profile(timeout))
    # Merge adjacent equal commands, then split them at simulated display
    # boundaries. Never run a step past a change of setpoint.
    begin = 0
    for tick, _, cmd in slots[1:] + [(END, None, None)]:
        held = slots[begin // TX][2]
        if held == cmd:
            continue
        while begin < tick:
            count = min(tick - begin, max_steps - begin % max_steps)
            yield dict(type='flight.session.step', steps=count, setpoint=held)
            begin += count
    yield dict(type='flight.session.end')


def run(binary, commands, out):
    wire = b''.join(encode(dict(c, id=i)) for i, c in enumerate(commands, 1))
    (out / 'requests.ndjson').write_bytes(wire)
    process = subprocess.run([str(binary.resolve())], input=wire, capture_output=True,
                             check=True, timeout=120)
    replies = process.stdout.splitlines()
    check(len(replies) == len(commands), 'Incomplete response stream')
    for i, line in enumerate(replies, 1):
        msg = json.loads(line)
        check(msg.get('id') == i and msg.get('ok') is True,
              f"Request {i} failed: {msg.get('error')}")
        yield msg['result']


def read_session(commands, replies):
    initial = next(replies)
    check(initial['dtS'] == DT and initial['diagnostic']['state']['steps'] == 0,
          'Session did not reset at 1 kHz')
    names = initial['channels']
    indices = [names.index(field) for field in FIELDS]
    rows, snapshots = [], {}
    tick = 0

    def append(samples):
        check(len(samples['steps']) == len(samples['rows']), 'Invalid telemetry length')
        for step, values in zip(samples['steps'], samples['rows']):
            check(step == len(rows) * 10 and step <= tick, f'Bad sample tick {step}')
            check(len(values) == len(names), 'Truncated telemetry')
            rows.append((step, *(values[i] for i in indices)))

    append(initial['samples'])
    for command in commands[1:-1]:
        r = next(replies)
        tick += command['steps']
        check(r['endReason'] is None and r['stepsRun'] == command['steps']
              and r['diagnostic']['state']['steps'] == tick, f'Early stop at {tick}')
        check(r['contactsDropped'] == 0 and all(c['with'] == 'ground' for c in r['contacts']),
              f'Unexpected or dropped contact at {tick}')
        append(r['samples'])
        snapshots[tick] = r['diagnostic']['flightLoop']
    check(next(replies)['ended'] is True and rows[-1][0] == END, 'Incomplete session')
    return rows, snapshots, r['stateHash']


def expected_timing(tick, period, delay):
    """Last reading delivered by this tick, from a source starting on tick 1."""
    if tick <= delay:
        return None, None
    acquired = 1 + (tick - delay - 1) // period * period
    return acquired, acquired + delay


def validate(rows, snapshots):
    check(len(rows) == END // 10 + 1, 'Incomplete trace')
    for t, x, y, z, vz, gps, baro, ga, gd, ba, bd in rows:
        check((ga, gd) == expected_timing(t, 200, 70), f'GPS timestamp mismatch at {t}')
        check((ba, bd) == expected_timing(t, 40, 16), f'Barometer timestamp mismatch at {t}')
        check(math.hypot(x, y) < 0.10 and 0.018 <= z <= 3.0 and abs(vz) < 2,
              f'Outside reference envelope at {t}')
        # First acquisition follows physics tick 1. Delivery is observed
        # only on this experiment's 10-tick recording grid.
        check((gps is None if t < 71 else math.isfinite(gps)) and
              (baro is None if t < 17 else math.isfinite(baro)), f'Sensor readiness at {t}')
        if t <= 1000 or t >= END - 1000:
            check(abs(z - 0.02) < 0.001 and abs(vz) < 0.01, f'Not at rest at {t}')
        if 12000 <= t <= 13000:
            check(abs(z - 1.52) < 0.03, f'Hover error at {t}')
    for t in (13000, LAND):
        loop = snapshots[t]
        check(loop['autoMode'] == 'hold' and not loop['landState']['landed']
              and abs(rows[t // 10][4]) < 0.05, f'Unstable hold at {t}')
    loop = snapshots[END]
    check(loop['commandFinished'] and loop['autoMode'] == 'land' and
          loop['landState']['landed'] and loop['landState']['groundContact'],
          'Landing was not confirmed')
    return dict(gps_samples=len({r[7] for r in rows if r[7] is not None}),
                barometer_samples=len({r[9] for r in rows if r[9] is not None}),
                gap_peak_m=max(row[3] for row in rows if LOSS <= row[0] <= RECOVERY + 1000),
                recovery_height_m=rows[LAND // 10][3], final_height_m=rows[-1][3])


def experiment(binary, out):
    fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
    out.mkdir(parents=True, exist_ok=False)
    # Reset in one process. Compare two different step schedules per policy.
    plans = [(name, session(timeout, size)) for name, timeout in
             [('before', None), ('after', TIMEOUT)] for size in (100, 33)]
    batches = [(name, list(commands)) for name, commands in plans]
    wire = [{'type': 'hello'}, fixture['vehicleLoad']]
    for _, commands in batches:
        wire.extend(commands)
    replies = run(binary, wire + [{'type': 'shutdown'}], out)
    hello, vehicle = next(replies), next(replies)
    check(hello['protocolVersion'] == 2 and hello['engineVersion'] == fixture['engineVersion']
          and vehicle['valid'] and vehicle['motorCount'] == 4, 'Wrong engine or vehicle')
    report = dict(schema='blaze.alamein.command-gap/1', engine=hello, vehicle=vehicle,
                  binary=identity(binary), fixture=identity(FIXTURE), environment=environment(ROOT, {}),
                  runner=identity(Path(__file__)), firmware=None, dt_s=DT, seed=SEED,
                  gap_ticks=[LOSS, RECOVERY], timeout_ticks=TIMEOUT, packet_period_ticks=TX,
                  batch_steps=[100, 33], commands=identity(out / 'requests.ndjson'))
    traces = {}
    for name, commands in batches:
        rows, snapshots, state_hash = read_session(commands, replies)
        metrics = validate(rows, snapshots)
        if name in traces:
            check(traces[name] == rows and report[name]['final_hash'] == state_hash,
                  f'{name} reset or request grouping changed the trace')
        else:
            traces[name] = rows
            with (out / (name + '.csv')).open('w', newline='', encoding='utf-8') as f:
                writer = csv.writer(f)
                writer.writerow(('tick', *FIELDS))
                writer.writerows(rows)
            report[name] = dict(metrics, final_hash=state_hash, samples=len(rows))
    next(replies)  # Shutdown acknowledgment.
    change = next(t for (t, _, cmd), (_, _, other) in zip(profile(None), profile(TIMEOUT))
                  if cmd != other)
    check(traces['before'][:change // 10 + 1] == traces['after'][:change // 10 + 1],
          'Policies diverged before timeout')
    check(report['before']['gap_peak_m'] - report['after']['gap_peak_m'] > 0.2,
          'Negative control did not expose the held climb')
    report['first_changed_input_tick'] = change
    (out / 'report.json').write_text(json.dumps(report, indent=2, allow_nan=False) + '\n',
                                     encoding='utf-8')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, required=True, help='New output directory')
    parser.add_argument('--binary', type=Path, default=ROOT / 'simulation-engine/target/release' /
                        ('drone-engine.exe' if os.name == 'nt' else 'drone-engine'))
    args = parser.parse_args()
    try:
        result = experiment(args.binary, args.out)
        print(json.dumps({k: result[k] for k in ('before', 'after', 'first_changed_input_tick')}))
    except (ValueError, OSError, KeyError, TypeError, IndexError, StopIteration,
            subprocess.SubprocessError) as exc:
        sys.exit(f'Command gap experiment failed: {exc}')

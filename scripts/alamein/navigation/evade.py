"""Short, sensor-only escape trajectories for the declared-pose replay."""
import math
from dataclasses import dataclass

import numpy as np

import motion
import planner

UP = np.array([0., 0., 1.])


@dataclass
class Choice:
    kind: str
    path: planner.Trajectory
    gap: float
    mapped: bool = True


def _transition(pieces, p, v, target, limits):
    """Change velocity along a chord of the speed ball, with zero acceleration at each end."""
    delta = target - v
    speed = np.linalg.norm(delta)
    if speed < 1e-10:
        return p
    ramp, flat = planner._ramp(speed, limits)
    j = limits.jerk * delta / speed
    a = np.zeros(3)
    for dt, jerk in [(ramp, j), (flat, j*0), (ramp, -j)]:
        if dt > 0:
            pieces.append((dt, p, v, a, jerk))
            p = p + v*dt + a*dt**2/2 + jerk*dt**3/6
            v = v + a*dt + jerk*dt**2/2
            a = a + jerk*dt
    return p


def steer(traj, elapsed, limits, velocities, cruise=0.):
    """Release the current ramp, steer immediately through target velocities, then stop."""
    p, v, a, _ = traj.state(elapsed)
    pieces = []
    dt = np.linalg.norm(a) / limits.jerk
    if dt > 1e-10:
        pieces.append((dt, p, v, a, -a/dt))
        p = p + v*dt + a*dt**2/3
        v = v + a*dt/2
    for target in velocities:
        p = _transition(pieces, p, v, target, limits)
        v = target
    if cruise:
        pieces.append((cruise, p, v, v*0, v*0))
        p = p + cruise*v
    end = _transition(pieces, p, v, v*0, limits)
    return planner.Trajectory(pieces, end)


def brake(traj, elapsed, limits):
    _, v, a, _ = traj.state(elapsed)
    # A reversing ramp may have too little speed to unwind its acceleration
    # before crossing zero. Preserve that unavoidable part of the reversal.
    speed = np.linalg.norm(v)
    if (speed > 1e-8 and np.linalg.norm(np.cross(v, a)) < 1e-10 and
            (a @ v >= 0 or speed >= a @ a / (2*limits.jerk))):
        return planner.braking(traj, elapsed, limits)
    return steer(traj, elapsed, limits, [])


def clearance(tracks, now, nav, path, elapsed=0., horizon=motion.STOP_LOOKAHEAD):
    """Rolling conflict check. Keep sampling a stationary endpoint after arrival."""
    times = np.linspace(0., horizon, math.ceil(horizon / motion.STEP) + 1)
    points = np.array([path.position(elapsed + t) for t in times])
    worst = math.inf
    for track in tracks:
        gap = track.gap(points[:, :2], now + times, nav.radius, nav.limits.speed)
        bottom, top = getattr(track, "extent", (-math.inf, math.inf))
        vertical = np.maximum(bottom - points[:, 2], points[:, 2] - top)
        vertical -= nav.half + nav.limits.speed * motion.STEP / 2
        worst = min(worst, float(np.where(vertical > 0, np.maximum(gap, vertical), gap).min()))
    return worst


def heights(tracks, hits, elevations):
    """Bound visible vertical faces. A clipped or missing edge stays unbounded."""
    _, _, origins, points = hits
    for track in tracks:
        near = np.linalg.norm(points[:, :2] - track.center, axis=1) <= track.radius
        if not near.any():
            track.extent = -math.inf, math.inf
            continue
        dz = points[near, 2] - origins[near, 2]
        distance = np.linalg.norm(points[near, :2] - origins[near, :2], axis=1)
        angles = np.arctan2(dz, distance)
        spacing = max(np.diff(sorted(elevations)), default=math.pi)
        pad = motion.UNSEEN + distance.max() * spacing
        bottom = -math.inf if angles.min() <= min(elevations)+1e-6 else points[near, 2].min()-pad
        top = math.inf if angles.max() >= max(elevations)-1e-6 else points[near, 2].max()+pad
        track.extent = bottom, top


def options(nav, traj, elapsed, forward, stop):
    """Generate rest-to-rest and moving choices in deterministic tie order."""
    yield "brake", stop
    lim = nav.limits
    left = np.cross(UP, forward)
    for kind, direction in (("retreat", -forward), ("left", left), ("right", -left),
                            ("climb", UP), ("descend", -UP)):
        for speed in (lim.speed, lim.speed/2):
            yield kind, steer(traj, elapsed, lim, [speed*direction])
        if kind in ("left", "right"):
            # Rise out of a low observation pose while accelerating sideways.
            cruise = .85 if elapsed >= traj.duration else .65
            for sign in (1, -1):
                yield kind, steer(traj, elapsed, lim,
                                  [.43*direction + sign*.20*UP, lim.speed*direction], cruise)
        yield kind, steer(traj, elapsed, lim, [lim.speed*direction], .85)
    for angle in (0, 30, -30, 60, -60, 90, -90):
        theta = math.radians(angle)
        direction = -math.cos(theta)*forward + math.sin(theta)*left
        kind = "retreat" if not angle else "left" if angle > 0 else "right"
        end = stop.end + .18*direction
        leg = planner.profile([stop.end, end], lim)
        yield kind, planner.Trajectory(stop.pieces + leg.pieces, end)


def mapped(nav, path):
    """The planner covers intersample travel. Also test exact altitude extrema."""
    if not nav.unknown_blocked:
        return False
    if nav.z_bounds:
        for dt, p, v, a, j in path.pieces:
            if not nav.z_bounds[0] <= p[2] <= nav.z_bounds[1]:
                return False
            if not (v[2] or a[2] or j[2]):
                continue
            for t in np.roots([j[2]/2, a[2], v[2]]):
                if np.isreal(t) and 0 < t.real < dt:
                    u = t.real
                    z = p[2] + u*(v[2] + u*(a[2]/2 + u*j[2]/6))
                    if not nav.z_bounds[0] <= z <= nav.z_bounds[1]:
                        return False
    return nav.check(path)


class EscapeState:
    def __init__(self):
        self.history = []
        self.invaded = False
        self.side = 0
        self.surveyed = False

    def observe(self, tracks):
        self.invaded = False
        updated = []
        for track in tracks:
            matches = [(math.dist(t.center + (track.time-t.time)*t.velocity, track.center), i)
                       for i, (t, _) in enumerate(self.history)]
            samples = []
            if matches and min(matches)[0] < motion.LINK:
                _, samples = self.history.pop(min(matches)[1])
            if not samples or track.time > samples[-1].time:
                samples = (samples + [track])[-5:]
            updated.append((track, samples))
        self.history = updated

    def threat(self, stop, now, nav, forward):
        # Separate nominal tube entry from the error allowance used to brake.
        threats = []
        for track, samples in self.history:
            delta = track.center + (now-track.time)*track.velocity - stop.end[:2]
            v = track.velocity
            speed = np.linalg.norm(v)
            if speed < 1e-9:
                continue
            t = max(0., -delta @ v / (speed*speed))
            width = nav.radius + track.radius
            miss = np.linalg.norm(delta + t*v)
            if miss >= width:
                continue
            entry = t - math.sqrt(width**2 - miss**2)/speed
            # Allow enough time for the observation move plus a sidestep
            # against longitudinal traffic. A crossing needs just the shift.
            lead = 3. if abs(v @ forward[:2]) > .8*speed else 1.5
            if entry > lead or miss + track.uncertainty*t >= width:
                # A single noisy velocity can swing the predicted passage to
                # either side. Require independent support across recent scans.
                if entry > lead and len(samples) < 3:
                    continue
                if len(samples) >= 3:
                    mean = np.mean([s.velocity for s in samples], axis=0)
                    closest = max(0., -delta @ mean / max(mean @ mean, 1e-9))
                    if np.linalg.norm(delta + closest*mean) >= width:
                        continue
            threats.append((entry, track))
        return min(threats, key=lambda item: item[0], default=(math.inf, None))


def decide(nav, tracks, now, traj, elapsed, forward, mode, new, can_move, state):
    """Recheck stops while braking and interrupt an escape on fresh obstruction."""
    blocked = mode == "evade" and bool(new) and nav.touched(traj, elapsed, new)
    if not tracks and not blocked:
        return None
    stop = brake(traj, elapsed, nav.limits)
    staying = clearance(tracks, now, nav, stop)
    if blocked and not mapped(nav, stop):
        # A mover can enter the current envelope. Do not replace a committed
        # exit with an impossible brake if it only sheds those same overlaps.
        p = traj.position(elapsed)
        overlap = set(planner.overlapped(nav.map.voxel, p, nav.radius+nav.map.voxel/8, nav.half+nav.map.voxel/8))
        if new & overlap and not nav.touched(traj, elapsed, new-overlap):
            state.invaded = True
            return None
    entry, threat = state.threat(stop, now, nav, forward)
    urgent = threat is not None and entry <= 4.5
    if not blocked:
        if mode == "evade" and elapsed < traj.duration:
            if urgent or staying <= 0 or clearance(tracks, now, nav, traj, elapsed) > 0:
                return None
        elif mode == "go":
            later = brake(traj, elapsed+.1, nav.limits)
            if (clearance(tracks, now, nav, traj, elapsed) > 0 and
                    clearance(tracks, now+.1, nav, later) > 0):
                return None
        elif not urgent or not can_move:
            return None
    if can_move and urgent:
        left = np.cross(UP, forward)
        along = threat.velocity @ forward[:2]
        axial = abs(along) > .8*np.linalg.norm(threat.velocity)
        if axial and entry > 1.5 and not state.surveyed:
            # Move the sensor down inside the known tube and look across it.
            # Bias the observation pose away from the intended exit.
            side = -1 if (threat.center-stop.end[:2]) @ left[:2] >= 0 else 1
            target = (.30*forward - .30*UP if along > 0 else
                      -.24*forward - .14*side*left - .32*UP)
            probe = steer(traj, elapsed, nav.limits, [target])
            if mapped(nav, probe):
                state.surveyed = True
                state.side = side
                return Choice("descend", probe, clearance(tracks, now, nav, probe))
        choice = choose(nav, tracks, now, traj, elapsed, forward, side=state.side)
        lateral = (choice.path.end-stop.end) @ left
        if abs(lateral) > .05:
            state.side = np.sign(lateral)
        return choice
    return Choice("brake", stop, staying, mapped(nav, stop))


def choose(nav, tracks, now, traj, elapsed, forward, *, side=0):
    """Prefer certified clearance, then passage separation and direction continuity."""
    stop = brake(traj, elapsed, nav.limits)
    paths = list(options(nav, traj, elapsed, forward, stop))
    if side:
        left = np.cross(UP, forward)
        for bias in (0., .25, -.25, .55, .8):
            direction = (side*left+bias*forward)/math.hypot(1., bias)
            paths.append(("left" if side > 0 else "right", steer(
                traj, elapsed, nav.limits, [.43*direction+.20*UP, nav.limits.speed*direction], 1.55)))
    horizon = max(motion.STOP_LOOKAHEAD, *(p.duration for _, p in paths))
    ranked = [Choice(k, p, clearance(tracks, now, nav, p, horizon=horizon)) for k, p in paths]
    left = np.cross(UP, forward)
    def rank(c):
        lateral = (c.path.end-stop.end) @ left
        if not side or c.gap > 0:
            return c.gap
        # When growth swamps every forecast, rank the actual time of passage.
        # Retain the full conservative gap for the safety label.
        times = np.linspace(0., horizon, math.ceil(horizon/motion.STEP)+1)
        xy = np.array([c.path.position(t)[:2] for t in times])
        gap = min(float(np.linalg.norm(xy - t.center - (times+now-t.time)[:, None]*t.velocity,
                                       axis=1).min()) - nav.radius - t.radius for t in tracks)
        return min(0., gap) + .05*c.gap - (.25 if side*lateral < -.05 else 0.)
    for candidate in sorted(ranked, key=rank, reverse=True):
        if mapped(nav, candidate.path):
            return candidate
    # No admissible command, even the unavoidable stopping sweep is obstructed.
    return Choice("brake", stop, ranked[0].gap, False)

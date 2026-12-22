"""Local planar tracking from timestamped returns in the flight band. SI units."""
from dataclasses import dataclass
import math

import numpy as np

import planner

# Sensor and model assumptions for the offline level-flight experiment.
RANGE = 9.0
BAND = .60
LINK = .26
GATE_SPEED = 5.0
COAST = .4
ACCEL = .24
UNSEEN = .18
STEP = .05
STOP_LOOKAHEAD = 2.5
WAIT_MS = 7000


@dataclass
class Surface:
    time: float
    points: np.ndarray

    @property
    def center(self):
        return (self.points.max(0) + self.points.min(0)) / 2

    @property
    def radius(self):
        return float(np.linalg.norm(self.points - self.center, axis=1).max())


def clusters(hits, start):
    """One near return per bearing. Do not count vertical repeats as separate support."""
    columns, offsets, origins, points = hits
    valid = ((points[:, 2] > .12) & (abs(points[:, 2] - origins[:, 2]) < BAND)
             & (np.linalg.norm(points - origins, axis=1) <= RANGE))
    indices = np.flatnonzero(valid)
    if not len(indices):
        return []
    # Prefer the ray nearest the horizontal plane in each surviving column.
    order = indices[np.argsort(abs(points[indices, 2] - origins[indices, 2]), kind="stable")]
    _, first = np.unique(columns[order], return_index=True)
    i = order[first]
    gaps = np.linalg.norm(np.diff(points[i, :2], axis=0), axis=1)
    groups = np.split(i, np.flatnonzero(gaps > LINK) + 1)
    if len(groups) > 1 and math.dist(points[i[0], :2], points[i[-1], :2]) <= LINK:
        groups[0] = np.concatenate((groups.pop(), groups[0]))
    return [Surface(start + float(offsets[g].mean()) / 1e6, points[g, :2])
            for g in groups if len(g) >= 3]


@dataclass
class Track:
    time: float
    center: np.ndarray
    velocity: np.ndarray
    radius: float
    uncertainty: float  # speed error allowance, m/s

    def gap(self, xy, times, radius, speed):
        age = np.maximum(0., times - self.time)
        offset = xy - self.center - age[:, None] * self.velocity
        # Cover motion between samples as well as measurement age and acceleration.
        pad = (speed + np.linalg.norm(self.velocity)) * STEP / 2
        horizon = age + STEP / 2
        growth = self.uncertainty * horizon + .5 * ACCEL * horizon ** 2
        return np.linalg.norm(offset, axis=1) - (radius + self.radius + pad + growth)


def estimate(old, new):
    """Reject sliding views. A wall constrains normal velocity only."""
    dt = new.time - old.time
    if dt <= .025:
        return None
    a, b = old.points, new.points
    delta = new.center - old.center
    extent = max(old.radius, new.radius)
    # Compare both ways: uncovering more of the same surface or losing an edge
    # must not turn its new bounding-box midpoint into a velocity observation.
    diff = a[:, None, :] - b
    dist = np.sqrt(np.sum(diff * diff, axis=2))
    spacing = max(np.median(np.linalg.norm(np.diff(p, axis=0), axis=1)) for p in (a,b))
    threshold = max(.028, .8 * spacing)
    if min(np.median(dist.min(0)), np.median(dist.min(1))) < threshold:
        return None
    width_error = abs(old.radius - new.radius)
    if extent > .65:
        _, axes = np.linalg.eigh(np.cov(a.T))
        normal = axes[:, 0]
        shift = np.median(b @ normal) - np.median(a @ normal)
        delta = normal * shift
        width_error = min(width_error, .08)
    speed = np.linalg.norm(delta) / dt
    if speed < .14 or speed > GATE_SPEED:
        return None
    error = .06 + (.018 + width_error + .25 * spacing) / dt
    return Track(new.time, new.center, delta / dt, new.radius + UNSEEN, float(error))


class Tracker:
    """Associate by predicted centre, keep short histories and coast across dropouts."""

    def __init__(self):
        self.histories = []

    def update(self, hits, start):
        return self.associate(clusters(hits, start), start + .1)

    def associate(self, surfaces, now):
        edges = []
        for i, (history, track) in enumerate(self.histories):
            prev = history[-1]
            for j, surface in enumerate(surfaces):
                dt = surface.time - prev.time
                if not 0 < dt <= COAST + .1:
                    continue
                predicted = prev.center if track is None else prev.center + dt * track.velocity
                distance = math.dist(predicted, surface.center)
                width = abs(surface.radius - prev.radius)
                if distance <= GATE_SPEED * dt + width + .08:
                    edges.append((distance + width, i, j))
        used, assigned, updated = set(), set(), []
        for _, i, j in sorted(edges):
            if i in used or j in assigned:
                continue
            used.add(i)
            assigned.add(j)
            history, prior = self.histories[i]
            surface = surfaces[j]
            # Longer baselines reduce edge quantisation. Also test the last
            # interval to catch motion starting from rest without averaging it away.
            track = estimate(history[0], surface)
            if len(history) > 1 and prior is None:
                recent = estimate(history[-1], surface)
                if recent and (track is None or
                               np.linalg.norm(recent.velocity) > 1.6 * np.linalg.norm(track.velocity)):
                    track = recent
                    history = history[-1:]
            updated.append(((history + [surface])[-3:], track))
        updated.extend(([s], None) for j, s in enumerate(surfaces) if j not in assigned)
        updated.extend(pair for i, pair in enumerate(self.histories)
                       if i not in used and now - pair[0][-1].time <= COAST)
        self.histories = updated
        return [track for _, track in updated if track is not None]


def clearance(tracks, now, nav, traj, elapsed=0., minimum=0.):
    """Time-aligned clearance over the remaining trajectory, then at its endpoint."""
    if not tracks:
        return math.inf
    duration = max(minimum, traj.duration - elapsed, 0.)
    times = np.linspace(0., duration, math.ceil(duration / STEP) + 1)
    xy = np.array([traj.position(elapsed + t)[:2] for t in times])
    return min(float(track.gap(xy, times + now, nav.radius, nav.limits.speed).min())
               for track in tracks)


def retreat(nav, tracks, now, position, backwards):
    """From rest, retrace checked legs only when this improves a threatened stop."""
    if not tracks or not backwards:
        return None
    rest = planner.Trajectory([], position)
    if clearance(tracks, now, nav, rest, minimum=STOP_LOOKAHEAD) > 0:
        return None
    path = [position]
    best = None
    for point in backwards:
        if math.dist(path[-1], point) < .01:
            continue
        path.append(point)
        candidate = planner.profile(path, nav.limits)
        if not nav.check(candidate):
            break
        horizon = max(STOP_LOOKAHEAD, candidate.duration)
        staying = clearance(tracks, now, nav, rest, minimum=horizon)
        moving = clearance(tracks, now, nav, candidate, minimum=horizon)
        if moving > staying + .001:
            best = candidate
            if moving > 0:
                break
    return best


def conflict(tracks, now, nav, traj, elapsed):
    """Check the route and the stop still available after one more committed scan."""
    if not tracks:
        return False
    if clearance(tracks, now, nav, traj, elapsed, STOP_LOOKAHEAD) <= 0:
        return True
    stop = planner.braking(traj, elapsed + .1, nav.limits)
    return clearance(tracks, now + .1, nav, stop, minimum=STOP_LOOKAHEAD) <= 0

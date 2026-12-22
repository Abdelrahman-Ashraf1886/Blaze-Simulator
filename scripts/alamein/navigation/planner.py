"""Path and jerk-limited trajectory for a cylinder envelope on a VoxelMap. Unknown is blocked.

Offline planning only: it does not fly anything.
"""
import heapq
import math
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class Envelope:
    """Vertical cylinder around the body centre, propellers included."""
    radius: float = 0.30
    half_height: float = 0.15


@dataclass(frozen=True)
class Margins:
    tilt_rad: float = math.radians(10)
    position_m: float = 0.05
    latency_s: float = 0.2


@dataclass(frozen=True)
class Limits:
    speed: float = 0.5
    accel: float = 1.0
    jerk: float = 4.0


def inflate(env, margins, speed):
    """Planning radius and half height: tilt, position uncertainty and latency * speed added."""
    extra = margins.position_m + margins.latency_s * speed
    s = math.sin(margins.tilt_rad)
    return env.radius + env.half_height * s + extra, env.half_height + env.radius * s + extra


def overlapped(voxel, point, radius, half_height):
    """Keys of all voxels whose box overlaps the cylinder at point."""
    lo = [math.floor((point[i] - e) / voxel) for i, e in enumerate((radius, radius, half_height))]
    hi = [math.floor((point[i] + e) / voxel) for i, e in enumerate((radius, radius, half_height))]
    xs, ys = (np.arange(lo[i], hi[i] + 1) for i in (0, 1))
    gx = np.maximum(np.maximum(xs * voxel - point[0], point[0] - (xs + 1) * voxel), 0)
    gy = np.maximum(np.maximum(ys * voxel - point[1], point[1] - (ys + 1) * voxel), 0)
    ix, iy = np.nonzero(gx[:, None] ** 2 + gy[None, :] ** 2 < radius ** 2)
    return [(i, j, k) for i, j in zip(xs[ix].tolist(), ys[iy].tolist())
            for k in range(lo[2], hi[2] + 1)]


class Trajectory:
    """Constant-jerk pieces: (duration, position, velocity, acceleration, jerk)."""

    def __init__(self, pieces, end):
        self.pieces = pieces
        self.end = np.asarray(end, float)
        self.starts = np.cumsum([0.0] + [p[0] for p in pieces])
        self.duration = float(self.starts[-1])

    def state(self, t):
        if t >= self.duration or not self.pieces:
            zero = np.zeros(3)
            return self.end.copy(), zero, zero, zero
        i = max(0, int(np.searchsorted(self.starts, t, "right")) - 1)
        _, p, v, a, j = self.pieces[i]
        u = max(0.0, t - self.starts[i])
        return p + v * u + a * u * u / 2 + j * u ** 3 / 6, v + a * u + j * u * u / 2, a + j * u, j

    def position(self, t):
        return self.state(t)[0]


def _pieces(origin, unit, speed, accel, phases):
    """Integrate (duration, jerk) phases along a straight line."""
    s, v, a, out = 0.0, speed, accel, []
    for dt, j in phases:
        if dt <= 1e-12:
            continue
        out.append((dt, origin + unit * s, unit * v, unit * a, unit * j))
        s, v, a = s + v * dt + a * dt * dt / 2 + j * dt ** 3 / 6, v + a * dt + j * dt * dt / 2, a + j * dt
    return out, origin + unit * s


def _ramp(v, lim):
    """Jerk time and constant-acceleration time to go from rest to speed v."""
    if v * lim.jerk >= lim.accel ** 2:
        tj = lim.accel / lim.jerk
        return tj, v / lim.accel - tj
    return math.sqrt(v / lim.jerk), 0.0


def profile(points, lim):
    """Rest-to-rest S-curve on each straight leg, so the motion never leaves the checked polyline."""
    pieces = []
    for a, b in zip(points[:-1], points[1:]):
        a, b = np.asarray(a, float), np.asarray(b, float)
        length = float(np.linalg.norm(b - a))
        if length < 1e-9:
            continue

        def reach(v):
            tj, ta = _ramp(v, lim)
            return v * (2 * tj + ta)

        v = lim.speed
        if reach(v) > length:
            low, high = 0.0, v
            for _ in range(60):
                v = (low + high) / 2
                low, high = (v, high) if reach(v) < length else (low, v)
        tj, ta = _ramp(v, lim)
        cruise = max(0.0, (length - reach(v)) / v)
        j = lim.jerk
        phases = [(tj, j), (ta, 0), (tj, -j), (cruise, 0), (tj, -j), (ta, 0), (tj, j)]
        pieces += _pieces(a, (b - a) / length, 0.0, 0.0, phases)[0]
    return Trajectory(pieces, points[-1])


def braking(traj, t, lim):
    """Jerk-limited stop from the state at time t, staying on the current straight leg."""
    p, v, a, _ = traj.state(t)
    speed = float(np.linalg.norm(v))
    if speed < 1e-9:
        return Trajectory([], p)
    unit = v / speed
    a0, j = float(a @ unit), lim.jerk
    peak = min(lim.accel, math.sqrt(j * speed + a0 * a0 / 2))
    t1 = max(0.0, (a0 + peak) / j)
    t2 = max(0.0, (speed + a0 * a0 / (2 * j)) / peak - peak / j)
    pieces, end = _pieces(p, unit, speed, a0, [(t1, -j), (t2, 0), (peak / j, j)])
    return Trajectory(pieces, end)


@dataclass
class Plan:
    ok: bool
    reason: str
    trajectory: Trajectory | None = None
    waypoints: list | None = None


def _no(reason):
    return Plan(False, "no safe path: " + reason)


class Planner:
    def __init__(self, grid, envelope=Envelope(), margins=Margins(), limits=Limits(),
                 unknown_blocked=True, padding=1.5, z_bounds=None):
        self.map, self.limits = grid, limits
        self.radius, self.half = inflate(envelope, margins, limits.speed)
        self.unknown_blocked, self.padding, self.z_bounds = unknown_blocked, padding, z_bounds

    def _blocked_key(self, key):
        score = self.map.cells.get(key)
        return self.unknown_blocked if score is None else score > 0

    def clear(self, point, slack=0.0):
        if self.z_bounds and not self.z_bounds[0] <= point[2] <= self.z_bounds[1]:
            return False
        keys = overlapped(self.map.voxel, point, self.radius + slack, self.half + slack)
        return not any(self._blocked_key(k) for k in keys)

    def check(self, traj, start_time=0.0):
        """Sampled envelope along the trajectory, grown by half a sample step."""
        step = self.map.voxel / 4
        dt = step / self.limits.speed
        n = int(math.ceil(max(0.0, traj.duration - start_time) / dt)) + 1
        return all(self.clear(traj.position(t), step / 2)
                   for t in np.linspace(start_time, max(start_time, traj.duration), n))

    @property
    def _step_slack(self):
        # A sample every voxel/16, grown by the recheck's voxel/8 plus half a sample: whatever phase
        # check() samples a leg at, a leg that passes here passes there.
        return self.map.voxel / 8 + self.map.voxel / 32

    def _samples(self, a, b):
        n = int(math.ceil(float(np.linalg.norm(b - a)) / (self.map.voxel / 16))) + 1
        return [a + (b - a) * s for s in np.linspace(0, 1, n)]

    def _line(self, a, b):
        """The one envelope test for a straight step: used by the search and by shortcutting."""
        return all(self.clear(p, self._step_slack) for p in self._samples(a, b))

    def _swept(self, move):
        """Voxel offsets _line would visit between a voxel centre and its neighbour at move."""
        v = self.map.voxel
        a = np.full(3, v / 2)
        slack = self._step_slack
        return np.array(sorted({k for p in self._samples(a, a + np.array(move) * v)
                                for k in overlapped(v, p, self.radius + slack, self.half + slack)}))

    def _grids(self, origin, shape):
        """Blocked voxels (padded), and nodes whose centred envelope passes the same test with slack."""
        v = self.map.voxel
        radius, half = self.radius + self._step_slack, self.half + self._step_slack
        nr, nz = (int(math.ceil(e / v)) + 1 for e in (radius, half))
        pad = np.array([nr + 1, nr + 1, nz + 1])
        blocked = np.full(tuple(shape + 2 * pad), self.unknown_blocked)
        low = origin - pad
        cells = self.map.cells
        if cells:
            indices = np.asarray(list(cells)) - low
            inside = np.all((indices >= 0) & (indices < blocked.shape), axis=1)
            scores = np.fromiter(cells.values(), dtype=int)
            blocked[tuple(indices[inside].T)] = scores[inside] > 0
        tall = np.zeros_like(blocked)
        for d in range(-nz, nz + 1):
            if abs(d) * v - v / 2 < half:
                tall |= np.roll(blocked, -d, 2)
        out = np.zeros_like(blocked)
        for dx in range(-nr, nr + 1):
            for dy in range(-nr, nr + 1):
                if math.hypot(max(abs(dx) * v - v / 2, 0), max(abs(dy) * v - v / 2, 0)) < radius:
                    out |= np.roll(tall, (-dx, -dy), (0, 1))
        free = ~out[tuple(slice(p, p + s) for p, s in zip(pad, shape))]
        if self.z_bounds:
            z = (origin[2] + np.arange(shape[2]) + 0.5) * v
            free[:, :, (z < self.z_bounds[0]) | (z > self.z_bounds[1])] = False
        return blocked, pad, free

    def plan(self, start, goal):
        start, goal = np.asarray(start, float), np.asarray(goal, float)
        if not self.clear(start):
            return _no("the start envelope overlaps occupied or unknown space")
        if not self.clear(goal):
            return _no("the goal envelope overlaps occupied or unknown space")
        v = self.map.voxel
        s, g = np.array(self.map.key(start)), np.array(self.map.key(goal))
        pad = int(math.ceil(self.padding / v))
        origin = np.minimum(s, g) - pad
        shape = np.maximum(s, g) + pad + 1 - origin
        blocked, pad, free = self._grids(origin, shape)
        source, target = tuple((s - origin).tolist()), tuple((g - origin).tolist())
        free[source] = free[target] = True
        moves = [((i, j, k), math.sqrt(i * i + j * j + k * k)) for i in (-1, 0, 1)
                 for j in (-1, 0, 1) for k in (-1, 0, 1) if i or j or k]
        strides = np.array([blocked.shape[1] * blocked.shape[2], blocked.shape[2], 1])
        flat = blocked.ravel()
        swept = [self._swept(m) @ strides for m, _ in moves]

        def point(node):
            if node == source:
                return start
            return goal if node == target else (origin + node + 0.5) * v

        def step_ok(node, nxt, offsets):
            if node == source or nxt == source or node == target or nxt == target:
                return self._line(point(node), point(nxt))  # exact end points, not voxel centres
            return not flat[offsets + int((np.array(node) + pad) @ strides)].any()

        cost, parent, queue = {source: 0.0}, {}, [(math.dist(source, target), 0.0, source)]
        while queue:
            _, c, node = heapq.heappop(queue)
            if node == target:
                break
            if c > cost[node]:
                continue
            for (move, length), offsets in zip(moves, swept):
                nxt = (node[0] + move[0], node[1] + move[1], node[2] + move[2])
                if not (0 <= nxt[0] < shape[0] and 0 <= nxt[1] < shape[1] and 0 <= nxt[2] < shape[2]):
                    continue
                total = c + length
                if free[nxt] and total < cost.get(nxt, math.inf) and step_ok(node, nxt, offsets):
                    cost[nxt], parent[nxt] = total, node
                    heapq.heappush(queue, (total + math.dist(nxt, target), total, nxt))
        if target not in cost:
            return _no("no connected known-free route")
        cells = [target]
        while cells[-1] != source:
            cells.append(parent[cells[-1]])
        cells.reverse()
        points = [start] + [point(c) for c in cells[1:-1]] + [goal]
        short, i = [points[0]], 0
        while i < len(points) - 1:
            j = len(points) - 1
            while j > i and not self._line(points[i], points[j]):
                j -= 1
            if j == i:
                return _no("a path step fails the envelope recheck")
            short.append(points[j])
            i = j
        traj = profile(short, self.limits)
        if not self.check(traj):
            return _no("the trajectory fails the envelope recheck")
        return Plan(True, "path found", traj, short)

    def touched(self, traj, t_now, new_occupied):
        """True if any new occupied voxel overlaps the envelope on the rest of the trajectory."""
        new = set(new_occupied)
        step = self.map.voxel / 4
        n = int(math.ceil(max(0.0, traj.duration - t_now) * self.limits.speed / step)) + 1
        return any(new.intersection(overlapped(self.map.voxel, traj.position(t), self.radius + step / 2,
                                               self.half + step / 2))
                   for t in np.linspace(t_now, max(t_now, traj.duration), n))

    def replan(self, traj, t_now, goal, new_occupied):
        """Returns (stop, plan). (None, None): keep flying. Otherwise brake, then follow plan from rest."""
        if not self.touched(traj, t_now, new_occupied):
            return None, None
        stop = braking(traj, t_now, self.limits)
        if not self.check(stop):
            return stop, _no("cannot stop clear of the new obstacle")
        return stop, self.plan(stop.end, goal)

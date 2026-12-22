"""Sparse 3D occupancy from lidar scan rows. Poses are declared inputs, not estimates."""
import math

import numpy as np

HIT, MISS, LOW, HIGH = 4, -1, -4, 8


def rotation(q):
    """Rotation matrix of a unit quaternion (x, y, z, w)."""
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


class VoxelMap:
    """Voxel (i, j, k) covers [i, i+1) * voxel. Absent = unknown, score > 0 = occupied, else free."""

    def __init__(self, voxel=0.10):
        self.voxel = voxel
        self.cells = {}

    def key(self, point):
        return tuple(int(math.floor(v / self.voxel)) for v in point)

    def state(self, point):
        score = self.cells.get(self.key(point))
        return "unknown" if score is None else "occupied" if score > 0 else "free"

    def occupied(self):
        return {k for k, s in self.cells.items() if s > 0}

    def update(self, free, hit):
        """One scan's evidence: each voxel is updated once, and a hit beats a miss."""
        for k in free - hit:
            self.cells[k] = max(LOW, self.cells.get(k, 0) + MISS)
        for k in hit:
            self.cells[k] = min(HIGH, max(0, self.cells.get(k, 0)) + HIT)

    def declare_free(self, keys):
        """An assumption by the caller, not an observation. Never overrides what was observed."""
        for k in keys:
            self.cells.setdefault(k, 0)

    def integrate(self, row, pose, carve_range=12.0):
        """Add a stream row's scan. pose(time_us) -> (position_m, body_to_map_xyzw).

        H frees the ray up to the hit voxel and occupies it. N frees to the maximum range.
        U and C say nothing. Free space beyond carve_range is left unknown.
        Return hit column indices, offsets in us, sensor origins and unnudged map points.
        """
        d = row["lidar"]
        el = np.asarray(d["elevations_rad"], float)
        channels = len(el)
        mount = np.asarray(d["mount"]["position_m"], float)
        mount_r = rotation(d["mount"]["sensor_to_flu_xyzw"])
        azimuths = d["azimuths_rad"]
        offsets = np.asarray(d["column_offset_us"])
        origins, matrices = [], []
        for offset in offsets.tolist():
            position, q = pose(d["start_us"] + offset)
            body = rotation(q)
            origins.append(np.asarray(position, float) + body @ mount)
            matrices.append((body @ mount_r).T)
        # Batch by column, retaining each beam's original time and declared pose.
        horizontal = np.cos(el)
        dirs = np.stack([np.array(list(map(math.cos, azimuths)))[:, None] * horizontal,
                         np.array(list(map(math.sin, azimuths)))[:, None] * horizontal,
                         np.broadcast_to(np.sin(el), (len(azimuths), channels))], axis=2)
        rays = (dirs @ matrices).reshape(-1, 3)
        status = np.frombuffer(d["status"].encode("ascii"), dtype="S1")
        measured = status == b"H"
        beams = np.flatnonzero(measured)
        columns = beams // channels
        origins = np.asarray(origins)
        ranges = np.asarray(d["ranges_m"], float)
        points = origins[columns] + rays[beams] * ranges[beams, None]
        nudged = origins[columns] + rays[beams] * (ranges[beams, None] + 1e-6)
        hit = np.floor(nudged / self.voxel).astype(int)

        lengths = np.where(measured, ranges, np.where(status == b"N", d["limits_m"][1], 0.))
        self._carve(origins, rays, channels, np.minimum(lengths, carve_range), hit)
        return columns, offsets[columns], origins[columns], points

    def _carve(self, origins, rays, channels, lengths, hit):
        cells = set()
        if np.any(lengths):
            step = self.voxel / 2
            counts = np.ceil(lengths / step).astype(np.int64)
            beam_of = np.repeat(np.arange(len(counts)), counts)
            t = (np.arange(counts.sum()) - np.repeat(np.cumsum(counts) - counts, counts)) * step
            points = origins[beam_of // channels] + t[:, None] * rays[beam_of]
            idx = np.floor(points / self.voxel).astype(np.int64)
            low = idx.min(0)
            span = idx.max(0) - low + 1
            packed = np.unique(np.ravel_multi_index((idx - low).T, span))
            cells = set(map(tuple, (np.stack(np.unravel_index(packed, span), 1) + low).tolist()))
        self.update(cells, set(map(tuple, hit.tolist())))

    def distance_to_occupied(self, point, limit=10.0):
        """Distance to the nearest occupied voxel box, or limit if there is none closer."""
        keys = self.occupied()
        if not keys:
            return limit
        low = np.array(list(keys)) * self.voxel
        gap = np.maximum(np.maximum(low - point, point - (low + self.voxel)), 0)
        return min(limit, float(np.sqrt((gap ** 2).sum(1)).min()))

    def distance_to_unknown(self, point, limit=2.0):
        """Distance to the nearest unknown voxel box, or limit if there is none closer."""
        n = int(math.ceil(limit / self.voxel)) + 1
        base = np.array(self.key(point))
        axis = np.arange(-n, n + 1)
        keys = base + np.stack(np.meshgrid(axis, axis, axis, indexing="ij"), -1).reshape(-1, 3)
        low = keys * self.voxel
        gap = np.maximum(np.maximum(low - point, point - (low + self.voxel)), 0)
        dist = np.sqrt((gap ** 2).sum(1))
        for i in np.argsort(dist, kind="stable"):
            if dist[i] >= limit:
                break
            if tuple(keys[i].tolist()) not in self.cells:
                return float(dist[i])
        return limit


class ReplayMap(VoxelMap):
    """Same scores in a dense local block for repeated short-range carving.

    Keep distant hits sparse. Materialize the planner's dictionary only on demand.
    """
    UNKNOWN = LOW - 1

    def __init__(self, start, goal):
        self.voxel = .1
        self.low = np.array(self.key(np.minimum(start, goal))) - 42
        shape = np.array(self.key(np.maximum(start, goal))) + 43 - self.low
        self.values = np.full(tuple(shape), self.UNKNOWN, np.int8)
        self.far = {}
        self.beam_cache = None
        self.snapshot = None

    def declare_free(self, keys):
        self.snapshot = None
        idx = tuple((np.array(keys) - self.low).T)
        self.values[idx] = np.where(self.values[idx] == self.UNKNOWN, 0, self.values[idx])

    def _carve(self, origins, rays, channels, lengths, hit):
        self.snapshot = None
        inside = hit - self.low
        local = np.all((inside >= 0) & (inside < self.values.shape), axis=1)
        h = tuple(inside[local].T)
        hit_scores = np.minimum(HIGH, np.maximum(0, self.values[h]) + HIT)
        step = self.voxel / 2
        counts = np.ceil(lengths / step).astype(int)
        n = int(counts.max(initial=0))
        if n:
            # Positions along each beam are identical while stopped. Dropouts
            # and moving surfaces only change the number of usable samples.
            if (self.beam_cache is None or self.beam_cache[2].shape[1] < n
                    or not np.array_equal(origins, self.beam_cache[0])
                    or not np.array_equal(rays, self.beam_cache[1])):
                t = np.arange(n) * step
                packed = np.zeros((len(rays), n), dtype=np.int32)
                for axis, size in enumerate(self.values.shape):
                    base = origins[:, axis].repeat(channels)
                    coords = base[:, None] + rays[:, axis, None] * t
                    keys = np.floor(coords / self.voxel).astype(np.int32) - self.low[axis]
                    if keys.min() < 0 or keys.max() >= size:
                        raise ValueError("carve outside local replay block")
                    packed *= size
                    packed += keys
                self.beam_cache = origins, rays, packed
            packed = self.beam_cache[2]
            seen = np.zeros(self.values.size, bool)
            seen[packed[np.arange(packed.shape[1]) < counts[:, None]]] = True
            flat = self.values.reshape(-1)
            old = flat[seen]
            flat[seen] = np.maximum(LOW, np.where(old == self.UNKNOWN, 0, old) + MISS)
        self.values[h] = hit_scores
        for k in set(map(tuple, hit[~local].tolist())):
            self.far[k] = min(HIGH, self.far.get(k, 0) + HIT)

    def occupied(self):
        return set(self.far).union(map(tuple, (np.argwhere(self.values > 0) + self.low).tolist()))

    def score(self, key):
        index = np.subtract(key, self.low)
        if np.any(index < 0) or np.any(index >= self.values.shape):
            return self.far.get(key)
        value = int(self.values[tuple(index)])
        return None if value == self.UNKNOWN else value

    @property
    def cells(self):
        if self.snapshot is None:
            self.snapshot = self.far.copy()
            idx = np.nonzero(self.values != self.UNKNOWN)
            keys = (np.stack(idx, 1) + self.low).tolist()
            self.snapshot.update(zip(map(tuple, keys), self.values[idx].tolist()))
        return self.snapshot

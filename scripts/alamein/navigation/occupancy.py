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
        """
        d = row["lidar"]
        el = np.asarray(d["elevations_rad"], float)
        channels = len(el)
        mount = np.asarray(d["mount"]["position_m"], float)
        mount_r = rotation(d["mount"]["sensor_to_flu_xyzw"])
        lo, hi = d["limits_m"]
        status = d["status"]
        origins, rays, lengths, hit = [], [], [], set()
        for col, (az, offset) in enumerate(zip(d["azimuths_rad"], d["column_offset_us"], strict=True)):
            position, q = pose(d["start_us"] + offset)
            body = rotation(q)
            origin = np.asarray(position, float) + body @ mount
            dirs = np.stack([np.cos(el) * math.cos(az), np.cos(el) * math.sin(az), np.sin(el)], 1)
            dirs = dirs @ (body @ mount_r).T
            for ch in range(channels):
                beam = col * channels + ch
                st = status[beam]
                if st == "H":
                    end = d["ranges_m"][beam]
                    # Nudge past the surface so a hit on a voxel face lands in the solid's voxel.
                    cell = self.key(origin + dirs[ch] * (end + 1e-6))
                    hit.add(cell)
                elif st == "N":
                    end = hi
                else:
                    continue
                origins.append(origin)
                rays.append(dirs[ch])
                lengths.append(min(end, carve_range))
        cells = set()
        if lengths:
            # Samples only mark voxels the ray really crosses; a clipped corner stays unknown.
            step = self.voxel / 2
            counts = np.ceil(np.array(lengths) / step).astype(np.int64)
            beam_of = np.repeat(np.arange(len(counts)), counts)
            t = (np.arange(counts.sum()) - np.repeat(np.cumsum(counts) - counts, counts)) * step
            points = np.array(origins)[beam_of] + t[:, None] * np.array(rays)[beam_of]
            idx = np.floor(points / self.voxel).astype(np.int64)
            low = idx.min(0)
            span = idx.max(0) - low + 1
            packed = np.unique(np.ravel_multi_index((idx - low).T, span))
            cells = set(map(tuple, (np.stack(np.unravel_index(packed, span), 1) + low).tolist()))
        self.update(cells, hit)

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

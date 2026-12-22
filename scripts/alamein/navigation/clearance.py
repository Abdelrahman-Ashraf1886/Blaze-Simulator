"""Independent evaluator: true colliders against the envelope. Shares no code with the map or planner."""
import heapq
import json
import math
from pathlib import Path

import numpy as np

COLLIDERS = Path(__file__).resolve().parents[3] / "src" / "domain" / "alamein-colliders.json"


def load(path=COLLIDERS):
    return json.loads(Path(path).read_text(encoding="utf8"))


class World:
    """Yawed boxes and vertical cylinders; size is full extent, center is mid height."""

    def __init__(self, colliders):
        self.ids = [c["id"] for c in colliders]
        box = np.array([c["type"] == "box" for c in colliders])
        self.box = box
        self.center = np.array([c["center"] for c in colliders], float)
        half = [np.array(c["size"], float) / 2 if b else (c["radius"], c["radius"], c["height"] / 2)
                for c, b in zip(colliders, box)]
        self.half = np.array(half, float)
        yaw = np.array([c.get("yaw", 0.0) for c in colliders], float)
        self.cos, self.sin = np.cos(yaw), np.sin(yaw)

    def signed(self, point, radius, half_height):
        """Signed separation from each collider of a level cylinder at point. Negative = overlap."""
        d = np.asarray(point, float) - self.center
        lx = np.abs(self.cos * d[:, 0] + self.sin * d[:, 1]) - self.half[:, 0]
        ly = np.abs(-self.sin * d[:, 0] + self.cos * d[:, 1]) - self.half[:, 1]
        rect = np.hypot(np.maximum(lx, 0), np.maximum(ly, 0)) + np.minimum(np.maximum(lx, ly), 0)
        flat = np.where(self.box, rect, np.hypot(d[:, 0], d[:, 1]) - self.half[:, 0]) - radius
        tall = np.abs(d[:, 2]) - self.half[:, 2] - half_height
        outside = np.hypot(np.maximum(flat, 0), np.maximum(tall, 0))
        return np.where((flat > 0) | (tall > 0), outside, np.maximum(flat, tall))

    def minimum(self, position, duration, speed_bound, radius, half_height, tolerance=0.002):
        """Continuous minimum over [0, duration] of a path that never exceeds speed_bound.

        Separation is 1-Lipschitz in position, so each interval has a proven lower bound; intervals
        are split until that bound is within tolerance of the best sample.
        Returns dict(lower_bound_m, sampled_m, collider, time_s).
        """
        best = [math.inf, None, 0.0]

        def at(t):
            values = self.signed(position(t), radius, half_height)
            i = int(values.argmin())
            if values[i] < best[0]:
                best[:] = float(values[i]), self.ids[i], float(t)
            return float(values[i])

        def bound(a, fa, b, fb):
            return (fa + fb - speed_bound * (b - a)) / 2

        first = at(0.0)
        queue = [(bound(0.0, first, duration, at(duration)), 0.0, first, duration, at(duration))]
        while queue[0][0] < best[0] - tolerance:
            _, a, fa, b, fb = heapq.heappop(queue)
            m = (a + b) / 2
            fm = at(m)
            heapq.heappush(queue, (bound(a, fa, m, fm), a, fa, m, fm))
            heapq.heappush(queue, (bound(m, fm, b, fb), m, fm, b, fb))
        return dict(lower_bound_m=min(queue[0][0], best[0]), sampled_m=best[0],
                    collider=best[1], time_s=best[2])

import unittest

import numpy as np

import motion
import planner
from occupancy import ReplayMap, VoxelMap


def surface(t, distance, left=-.25, right=.25):
    y = np.arange(left, right + .001, .025)
    return motion.Surface(t, np.column_stack((np.full_like(y, distance), y)))


def scan(tick, missing=False, moving=True):
    # Moving sensor and a vertical patch. Every column has its own clock.
    offsets = np.arange(17) * 5000
    times = tick / 10 + offsets / 1e6
    origin = .35 * times
    x = 3. - (.8 * times if moving else 0.)
    y = np.linspace(-.2, .2, len(times))
    az = np.arctan2(y, x - origin)
    status = "".join("U" if missing and i % 2 else "H" for i in range(len(times)))
    data = dict(start_us=1000, column_offset_us=offsets.tolist(), azimuths_rad=az.tolist(),
                elevations_rad=[0.], limits_m=[.1, 40.], status=status,
                ranges_m=[r if s == "H" else None for r, s in zip(np.hypot(x-origin, y), status)],
                mount=dict(position_m=[0, 0, 0], sensor_to_flu_xyzw=[0, 0, 0, 1]))
    def pose(us):
        return [.35 * (tick / 10 + (us - 1000) / 1e6), 0., 1.8], [0, 0, 0, 1]
    return {"lidar": data}, pose


class Motion(unittest.TestCase):
    def test_two_tracks_reordered_and_uncertainty_growth(self):
        tracker = motion.Tracker()
        tracker.associate([surface(0, 1), surface(0, 3)], .05)
        tracks = tracker.associate([surface(.1, 2.8), surface(.1, 1.1)], .15)
        np.testing.assert_allclose(sorted(t.velocity[0] for t in tracks), [-2., 1.])
        for track in tracks:
            times = np.array([0., 1., 2.])
            xy = track.center + track.velocity * times[:, None]
            gaps = track.gap(xy, times + track.time, .5, .5)
            self.assertLess(gaps[1] - gaps[0], -track.uncertainty)
            self.assertLess(gaps[2] - gaps[1], gaps[1] - gaps[0])

    def test_column_times_and_dropout(self):
        tracker = motion.Tracker()
        grid = VoxelMap()
        for i in range(5):
            tracks = tracker.update(grid.integrate(*scan(i, missing=i % 2)), i / 10)
        track, = tracks
        self.assertAlmostEqual(track.time, .44)
        np.testing.assert_allclose(track.velocity, [-.8, 0], atol=.01)
        self.assertGreater(track.uncertainty, 0)
        self.assertTrue(tracker.associate([], .6))
        self.assertFalse(tracker.associate([], 1.))

    def test_static_compensates_sensor_and_visibility(self):
        tracker = motion.Tracker()
        for i in range(6):
            hits = VoxelMap().integrate(*scan(i, i % 2, False))
            self.assertEqual(tracker.update(hits, i / 10), [])
        wall = surface(0, 2, -3, 1)
        self.assertIsNone(motion.estimate(wall, surface(.1, 2, -.5, 3)))
        self.assertIsNone(motion.estimate(wall, surface(.1, 2, -3, 3)))
        track = motion.estimate(wall, surface(.1, 1.8, -2, 2))
        np.testing.assert_allclose(track.velocity, [-2., 0], atol=1e-8)

    def test_ground_and_beam_repeats(self):
        points = np.array([[2., 0., 0.], [2., .1, .02], [2., .2, .04]])
        origins = np.tile([0., 0., .5], (3, 1))
        self.assertEqual(motion.clusters((np.arange(3), np.zeros(3), origins, points), 0), [])
        points[:, 2] = .5
        self.assertEqual(motion.clusters((np.zeros(3), np.zeros(3), origins, points), 0), [])

    def test_retreat_rechecks_free_tube(self):
        track = motion.Track(0, np.array([1.5, 0.]), np.array([-.6, 0.]), .2, .1)
        grid = VoxelMap()
        nav = planner.Planner(grid)
        start, end = np.array([0., 0., 1.8]), np.array([-1., 0., 1.8])
        def escape():
            return motion.retreat(nav, [track], 0, start, [end])
        self.assertIsNone(escape())
        for x in np.linspace(-1., 0., 50):
            grid.declare_free(planner.overlapped(.1, [x, 0., 1.8], nav.radius+.1, nav.half+.1))
        route = escape()
        self.assertTrue(nav.check(route))
        np.testing.assert_array_equal(route.end, end)
        grid.update(set(), {grid.key(end)})
        self.assertIsNone(escape())

    def test_fast_map_matches_sparse_evidence(self):
        a, b = VoxelMap(), ReplayMap([0, 0, 1.8], [1, 0, 1.8])
        for tick in range(7):
            row, pose = scan(tick, tick % 2)
            row["lidar"]["ranges_m"][0] = 12.
            for grid in (a, b):
                grid.integrate(row, pose, carve_range=3)
            self.assertEqual(a.cells, b.cells)
            self.assertEqual(a.occupied(), b.occupied())

import json
import math
import unittest
from pathlib import Path

import numpy as np

import clearance
import planner
from guard import LAND, PROCEED, SLOW, STOP_HOLD, Command, Config, Guard, Position, Stamp
from occupancy import VoxelMap

LEVEL = (0.0, 0.0, 0.0, 1.0)


def scan(status, ranges, azimuths=(0.0,), limits=(0.1, 5.0)):
    return {"lidar": dict(elevations_rad=[0.0], azimuths_rad=list(azimuths),
                          column_offset_us=[0] * len(azimuths), start_us=0,
                          mount=dict(position_m=[0, 0, 0], sensor_to_flu_xyzw=LEVEL),
                          limits_m=list(limits), ranges_m=list(ranges), status=status)}


def pose(_):
    return (0.05, 0.05, 0.05), LEVEL


def room(x=(-1, 4), y=(-1.5, 1.5), z=(-0.6, 0.6)):
    """A fully observed free box."""
    grid = VoxelMap()
    for i in range(round(x[0] * 10), round(x[1] * 10)):
        for j in range(round(y[0] * 10), round(y[1] * 10)):
            for k in range(round(z[0] * 10), round(z[1] * 10)):
                grid.cells[i, j, k] = -1
    return grid


def wall(grid, gap, x=1.5):
    """A wall across the room with a centred opening of the given width."""
    cells = {(round(x * 10), j, k) for j in range(-15, 15) for k in range(-6, 6)
             if not -gap / 2 <= (j + 0.5) / 10 <= gap / 2}
    grid.update(set(), cells)
    return cells


class Occupancy(unittest.TestCase):
    def test_hit_frees_up_to_the_hit_voxel(self):
        grid = VoxelMap()
        grid.integrate(scan("H", [2.0]), pose)
        self.assertEqual(grid.state((1.0, 0.05, 0.05)), "free")
        self.assertEqual(grid.state((2.05, 0.05, 0.05)), "occupied")
        self.assertEqual(grid.state((2.15, 0.05, 0.05)), "unknown")
        self.assertEqual(grid.state((1.0, 0.5, 0.05)), "unknown")

    def test_no_return_frees_to_maximum_range(self):
        grid = VoxelMap()
        grid.integrate(scan("N", [None]), pose)
        self.assertEqual(grid.state((4.9, 0.05, 0.05)), "free")
        self.assertEqual(grid.state((5.2, 0.05, 0.05)), "unknown")
        self.assertFalse(grid.occupied())

    def test_unknown_and_too_close_add_nothing(self):
        for status in "UC":
            grid = VoxelMap()
            grid.integrate(scan(status, [None]), pose)
            self.assertEqual(grid.cells, {}, status)

    def test_behind_u_does_not_erase_or_free(self):
        grid = VoxelMap()
        grid.update(set(), {(20, 0, 0)})
        grid.integrate(scan("U", [None]), pose)
        self.assertEqual(grid.cells, {(20, 0, 0): 4})

    def test_stray_ray_keeps_obstacle_and_moved_obstacle_clears(self):
        grid = VoxelMap()
        for _ in range(5):
            grid.integrate(scan("H", [2.0]), pose)
        grid.integrate(scan("H", [3.0]), pose)
        self.assertEqual(grid.state((2.05, 0.05, 0.05)), "occupied")
        for _ in range(8):
            grid.integrate(scan("H", [3.0]), pose)
        self.assertEqual(grid.state((2.05, 0.05, 0.05)), "free")

    def test_repeated_misses_clear_a_thin_obstacle(self):
        """A documented limit: a post fills part of a voxel, and rays beside it count as misses."""
        grid = VoxelMap()
        grid.integrate(scan("H", [2.0]), pose)
        beside = lambda _: ((0.05, 0.08, 0.05), LEVEL)
        for count in range(1, 5):
            grid.integrate(scan("H", [3.0]), beside)
            grid.cells.pop((0, 0, 0), None)
            self.assertEqual(grid.cells[20, 0, 0], 4 - count)
        self.assertEqual(grid.state((2.05, 0.05, 0.05)), "free")

    def test_a_hit_beats_a_miss_in_one_scan(self):
        grid = VoxelMap()
        grid.integrate(scan("HH", [2.0, 3.0], azimuths=(0.0, 0.0)), pose)
        self.assertEqual(grid.state((2.05, 0.05, 0.05)), "occupied")

    def test_pose_turns_the_ray(self):
        grid = VoxelMap()
        half = math.sqrt(0.5)
        grid.integrate(scan("H", [2.0]), lambda t: ((0.05, 0.05, 0.05), (0, 0, half, half)))
        self.assertEqual(grid.state((0.05, 2.05, 0.05)), "occupied")

    def test_distances(self):
        grid = room()
        grid.update(set(), {(10, 0, 0)})
        self.assertAlmostEqual(grid.distance_to_occupied(np.array([0.5, 0.05, 0.05])), 0.5)
        self.assertAlmostEqual(grid.distance_to_unknown(np.array([0.05, 0.05, 0.05])), 0.55)
        self.assertEqual(VoxelMap().distance_to_unknown(np.zeros(3)), 0.0)


class Planning(unittest.TestCase):
    start, goal = (0.05, 0.05, 0.05), (3.05, 0.05, 0.05)

    def test_limits_hold_and_ends_at_rest(self):
        lim = planner.Limits()
        for points in ([(0, 0, 0), (3, 1, 0), (3, 1.05, 0.01)], [(0, 0, 0), (0.001, 0, 0)]):
            traj = planner.profile(points, lim)
            states = [traj.state(t) for t in np.linspace(0, traj.duration, 4000)]
            for index, limit in ((1, lim.speed), (2, lim.accel), (3, lim.jerk)):
                self.assertLessEqual(max(np.linalg.norm(s[index]) for s in states), limit + 1e-6)
            _, v, a, _ = traj.state(traj.duration - 1e-9)
            self.assertLess(np.linalg.norm(v) + np.linalg.norm(a), 1e-3)
            np.testing.assert_allclose(traj.position(traj.duration - 1e-9), points[-1], atol=1e-6)

    def test_unknown_blocks(self):
        result = planner.Planner(VoxelMap()).plan(self.start, self.goal)
        self.assertFalse(result.ok)
        self.assertIsNone(result.trajectory)
        grid = room()
        for key in [k for k in grid.cells if k[0] == 15]:
            del grid.cells[key]
        self.assertIn("no safe path", planner.Planner(grid).plan(self.start, self.goal).reason)

    def test_gap_width(self):
        narrow, wide = room(), room()
        wall(narrow, 0.7)
        wall(wide, 1.4)
        refused = planner.Planner(narrow).plan(self.start, self.goal)
        self.assertEqual((refused.ok, refused.trajectory), (False, None))
        p = planner.Planner(wide)
        found = p.plan(self.start, self.goal)
        self.assertTrue(found.ok, found.reason)
        self.assertTrue(p.check(found.trajectory))

    def test_search_goes_round_a_step_that_fails_the_recheck(self):
        """The short opening (0.9 m) passes at voxel centres but not with the recheck's slack."""
        grid = room(y=(-1.5, 2.5))
        grid.update(set(), {(10, j, k) for j in range(-15, 25) for k in range(-6, 6)
                            if not (-4 <= j <= 4 or 8 <= j <= 20)})
        p = planner.Planner(grid, planner.Envelope(0.44, 0.1), planner.Margins(0, 0, 0))
        found = p.plan(self.start, (2.05, 0.05, 0.05))
        self.assertTrue(found.ok, found.reason)
        self.assertTrue(p.check(found.trajectory))
        self.assertGreater(max(w[1] for w in found.waypoints), 0.8)

    def test_replan_brakes_then_reroutes_or_refuses(self):
        grid = room()
        p = planner.Planner(grid)
        traj = p.plan(self.start, self.goal).trajectory
        self.assertEqual(p.replan(traj, 1.0, self.goal, set()), (None, None))
        block = {(20, j, k) for j in range(-3, 4) for k in range(-6, 6)}
        grid.update(set(), block)
        stop, again = p.replan(traj, 1.5, self.goal, block)
        self.assertTrue(again.ok, again.reason)
        states = [stop.state(t) for t in np.linspace(0, stop.duration, 500)]
        self.assertLessEqual(max(np.linalg.norm(s[2]) for s in states), p.limits.accel + 1e-6)
        self.assertLess(np.linalg.norm(stop.state(stop.duration - 1e-9)[1]), 1e-3)
        np.testing.assert_allclose(stop.position(0), traj.position(1.5), atol=1e-9)
        np.testing.assert_allclose(stop.state(0)[1], traj.state(1.5)[1], atol=1e-9)
        full = {(20, j, k) for j in range(-15, 15) for k in range(-6, 6)}
        grid.update(set(), full)
        _, none = p.replan(traj, 1.5, self.goal, full)
        self.assertEqual((none.ok, none.trajectory), (False, None))

    def test_braking_from_every_phase(self):
        lim = planner.Limits()
        traj = planner.profile([(0, 0, 0), (3, 0, 0)], lim)
        for t in np.linspace(0, traj.duration, 60):
            stop = planner.braking(traj, t, lim)
            for u in np.linspace(0, stop.duration, 50):
                _, v, a, j = stop.state(u)
                self.assertGreaterEqual(v[0], -1e-6)
                self.assertLessEqual(v[0], lim.speed + 1e-6)
                self.assertLessEqual(abs(a[0]), lim.accel + 1e-6)
                self.assertLessEqual(abs(j[0]), lim.jerk + 1e-6)
            self.assertLessEqual(stop.end[0], 3 + 1e-6)

    def test_inflation(self):
        r, h = planner.inflate(planner.Envelope(), planner.Margins(), 0.5)
        self.assertGreater(r, 0.30 + 0.05 + 0.1)
        self.assertGreater(h, 0.15 + 0.05 + 0.1)


class Guarding(unittest.TestCase):
    config = Config(source="nav", session="s1")

    def step(self, guard=None, now=10.0, commands=None, position=None, obstacle=None):
        guard = guard or Guard(self.config)
        if commands is None:
            commands = [Command(now, "s1", source="nav")]
        return guard.step(now, commands, position or Position(now, "s1", valid=True, uncertainty_m=0.02),
                          obstacle or Stamp(now, "s1"))[0]

    def test_outcomes(self):
        self.assertEqual(self.step(), PROCEED)
        self.assertEqual(self.step(position=Position(10, "s1", valid=True, uncertainty_m=0.2)), SLOW)
        self.assertEqual(self.step(obstacle=Stamp(9.8, "s1")), SLOW)
        for command in (Command(9.0, "s1", source="nav"), Command(10, "old", source="nav"),
                        Command(10, "s1", "odom", source="nav"), Command(11, "s1", source="nav"),
                        Command(float("nan"), "s1", source="nav"), Command(10, "s1", source="joystick")):
            self.assertEqual(self.step(commands=[command]), STOP_HOLD, command)
        self.assertEqual(self.step(commands=[]), STOP_HOLD)
        for obstacle in (Stamp(9.0, "s1"), Stamp(10, "old"), Stamp(10, "s1", "odom")):
            self.assertEqual(self.step(obstacle=obstacle), STOP_HOLD, obstacle)

    def test_bad_position_never_holds(self):
        bad = [Position(10, "s1", valid=False, uncertainty_m=0.01), Position(9.0, "s1", valid=True, uncertainty_m=0.01),
               Position(10, "old", valid=True, uncertainty_m=0.01), Position(10, "s1", valid=True, uncertainty_m=1.0),
               Position(10, "s1", "odom", valid=True, uncertainty_m=0.01),
               Position(10, "s1", valid=True, uncertainty_m=float("nan")),
               Position(10, "s1", valid=True, uncertainty_m=-0.01)]
        for position in bad:
            for commands in ([], [Command(10, "s1", source="other")], [Command(1, "old", source="nav")]):
                self.assertEqual(self.step(position=position, commands=commands,
                                           obstacle=Stamp(1, "old")), LAND, position)
        self.assertEqual(Guard(self.config).step(10, [], None, None)[0], LAND)

    def test_history(self):
        guard = Guard(self.config)
        self.assertEqual(self.step(guard), PROCEED)
        self.assertEqual(self.step(guard, now=10.1, commands=[]), PROCEED)
        self.assertEqual(self.step(guard, now=10.5, commands=[]), STOP_HOLD)
        self.assertEqual(self.step(guard, now=10.4), LAND)  # position time went backwards too
        self.assertEqual(self.step(guard, now=11, commands=[Command(10.9, "s1", source="b")]), STOP_HOLD)
        self.assertEqual(self.step(guard, now=12), STOP_HOLD)
        fresh = Guard(self.config)
        self.step(fresh)
        self.assertEqual(self.step(fresh, now=10.1, commands=[Command(9.95, "s1", source="nav")]), STOP_HOLD)


def box(center, size, yaw=0.0, name="b"):
    return dict(id=name, type="box", center=center, size=size, yaw=yaw)


class Clearance(unittest.TestCase):
    def test_closed_forms(self):
        world = clearance.World([box([2, 0, 0], [1, 1, 1])])
        for point, expected in (((0, 0, 0), 1.2), ((2, 0, 2), 1.3), ((0, 1.5, 0), math.hypot(1.5, 1) - 0.3),
                                ((0, 0, 1.7), math.hypot(1.2, 1.0))):
            self.assertAlmostEqual(world.signed(point, 0.3, 0.2)[0], expected)
        self.assertLess(world.signed((2, 0, 0), 0.3, 0.2)[0], 0)
        turned = clearance.World([box([0, 2, 0], [1, 0.2, 1], math.pi / 2)])
        self.assertAlmostEqual(turned.signed((0, 0, 0), 0.3, 0.2)[0], 1.2)
        post = clearance.World([dict(id="p", type="cylinder", center=[3, 4, 0], radius=1, height=2)])
        self.assertAlmostEqual(post.signed((0, 0, 0), 0.3, 0.2)[0], 3.7)

    def test_thin_obstacle_between_samples(self):
        world = clearance.World([box([5.0003, 0, 0], [0.001, 1, 1], name="sheet"),
                                 box([0, 9, 0], [1, 1, 1], name="far")])
        result = world.minimum(lambda t: (t, 0, 0), 10.0, 1.0, 0.0, 0.1)
        self.assertEqual(result["collider"], "sheet")
        self.assertLessEqual(result["lower_bound_m"], 0.0)
        self.assertGreater(result["lower_bound_m"], -0.01)
        passing = clearance.World([box([5, 1, 0], [0.01, 1, 1])])
        result = passing.minimum(lambda t: (t, 0, 0), 10.0, 1.0, 0.3, 0.1)
        self.assertAlmostEqual(result["lower_bound_m"], 0.2, delta=0.003)


class Independence(unittest.TestCase):
    def test_only_evaluator_and_study_see_the_colliders(self):
        for path in Path(__file__).parent.glob("*.py"):
            if path.name in ("clearance.py", "study.py") or path.name.startswith("test_"):
                continue
            text = path.read_text(encoding="utf8")
            self.assertNotIn("colliders", text, path.name)
            self.assertNotIn("import clearance", text, path.name)
        source = Path(clearance.__file__).read_text(encoding="utf8")
        for module in ("occupancy", "planner"):
            self.assertNotIn(f"import {module}", source)
            self.assertNotIn(f"from {module}", source)


if __name__ == "__main__":
    unittest.main()

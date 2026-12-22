import unittest

import numpy as np

import evade
import motion
import planner
from occupancy import VoxelMap


class Escape(unittest.TestCase):
    def setUp(self):
        self.nav = planner.Planner(VoxelMap(), z_bounds=(1.2, 2.6))
        self.origin = np.array([0., 0., 1.8])
        self.forward = np.array([1., 0., 0.])
        self.rest = planner.Trajectory([], self.origin)
        self.track = motion.Track(0., np.array([1.6, -.1]), np.array([-.9, 0.]), .2, .05)

    def open_leg(self, direction):
        for t in np.linspace(0., 1., 50):
            self.nav.map.declare_free(planner.overlapped(.1, self.origin + t*direction,
                                                        self.nav.radius+.02, self.nav.half+.02))

    def choose(self):
        return evade.choose(self.nav, [self.track], 0., self.rest, 0., self.forward)

    def test_unknown_side_and_wing_hit_refused(self):
        self.open_leg(np.zeros(3))
        stay = self.choose()
        self.assertEqual(stay.kind, "brake")
        self.assertTrue(stay.mapped)
        self.assertLess(stay.gap, 0)
        self.open_leg(np.array([0., 1., 0.]))
        turn = self.choose()
        self.assertEqual(turn.kind, "left")
        self.assertGreater(turn.gap, stay.gap)
        self.assertEqual(turn.gap, self.choose().gap)
        np.testing.assert_array_equal(turn.path.end, self.choose().path.end)
        self.nav.map.update(set(), {self.nav.map.key([.38, .4, 1.8])})
        self.assertFalse(evade.mapped(self.nav, turn.path))
        self.assertEqual(self.choose().kind, "brake")

    def test_vertical_extent_and_bounds(self):
        self.open_leg(evade.UP)
        self.track.extent = (-np.inf, 1.9)
        choice = self.choose()
        self.assertEqual(choice.kind, "climb")
        self.assertLessEqual(choice.path.end[2], 2.6)
        self.assertFalse(evade.mapped(self.nav, planner.profile(
            [self.origin, self.origin+evade.UP], self.nav.limits)))

    def check_limits(self, path, initial):
        limits = self.nav.limits
        state = initial
        for dt, p, v, a, j in path.pieces:
            self.assertLess(np.max(np.abs(np.array([p, v, a])-state)), 1e-8)
            self.assertLessEqual(np.linalg.norm(j), limits.jerk+1e-9)
            for u in np.linspace(0., dt, 9):
                self.assertLessEqual(np.linalg.norm(a+j*u), limits.accel+1e-9)
                self.assertLessEqual(np.linalg.norm(v+a*u+j*u*u/2), limits.speed+1e-9)
            state = np.array([p+v*dt+a*dt**2/2+j*dt**3/6, v+a*dt+j*dt**2/2, a+j*dt])
        self.assertLess(np.max(np.abs(state-np.array([path.end, path.end*0, path.end*0]))), 1e-8)

    def test_moving_choices_and_interrupted_turns(self):
        limits = self.nav.limits
        route = planner.profile([self.origin, self.origin+2*self.forward], limits)
        for t in (.1, .45, .7, 1., route.duration-.1):
            stop = evade.brake(route, t, limits)
            for kind, path in evade.options(self.nav, route, t, self.forward, stop):
                self.check_limits(path, route.state(t)[:3])
                if kind in ("left", "retreat"):
                    for u in (.3, .65, 1.):
                        self.check_limits(evade.brake(path, u, limits), path.state(u)[:3])

    def test_between_samples_and_unknown_fallback(self):
        self.assertFalse(self.choose().mapped)
        self.assertLess(evade.clearance([self.track], 0., self.nav, self.rest), 0.)
        self.assertGreater(evade.clearance([self.track], 0., self.nav, self.rest, horizon=.1), 0.)

    def test_head_on_confirmation_and_long_exit(self):
        # Early braking is allowed, but an uncertain distant track needs support.
        state = evade.EscapeState()
        for i in range(3):
            t = i/10
            track = motion.Track(t, np.array([3.5-.7*t, .12]), np.array([-.7, 0.]), .4, .25)
            state.observe([track])
            entry, threat = state.threat(self.rest, t, self.nav, self.forward)
            self.assertEqual(threat is not None, i == 2)
        self.assertLess(entry, 4.5)
        # Simulate a side corridor revealed by the downward observation.
        path = evade.steer(self.rest, 0., self.nav.limits,
                           [np.array([0., -.43, .2]), np.array([0., -.5, 0.])], 1.55)
        for u in np.linspace(0., path.duration, 100):
            self.nav.map.declare_free(planner.overlapped(.1, path.position(u),
                                                        self.nav.radius+.04, self.nav.half+.04))
        choice = evade.choose(self.nav, [track], t, self.rest, 0., self.forward, side=-1)
        self.assertEqual(choice.kind, "right")
        self.assertLess(choice.path.end[1], -1.)
        self.assertTrue(evade.mapped(self.nav, choice.path))

    def test_overtake_keeps_distance_from_rear(self):
        rear = motion.Track(0., np.array([-2.6, .05]), np.array([.95, 0.]), .4, .3)
        state = evade.EscapeState()
        state.observe([rear])
        self.open_leg(np.array([.4, 0., -.4]))
        choice = evade.decide(self.nav, [rear], 0., self.rest, 0., self.forward,
                              "hold", set(), True, state)
        self.assertGreater(choice.path.end[0], self.origin[0])
        self.assertLess(choice.path.end[2], self.origin[2])
        self.assertTrue(evade.mapped(self.nav, choice.path))
        self.assertNotEqual(state.side, 0)

    def test_parallel_motion_only_brakes(self):
        self.open_leg(self.forward)
        self.open_leg(np.array([0., -1., 0.]))
        state = evade.EscapeState()
        route = planner.profile([self.origin, self.origin+self.forward], self.nav.limits)
        for i in range(6):
            t = i/10
            track = motion.Track(t, np.array([-1.2+t, 1.4]), np.array([1., -.04]), .4, .45)
            state.observe([track])
            choice = evade.decide(self.nav, [track], t, route, .1, self.forward,
                                  "go", set(), True, state)
            self.assertEqual(choice.kind, "brake")
            self.assertIsNone(evade.decide(self.nav, [track], t, self.rest, 0., self.forward,
                                           "hold", set(), True, state))

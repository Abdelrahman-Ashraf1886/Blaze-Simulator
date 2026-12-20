"""Pure controller and reference checks for the SITL comparison."""
import unittest
from position_trials import PositionTrial
from px4_square import reference


class Trials(unittest.TestCase):
    def test_square_returns_to_home_and_holds(self):
        for t, expected in [(0, [0, 0, 0]), (8, [0, 0, -3]), (28, [0, 0, -3]),
                            (40, [10, 0, -3]), (57, [10, 10, -3]), (74, [0, 10, -3]),
                            (91, [0, 0, -3]), (96, [0, 0, -3])]:
            position, velocity = reference(t)
            self.assertEqual(list(position), expected)
            self.assertEqual(list(velocity), [0, 0, 0])

    def test_simulation_clock_and_bounds(self):
        for name in ("pid", "smc", "stsmc"):
            law = PositionTrial(name)
            vel = [.3, .4, .1]
            self.assertEqual(law.velocity(-1, [0]*3, vel, [0]*6), [0]*3)
            self.assertEqual(law.velocity(0, [0]*3, vel, [0]*3 + vel), vel)
            out = law.velocity(.02, [20., -20., 0.], vel, [0]*3 + vel)
            for x, y in zip(out, [.9, -.2, .1]):
                self.assertAlmostEqual(x, y)
            for t in [.01, .5]:
                with self.assertRaises(ValueError):
                    law.velocity(t, [0]*3, vel, [0]*6)
            with self.assertRaises(ValueError):
                law.velocity(.04, [0]*3, vel, [float("nan")]*6)


if __name__ == "__main__":
    unittest.main()

import json
import unittest
from concurrent.futures import ThreadPoolExecutor

import numpy as np

import s03_neurobem_aero as aero
from s03_output import BINARY, S03

CONFIG = json.loads((S03 / "neurobem-aero.json").read_bytes())


def segment(config, scale, vz):
    rng = np.random.default_rng(3)
    shaft = rng.uniform(900, 1500, (400, 4))
    rows = np.hstack([shaft, np.zeros((400, 2)), np.full((400, 1), vz), np.zeros((400, 3))])
    s = dict(records=rows.astype("<f8").tobytes(), target=np.zeros(400), x=(shaft ** 2).sum(1))
    s["target"] = aero.replay(BINARY, config, scale, s)[0]
    return s


class AeroAblation(unittest.TestCase):
    def test_combinations_switch_only_the_named_effects(self):
        models = aero.combinations(CONFIG)
        self.assertEqual(len(models), 8)
        on = lambda name: {k for k in aero.EFFECTS.values() if k in models[name]["aero"]}
        self.assertEqual(on("plain"), set())
        self.assertEqual(on("descent only"), {"descent"})
        self.assertEqual(on("all minus descent"), {"advanceRatio", "dynamicInflow"})

    def test_forward_flight_adds_one_switch(self):
        models = aero.with_forward_flight(aero.combinations(CONFIG))
        on = models[aero.FORWARD]["aero"]
        self.assertTrue(on.pop("forwardFlight"))
        self.assertEqual(on, models["all"]["aero"])
        self.assertNotIn("forwardFlight", CONFIG["aero"])

    def test_plain_replay_is_the_quadratic(self):
        s = segment(aero.combinations(CONFIG)["plain"], 2e-6, 5.0)
        np.testing.assert_allclose(s["target"], 2e-6 * s["x"], rtol=1e-12)

    def test_climb_lowers_thrust_and_refit_recovers_the_scale(self):
        config = aero.combinations(CONFIG)["all"]
        s = segment(config, 2.1e-6, 4.0)
        self.assertLess(s["target"][100:].mean(), 2.1e-6 * s["x"][100:].mean())
        with ThreadPoolExecutor(2) as pool:
            self.assertAlmostEqual(aero.refit(pool, BINARY, config, 1.9e-6, [s]) / 2.1e-6, 1, places=6)


if __name__ == "__main__":
    unittest.main()

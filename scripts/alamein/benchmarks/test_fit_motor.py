"""Run with python3 -B scripts/alamein/benchmarks/test_fit_motor.py after npm ci."""

import json
import math
from pathlib import Path
import subprocess
import tempfile
import unittest

from fit_motor import ROOT, catalog, imported

# Read the workshop's actual preset pairing and fit. No HTTP listener.
WORKSHOP = """
import {createServer} from 'vite'
import seed from './database/seed/components.v1.json' with {type:'json'}
const app = await createServer({
  configFile:false, server:{middlewareMode:true, watch:null, hmr:false},
  optimizeDeps:{noDiscovery:true}, logLevel:'error'
})
try {
  const {DRONE_PRESETS} = await app.ssrLoadModule('/src/features/projects/preset-definitions.ts')
  const {fitPair} = await app.ssrLoadModule('/src/domain/propulsion.ts')
  const find = id => seed.components.find(c => c.id === id)
  const result = {}
  for (const p of DRONE_PRESETS.filter(p => p.frameType === 'quad-x')) {
    const {kT,kQ,kQMethod} = fitPair(find(p.motor), find(p.propeller), 14.8)
    if (kQMethod !== 'motor-current') throw Error('Review torque source')
    const summary = fit => [fit.k, fit.rmsError, fit.maxAbsError]
    result[p.id] = [summary(kT), summary(kQ)]
  }
  const { PX4_ROTORS } = await app.ssrLoadModule('/src/three/frame-geometry.ts')
  console.log(JSON.stringify({fits: result, rotors: PX4_ROTORS['quad-x']}))
} finally { await app.close() }
"""

HEADER = "rpm,thrust_n,torque_nm\n"
DATA = "60,1,0.01\n120,4,0.04\n180,9,0.09\n"


class MotorFit(unittest.TestCase):
    def test_workshop(self):
        workshop = json.loads(subprocess.check_output(
            ["node", "--input-type=module", "-e", WORKSHOP], cwd=ROOT, timeout=30))
        spec = json.loads((ROOT / "documentation/alamein/quad_x.yaml").read_text(encoding="utf8"))
        for i, (channel, hub, mount) in enumerate(zip(
                spec["channels"], spec["vehicle"]["motors"], workshop["rotors"], strict=True), 1):
            self.assertEqual(channel, dict(channel=i, partId=hub["partId"], location=mount["name"]))
            self.assertEqual(hub["spin"], mount["spin"])
            x, y, _ = hub["position"]
            length = math.hypot(x, y)
            self.assertAlmostEqual(x / length, mount["x"], places=6)
            self.assertAlmostEqual(y / length, -mount["y"], places=6)
        actual = workshop["fits"]
        for pair in catalog()["fits"]:
            for preset in pair["presets"]:
                for key, reference in zip(("kT_N_s2", "kQ_Nm_s2"), actual.pop(preset), strict=True):
                    for field, value in zip(("k", "rms_relative", "max_abs_relative"), reference, strict=True):
                        self.assertTrue(math.isclose(pair[key][field], value, rel_tol=1e-12))
        self.assertFalse(actual)

    def test_direct_csv(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rotor.csv"
            path.write_text(HEADER + DATA)
            result = imported(path, "synthetic")["fits"][0]
            for key, value in (("kT_N_s2", 1), ("kQ_Nm_s2", 0.01)):
                self.assertAlmostEqual(result[key]["k"], value / math.tau**2)
                self.assertLess(result[key]["max_abs_relative"], 1e-12)

    def test_invalid_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "bad.csv"
            for content in [HEADER, DATA, HEADER.replace("_n,", "_gf,") + DATA,
                            HEADER + DATA.replace("180", "60"),
                            *(HEADER + DATA + row for row in ("30,nan,1", "inf,1,1", "3,1,0",
                                                               "-4,1,1", "3,1", "3,1,1,1"))]:
                path.write_text(content)
                with self.subTest(data=content), self.assertRaises(ValueError):
                    imported(path, "synthetic")
            path.write_text(HEADER + DATA)
            with self.assertRaises(ValueError):
                imported(path, "  ")


if __name__ == "__main__":
    unittest.main()

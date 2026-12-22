"""Independent unit fixtures for the P07 electrical and failsafe audit."""
from types import SimpleNamespace as Msg
import unittest

import numpy as np

from arducopter_electrical import drift, electrical
from arducopter_score import low_pack_response


def params(**fields):
    return [Msg(Name=k, Value=v) for k, v in fields.items()]


class BatteryReceipt(unittest.TestCase):
    def setUp(self):
        # Five 10 Hz snapshots of a rising load, even spacing, 2 ms transport.
        self.t = np.arange(1, 251) * .002
        current = 1 + self.t * 10
        self.samples = np.column_stack([10 - .05 * current, current])
        self.battery = dict(capacityC=18720, openCircuitVoltageV=10, internalResistanceOhm=.05)
        self.log = dict(PARM=params(BATT_CAPACITY=5200, BATT_MONITOR=4),
                        ARM=[Msg(TimeUS=70000), Msg(TimeUS=415000)], BAT=[])
        charge, energy = 1., 2.
        for index in range(24, 250, 50):
            volts, amps = self.samples[index]
            charge += amps * .1 / 3.6
            energy += amps * volts * .1 / 3600
            self.log["BAT"].append(Msg(Inst=0, TimeUS=(index+2)*2000, H=1, Volt=volts, Curr=amps,
                                       CurrTot=charge, EnrgTot=energy))

    def run_check(self, legacy=False):
        return electrical(self.t, self.samples, self.battery, self.log, legacy)

    def test_sampling_difference_and_legacy_capacity(self):
        result = self.run_check()
        self.assertEqual(result["batSamples"], 5)
        self.assertEqual(result["maxAbsCurrentErrorA"], 0)
        self.assertAlmostEqual(result["chargeMah"]["firmware"], 4 * .1 * 4 / 3.6)
        self.assertAlmostEqual(result["chargeMah"]["json500Hz"], .4 * 3.51 / 3.6)
        self.log["PARM"][0].Value = 3300
        with self.assertRaisesRegex(ValueError, "capacity"):
            self.run_check()
        self.assertFalse(self.run_check(True)["capacityMatched"])

    def test_fixed_clock_and_health(self):
        for record in self.log["BAT"]:
            record.TimeUS -= 2000
        with self.assertRaisesRegex(ValueError, "fixed delay"):
            self.run_check()
        self.log["BAT"].pop(2)
        with self.assertRaisesRegex(ValueError, "missing"):
            self.run_check()

    def test_detect_voltage_and_meter_errors(self):
        self.samples[0, 0] += .1
        with self.assertRaisesRegex(ValueError, "load line"):
            self.run_check()
        self.samples[0, 0] -= .1
        self.log["BAT"][-1].EnrgTot += .01
        with self.assertRaisesRegex(ValueError, "accumulation"):
            self.run_check()


class FaultEvidence(unittest.TestCase):
    def test_autonomous_land_requires_continuous_low_voltage_and_firmware_reason(self):
        log = dict(PARM=params(BATT_MONITOR=4, BATT_FS_VOLTSRC=0, BATT_LOW_MAH=0, BATT_LOW_VOLT=9.6,
                               BATT_LOW_TIMER=10, BATT_FS_LOW_ACT=1),
                   BAT=[Msg(Inst=0, H=1, TimeUS=50000000 + i*100000, Volt=10. if i < 3 else 9.3)
                        for i in range(104)],
                   MSG=[Msg(TimeUS=60300000, Message="Battery Failsafe")],
                   ERR=[Msg(TimeUS=60300000, Subsys=6, ECode=1)])
        land = Msg(TimeUS=60300000, Rsn=4)
        self.assertEqual(low_pack_response(log, land)["lowToLandS"], 10)
        with self.assertRaisesRegex(ValueError, "autonomous"):
            low_pack_response(log, Msg(TimeUS=60300000, Rsn=2))
        log["BAT"][30].Volt = 9.7
        with self.assertRaisesRegex(ValueError, "sustained"):
            low_pack_response(log, land)
        log["BAT"].pop(30)
        with self.assertRaisesRegex(ValueError, "sustained"):
            low_pack_response(log, land)

    def test_decompose_level_drift_and_late_fix(self):
        t = np.arange(31)/10
        pos = np.column_stack([t, -2*t, 0*t])
        samples = np.tile([10, 1, 1, 0, 0, 0, 1, -2], (len(t), 1))
        log = dict(XKF1=[Msg(C=0, TimeUS=i*100000, Roll=0, Pitch=0) for i in range(31)], MSG=[])
        info = dict(noFixS=0., landModeS=1., fixRestoredS=2.)
        result = drift(t, pos, samples, log, info, 30)
        self.assertEqual(result["initialVelocityNE_m"], [1, -2])
        self.assertEqual(result["residualNE_m"], [0, 0])
        with self.assertRaisesRegex(ValueError, "timeline"):
            drift(t, pos, samples, log, info, 19)


if __name__ == "__main__":
    unittest.main()

"""Timing and negative controls without a sidecar. Run flight_pair.py for the real plant."""
import unittest

import flight_pair as fp


class FlightPairTests(unittest.TestCase):
    def test_hold_begins_at_packet_expiry_and_recovery_uses_fresh_input(self):
        slots = {tick: (source, cmd) for tick, source, cmd in fp.profile(200)}
        self.assertEqual(slots[13480], slots[13660])
        self.assertEqual(slots[13680], (13480, fp.HOLD))
        self.assertEqual(slots[14480], (13480, fp.HOLD))
        self.assertEqual(slots[14500], (14500, fp.HOLD))
        self.assertEqual(slots[17500][1]['command']['type'], 'land')

    def test_batching_preserves_commands_at_each_tick(self):
        for timeout in (None, 200):
            expected = [cmd for _, _, cmd in fp.profile(timeout) for _ in range(fp.TX)]
            for size in (7, 33, 100):
                steps = list(fp.session(timeout, size))[1:-1]
                self.assertTrue(all(0 < c['steps'] <= size for c in steps))
                actual = [c['setpoint'] for c in steps for _ in range(c['steps'])]
                self.assertEqual(len(actual), fp.END)
                self.assertEqual(actual, expected)
        with self.assertRaises(ValueError):
            list(fp.session(200, 101))

    def test_held_age_and_exact_delivery_boundary(self):
        for tick, expected in [(70, (None, None)), (71, (1, 71)), (270, (1, 71)),
                               (271, (201, 271))]:
            self.assertEqual(fp.expected_timing(tick, 200, 70), expected)

    def test_reject_corrupt_delivery_and_bad_landing(self):
        # Synthetic validation inputs only. The plant test generates its own rows.
        rows = []
        for t in range(0, fp.END + 1, 10):
            gps = fp.expected_timing(t, 200, 70)
            baro = fp.expected_timing(t, 40, 16)
            z = 1.52 if 1000 < t < fp.LAND else .02
            rows.append((t, 0, 0, z, 0, z if t >= 71 else None, 101325 if t >= 17 else None,
                         *gps, *baro))
        hold = dict(autoMode='hold', landState=dict(landed=False))
        final = dict(autoMode='land', commandFinished=True, landState=dict(landed=False, groundContact=True))
        snapshots = {13000: hold, fp.LAND: hold, fp.END: final}
        with self.assertRaisesRegex(ValueError, 'Landing'):
            fp.validate(rows, snapshots)
        final['landState']['landed'] = True
        self.assertEqual(fp.validate(rows, snapshots)['gps_samples'], 138)
        rows[8] = (*rows[8][:8], 80, *rows[8][9:])
        with self.assertRaisesRegex(ValueError, 'GPS timestamp'):
            fp.validate(rows, snapshots)

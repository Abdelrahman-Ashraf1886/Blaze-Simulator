# P08 · Field kit

**No field item is closed by this page.** It lists what to measure, how well and in what format, so T08.1–T08.5 and T08.8 can be scored the day an aircraft and a bench are available. The [scorer](../../scripts/alamein/benchmarks/phase8.py) accepts nothing else, and its [tests](../../scripts/alamein/benchmarks/test_phase8.py) use generated signals only.

## Rules

1. Write the plan file and publish its SHA-256 **before** opening the validation log. The scorer refuses a changed plan, a repeated session ID and identical input files.
2. Split by session (day, pack and setup), never by samples of one flight. Calibrate on one set and score once on the other.
3. Instrument uncertainty should be at most a quarter of the acceptance limit (a common 4:1 test ratio, an engineering choice). The table applies it.
4. Mark two physical events visible in both logs, one before and one after the window. They set clock offset and drift.
5. Bench work runs with propellers removed unless thrust is measured, behind a guard, with an independent power cut.

| Test | Limit | Measure | Largest instrument uncertainty | CSV columns after `time_s` |
| --- | --- | --- | --- | --- |
| T08.1 hover | 5% | Motor command as duty, all-up mass, pack voltage at the ESC | 1.25% of duty after ESC calibration, 1% of mass | `command` |
| T08.2 rise | 10% | Shaft speed for an upward step between steady plateaus, thrust at 10 or more points up to saturation | 2.5% of the rise time. For a 40 ms rise that is 1 ms, so log at 1 kHz or faster | `rpm` |
| T08.3 rates | 10% NRMSE per axis | Body rates and heading for identical setpoints, firmware build and gains | 2.5% of the step size | `roll_radps`, `pitch_radps`, `yaw_radps`, `heading_rad` |
| T08.4 charge | 10% | Pack current and voltage over the whole flight, plus recharge as a cross-check | 2.5% of current after shunt calibration | `current_a`, `voltage_v` |
| T08.5 trajectory | Set in the plan | External position of the centre of mass, with the marker lever arm corrected | A quarter of `position_limit_m`, entered as `accuracy_m` | `x_m`, `y_m`, `z_m`, `vx_mps`, `vy_mps`, `vz_mps`, `heading_rad` |
| T08.8 board | See [board bench](board-bench.md) | Voltage, current and temperature at the same pads | See that page | Not scored by `phase8.py` |

For the copper heating option also record the board temperature at two currents until steady. Thermal resistance is the steady rise divided by the loss. Heat capacity is the loss divided by the initial slope. Both are inputs of `boardThermal` and are assumed today.

## How many flights

To show with 95% confidence and 80% power that the mean error is inside a limit, use n ≥ ((1.645 + 0.842) · s / m)². Here s is the flight-to-flight standard deviation of the error and m is the margin left between the expected error and the limit. With s = 3% and m = 2%, n = 14 flights. Estimate s from the calibration sessions. The formula uses the normal approximation, so add two flights for small n.

## Plan template

```json
{
  "test": "power",
  "vehicle": "airframe, motors, propellers, all-up mass",
  "firmware": "name, version, build hash, parameter file hash",
  "conditions": "wind, temperature, pack age and rest voltage",
  "uncertainty": "instrument, calibration date and expanded uncertainty",
  "event": "the two physical events used for the clocks",
  "calibration_sessions": ["2027-01-10-a"],
  "validation_session": "2027-01-12-a",
  "reference_frame": "NED/FRD",
  "max_gap_s": 0.02,
  "window_s": [0, 60],
  "clock_pairs_s": [[12.31, 0.0], [84.02, 71.7]]
}
```

`hover`, `rates` and `trajectory` also need `"matched_controls": true`. `hover` needs `"matched_load_voltage": true`. `trajectory` needs `position_source`, `reference_point` set to `centre_of_mass`, `position_limit_m` and, for an external reference, `accuracy_m`.

```sh
sha256sum plan.json    # publish this first
python3 -B scripts/alamein/benchmarks/phase8.py plan.json DIGEST flight.csv simulation.csv ../result
```

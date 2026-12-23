# P08 electrical measurements

## External converter check

[Texas Instruments PMP21939, TIDT142, Table 6](https://www.ti.com/lit/ug/tidt142/tidt142.pdf) supplies six measured operating points for the LM63635 converter at approximately 12 V input and nominal 5 V output. We used the **90% constant efficiency** assumption from the [existing application test](../../tests/e2e/board.spec.ts) for all six points. The [reproducible results](evidence/P08/ti-pmp21939.json) report prediction minus measurement.

| Quantity | Largest absolute difference | Load |
| --- | ---: | ---: |
| Regulated voltage assumption | 17.6 mV | 0.0638 A |
| Predicted input current | 19.3102 mA | 1.801 A |
| Efficiency assumption | 2.007888 percentage points | 1.801 A |

The diagnostic passes each measured input voltage and output current through the desktop board solver. The demo board acts as a constant-current load downstream of the regulator. We compare at the regulator pins, before any losses in that demo circuit. We recompute efficiency from measured input and output power and check it against TI’s printed efficiency column. The model holds voltage and efficiency fixed, so it misses the observed load dependence. Neither assumption was fitted here. The last published row exceeds the 2.85 A application current in Table 1. It is retained for reproducibility.

**T08.8 remains unverified.** This retrospective diagnostic uses a different board. The table lacks the required copper temperatures and instrument uncertainty. It cannot establish accuracy for a particular manufactured PCB. Neither the simulated demo rails nor the temperature supplied to that downstream model are physical measurements.

From the repository root with Node dependencies installed, KiCad 10 and Poppler available, run the following. The test pins the source PDF digest and reads only page 5. Supply a clean, previously unused import directory.

```sh
tools=scripts/alamein/boards
mkdir ../ti-board
/usr/bin/python3 -B "$tools/import_board.py" "$tools/demo.kicad_pcb" ../ti-board
curl -fLsS https://www.ti.com/lit/ug/tidt142/tidt142.pdf -o ../tidt142.pdf
python3 -B "$tools/bench_compare.py" ti ../ti-board/board.json ../tidt142.pdf > ../ti-result.json
cmp ../ti-result.json documentation/alamein/evidence/P08/ti-pmp21939.json
python3 -B "$tools/test_bench_compare.py" -v
```

## Same-revision board validation

Use `board.json` from the actual CAD import. Record the source digest, assembly revision, physical specimen, test session and instrument calibration records. Identify all sessions used in tuning. Reserve a separate holdout session and at least two distinct load configurations. Measure simultaneously at the registered input and every output pad pair, including individual return pads. With a converter, use the upstream supply as the input measurement boundary. Record copper temperature at each steady operating point.

Create a plan before opening the holdout data. The **example** below uses the demo file's source digest and illustrative tolerances. Replace the IDs, cases, absolute instrument bounds and acceptance limits to match the actual hardware and test requirements. Each case is a [BoardPowerCase](../../src/domain/board-power.ts), including the optional stack, mesh and converter settings where used.

```json
{
  "sourceSha256": "344257e8244f29c0cd72115c74e62b1c54b1a0aa22ff0584f60d46b6625541fe",
  "specimen": "example-revA-01",
  "session": "example-test-2",
  "calibrationSessions": ["example-test-1"],
  "instruments": "example-calibration-record",
  "bounds": {"voltageV": 0.001, "currentA": 0.001, "tempC": 0.2},
  "limits": {"inputV": 0.01, "inputA": 0.02, "outputV": 0.02, "outputA": 0.02, "tempC": 1, "efficiencyPp": 0.5},
  "cases": {
    "low": {"voltageV": 16, "copperUm": 35, "tempC": 20, "positivePad": "J1.1", "returnPad": "J1.2",
            "loads": [{"positivePad": "J2.1", "returnPad": "J2.2", "currentA": 1}]},
    "high": {"voltageV": 16, "copperUm": 35, "tempC": 20, "positivePad": "J1.1", "returnPad": "J1.2",
             "loads": [{"positivePad": "J2.1", "returnPad": "J2.2", "currentA": 5}]}
  }
}
```

```sh
python3 -B "$tools/bench_compare.py" freeze board.json plan.json > registered.json
```

Archive this file and its `registration` digest independently with a timestamp **before measurement**. Freeze binds the plan, normalized board and predictions. The scoring command recalculates the predictions and verifies the supplied digest before reading observations. This detects changes since registration. The digest alone cannot prove chronology, physical provenance or independent acquisition.

Prepare `observations.json` with the same `sourceSha256`, `specimen`, `session`, `instruments` and all case names. Each case contains measured `inputV`, `inputA`, `tempC` and an `outputs` array in the plan's order. Each output contains `positivePad`, `returnPad`, `voltageV` and `currentA`. Report numerical readings in volts, amperes and degrees Celsius.

```sh
python3 -B "$tools/bench_compare.py" score board.json plan.json "$REGISTERED_DIGEST" observations.json > result.json
```

The scorer computes efficiency as 100 times the sum of terminal powers divided by input power. The minimum uses each output at its lower voltage and current bound and input at its upper bounds. The maximum reverses these choices. Use conservative common absolute bounds covering every instrument and range. Each error interval subtracts the measured interval from the frozen prediction. Voltage and current setpoints and temperature are checked along with terminal voltage and efficiency. There is no correction to the model after opening the holdout data. The intervals cover measurement uncertainty only.

All intervals must fit entirely inside their predeclared limits for exit 0. Any interval wholly outside its limit fails. An interval crossing a limit is inconclusive. Both outcomes exit 1. Invalid submissions exit 2. Retain the original raw traces, calibration records, registered file and report together.

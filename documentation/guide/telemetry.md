# Telemetry, replay and reports

## Record and replay

1. In **Flight Simulator**, tick **Record this flight** before **Start flight**. Press **F** during the flight and open **Recording** to see live graphs. **Settings → Recording → Record runs** controls the default for flights, scenarios, and step tests.
2. End the run. Open **Telemetry** and select the run by its title. Use **Refresh runs** if needed.
3. In **Replay**, use **Play**, drag the position slider, or use **Previous sample** and **Next sample**. Playback uses saved poses when present. In a wide window the replay stays in view beside the graphs while you scroll. **Recording details** holds the versions, sample period and state hash. An incomplete or damaged file can end at the last intact sample. [Flight recording controls](../../src/features/flight/FlightPage.tsx#L456) · [Recording default](../../src/features/settings/SettingsSections.tsx#L202) · [Run list](../../src/features/telemetry/TelemetryPage.tsx#L238) · [Replay controls](../../src/features/telemetry/ReplayPanel.tsx#L81)

![Saved-run details, replay controls, and comparison selector](../screenshots/guide/telemetry.png)

## Verify and compare

- Choose **Verify** to rerun the recorded inputs in a separate engine and check the final state hash. Verification requires a complete recording with the matching engine and protocol versions. Playback uses saved samples, so it can still work when an older run **cannot verify**. [Verify button](../../src/features/telemetry/VerifyPanel.tsx#L53) · [Requirements](../adr/0011-telemetry-recording-and-sensor-models.md#L12) · [Upgrade behaviour](../release/README.md#L36)
- Under **Graphs**, choose a **Starting layout** or use **Add graph** and choose channels. Pick a second recording under **Compare with**. Use **Align by → Run start** to compare elapsed times, or **Selected moments** to match one moment from each run. The page lists channels missing from either run. [Graph and comparison controls](../../src/features/telemetry/RunGraphs.tsx#L201)

## Compare with a real flight

1. In **Telemetry**, open **Measured flights** and choose the project. Enter a name and reason, then **Save aircraft version**. This records the build the flight was made with.
2. Choose **Import flight log** and pick a PX4 `.ulg` file or a `.csv` file. CSV headers need units, such as `time [s]`.
3. Choose a **Channel**. Values marked **Autopilot estimate** are what the autopilot believed, which can differ from the true motion.
4. Under **Compare with a simulated run**, choose a run and a quantity. Set the **Time offset** until the two flights line up, then **Save offset**. Shaded stretches are left out of the errors.
5. **Export snapshot** saves the version and its logs in one file. **Open snapshot** shows it read-only on any computer with the app.

![A flight log compared with a simulated hover](../validation/S02/measured-comparison-1600x1000.png)

## Save a CSV or PDF

- Click **Export CSV** and choose a destination. **Mode names instead of codes** changes how modes are written. **Run details as comment lines** adds metadata at the top of the file. [CSV controls](../../src/features/telemetry/TelemetryPage.tsx#L69)
- Open **Report** from the selected run. Review the recorded build, conditions, controller settings, graphs, metrics and model limits. Click **Save as PDF** and choose a destination. The report uses the settings sent when the run was recorded. [Report link](../../src/features/telemetry/TelemetryPage.tsx#L137) · [Report content](../../src/features/telemetry/report/ReportPage.tsx#L63) · [PDF control](../../src/features/telemetry/report/ReportPage.tsx#L143)

![Flight report with the Save as PDF control](../screenshots/guide/report.png)

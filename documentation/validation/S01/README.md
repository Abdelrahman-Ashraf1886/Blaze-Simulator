# S01 · Reproducible baseline

**Status: passed on Windows x64, 2026-12-27.** Every acceptance line in the [roadmap](../../ROADMAP.md) is met. The project closed this item without a review or a Linux run. Neither has been done.

| Field | Value |
| --- | --- |
| Owner | Abdelrahman Ashraf |
| Reviewer | Femony Medhat. Not reviewed |
| Commit | `15f9efa` with the uncommitted S01 and S11 changes. The dirty flag is in [the manifest](windows-x64/manifest.json) |
| Environment | Windows 11 x64, Rust 1.100.1, Node 26.14.0, Python 3.14.5, RTX 4050 Laptop |
| Lockfiles, input and world hashes | [manifest.json](windows-x64/manifest.json) · [rates.json](windows-x64/rates.json) |
| Seeds | The sweeps use no random input. The hover fixture stores its own |
| Feature flags | Suites and app engine: `engine-host/autopilot`. Sweeps: none |

## Commands

From a clean clone, with the [development tools](../../../README.md#develop-the-app) installed. The sweep also needs Matplotlib.

```sh
npm ci
npm run engine:test -- --no-fail-fast
npm run engine:test:app
npm run typecheck
npm run lint
npm test
npm run test:e2e
python -B scripts/validation/s01_rates.py --out documentation/validation/S01/windows-x64
```

Run the two Rust suites one after the other. They share `target/debug`, so a second build can replace the engine that the first is testing.

## Time step

![Error against a finer step](windows-x64/convergence.png)

The reference is the same model at 32 kHz (propulsion) or 16 kHz (loops). This measures time-step error. It says nothing about agreement with an aircraft.

| Worst error | 250 Hz | 500 Hz | 1000 Hz | 2000 Hz | Error left after doubling |
| --- | ---: | ---: | ---: | ---: | ---: |
| Rotor speed (rad/s) | 2.6e-3 | 1.5e-4 | 8.9e-6 | 5.5e-7 | 0.06 |
| Attitude loop, position (mm) | 4.49 | 2.14 | 1.02 | 0.47 | 0.47 |
| Attitude loop, tilt (deg) | 0.075 | 0.037 | 0.018 | 0.008 | 0.48 |
| Position loop, position (mm) | refused | 2.19 | 1.05 | 0.48 | 0.47 |
| Position loop, tilt (deg) | refused | 0.056 | 0.027 | 0.012 | 0.47 |

- Propulsion converges at fourth order and both control loops at first order.
- **The position loop cannot run at 250 Hz.** A 4 ms step does not divide its 10 ms estimator interval. The engine refuses it and a test now checks that.
- The app's scenario, step-test and sensor paths and the gyro filters are fixed at 1 kHz. They are not part of the sweep.
- The attitude run ends 53 mm from its height setpoint at every rate. It is still settling after 6 s, so this is not a time-step effect.

## Stock and desktop rebound

![First rebound at four rates](windows-x64/rebound.png)

A level drop from 480 mm with restitution 0.5 should rebound 120 mm. At 1 kHz the flat box reaches 65.69 mm on stock Rapier and 119.26 mm on the desktop solver, the same values as [KI-01](../../alamein/known-issues.md) on Linux. The [separate probe](windows-x64/known-issues.json) through the engine protocol agrees.

Stock makes one restitution pass per step. With several contact points, correcting one point disturbs the others, so the impact ends before all of them reach their rebound speed. The desktop build makes 32 passes and corrects friction in the last substep. [Solver study](../../alamein/rigid-body.md) · [K4 investigation](../k4-rebound.md)

The desktop solver has no finding in 16 drops across the four rates. Stock has at least one in every drop. [All values](windows-x64/contact.csv)

## Repeats

| Build | Runs | Result |
| --- | ---: | --- |
| Stock | 3 | identical, `8de65230dc0c…` |
| Desktop | 3 | identical, `4976283230af…` |

Without contacts, both solvers give identical traces. The 20 s hover ran twice on the desktop engine and ended both times on `a9e5e5fc53fd27b9`, the hash stored in the release fixture.

## Suites on Windows

| Suite | Passed | Failed | Not run |
| --- | ---: | ---: | --- |
| Rust, stock | 512 | 0 | 9 optional |
| Rust, desktop | 513 | 0 | 12 optional, 3 of them the new sweeps |
| Typecheck, lint | pass | 0 | |
| Baseline tools (Python) | 14 | 0 | T00.2 included, with the V8 kit |
| Vitest | 1,533 | 0 | See [this laptop](#known-behaviour-of-this-laptop) |
| Regression | 9 | 0 | 3 |
| Playwright desktop | 95 | 0 | 8: three need KiCad and Blender or a board file, three measure performance, one needs Unreal and one ArduPilot SITL |

The stock run finished before `position_loop_refuses_250_hz` was added, hence one test fewer.

## Failures found

Each was seen on this commit before it was changed.

| Failure | Cause | Now |
| --- | --- | --- |
| Vitest `scenario-protocol`: `scenario.run timed out`, in every full run | The app gave every engine request 3 s. A 60 s gust scenario takes 2.7 to 2.9 s on this idle laptop, and the health ping behind it had the same limit and would end a healthy engine | Fixed. Batch runs and requests queued behind them get 30 s, and no ping is sent during a run. [Test](../../../tests/unit/supervisor.test.ts) |
| Vitest `recording-format`, about 1 run in 20 | A rewritten recording could be read from a stale index | Fixed, see [S11](../S11/README.md) |
| Probe reported 119.26 mm for both solvers | `npm run engine:build` overwrites `target/release`, so both paths held the desktop engine | Build stock with its own `CARGO_TARGET_DIR` |
| Playwright `flight-live.spec.ts:150`, in 2 of 3 full runs: the friction field did not take focus | A reopened workshop draws the build in memory for about 5 ms, then clears and reloads it. A field link that landed in that gap lost its focus. Users could hit it too | Fixed. [A test](../../../tests/e2e/links.spec.ts) forces that timing and failed before the fix |
| Vitest `recording-format`: two tests together, in several full runs | One worker per thread kept the processor at 100%, and a test of about 1 s passed its 15 s limit. It then went on writing to the next test's file, which failed too | Fixed in the tests. Half as many workers, and the test keeps its own path. The limits are unchanged |
| Playwright `phase3-performance.spec.ts:154`: one library search took 297 ms, limit 250 | The search takes 2 to 7 ms. After a first launch the graphics process prepares its first drawings for 0.1 to 0.3 s and shows no frame meanwhile. The test started timing inside that | Fixed in the test. It waits for steady frames, counts that wait as part of opening the page, and keeps the 250 ms limit |

## Known behaviour of this laptop

- Antivirus scans can fail a Vitest run. Defender read 3.6 GB in 45 s and raised disk writes from 0.1 ms to as much as 109 ms. Database tests of about 0.3 s then passed their 15 s limit, once in the last six full runs. The last four were clean.
- In 1 of 30 repeats of the performance test, the screen updated about once a second for a few seconds and the test failed. The cause is not established. It did not return in 20 more repeats, 8,300 interactions in a loop, or the final full run. The test now logs the window state after a slow reading.

## V8 kit

`AAST_Alamein_V8 (1).zip`, SHA-256 `71dd48a39120431755cbd32bb636b3cfe3801d206d5a060b1d15716ba6c0ec90`, was found on a team laptop. It holds the Gazebo world, Blender file and meshes, and is not in this repository.

- All 1,240 colliders (1,075 boxes, 165 cylinders) match `src/domain/alamein-colliders.json` within 0.005 mm. The world's separate `terrain` collider was left out.
- 357,346 triangles and 163 textures, none missing. These are the totals the preflight expects.
- Both routes pass the clearance check: Engineering 537 samples, Portal 841.

The converted kit, `Blaze_Alamein_Starter.zip`, SHA-256 `04aca90c56f894d43325e05fec1bc942231eb5379508d0c43a717ace912e87e4`, was recovered the same way. Its colliders hold the same data as the app's.

**T00.2 passes on Windows.** The [preflight](windows-x64/preflight.json) accepts the kit and refuses it when one texture is renamed. This checks files only. No engine, Unreal or flight took part.

```sh
BLAZE_ALAMEIN_KIT=path/to/BlazeAlamein python -B -m unittest discover -s scripts/alamein/baseline
```

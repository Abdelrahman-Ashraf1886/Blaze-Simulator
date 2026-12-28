# S02 · Aircraft identity and replay

**Status: acceptance lines met on Windows x64, 2026-12-28.** Not reviewed by a second person and not run on Linux.

| Field | Value |
| --- | --- |
| Owner | not assigned |
| Reviewer | not assigned |
| Commit | `adf5900` (data) and the commit that adds this page (screens), both from `ac4cd02` |
| Environment | Windows 11 x64, Node 26.14.0, Electron from the lockfile |
| Real input | `square.ulg` and `outage.ulg`, PX4 SITL logs from the [Alamein evidence](../../alamein/evidence/px4/), stored gzipped in [tests/fixtures/ulog](../../../tests/fixtures/ulog/) |
| Seeds | No random input |

These are **simulated PX4 flights**. No log from a real aircraft has been imported yet.

## Commands

```sh
npx vitest run tests/unit/aircraft-replay.test.ts tests/unit/measured-log.test.ts tests/unit/measured-flights.test.ts
npx electron-vite build
npx playwright test tests/e2e/measured-flights.spec.ts --workers=1
```

## Acceptance

| Line | Result | Test |
| --- | --- | --- |
| Round-trip two builds without changing identity | Pass. Also after renaming, reordering parts and new internal IDs | `aircraft-replay` |
| Reject unknown units, missing channels and mismatched frames | Pass. The message names the column and row | `measured-log` |
| Plot aligned simulated and measured traces with gaps visible | Pass, in the app, against a recorded Balanced hover | `measured-flights.spec` |
| Never fill gaps with ground truth | Pass. Lines break at gaps and resets, and those stretches do not count in the errors | `measured-log`, `measured-flights` |

![Height from the log against a simulated hover](measured-comparison-1600x1000.png)

The two flights above are different missions, so the errors show that the comparison works. They do not measure the simulator's accuracy.

![A gap left empty and marked](measured-comparison-gap.png)

The run in this second picture is a made-up flat line with one missing second.

## Independent check

A separate Python reader, sharing no code with the importer, read both logs. Position after conversion from north-east-down agrees within 1e-9 m. Attitude agrees within 2.1e-7 on the forward and up axes. This script is not in the repository.

## Behaviour

- **Identity.** A SHA-256 over mass, balance, inertia, motor order and spin, board, propellers, battery, firmware, calibration and units. Missing facts are stored as unknown. A saved version cannot be changed.
- **Logs.** The original file is kept and its hash is checked before use. Only the time offset can change. The user sets it. Nothing estimates it.
- **Labels.** Each channel is marked measured, autopilot estimate or command. An estimate is not the true motion.
- **Errors.** Bias is simulated minus measured. Angles use the short way round.
- **Snapshot.** Opens as a new read-only project. A changed file is refused before anything is written.
- **Large logs.** Reading runs off the main process. A 23.6 MB generated log imported in 664 ms, and the longest pause of the main process was 17 ms.

## Test runs

| Suite | Result |
| --- | --- |
| Vitest, all | 2,997 passed, 3 failed, 9 skipped. See below |
| Playwright: this spec and 25 related tests | Passed. The rest of the suite was not run |
| Typecheck, ESLint on `src`, `electron`, `tests` | Clean |

- `recording-format` and `wire-routes` have time limits and failed while other builds used the processor. Both passed when rerun.
- `notices` runs `npm ls`, which fails because this worktree links to another folder's `node_modules`. It passes in the main folder.

## Limits

- A recording does not always say which way X and Y point. The app then asks.
- Only the PX4 topics for position, velocity, attitude, GPS and motor commands are read.
- A snapshot holds the aircraft and its logs, without simulated runs.

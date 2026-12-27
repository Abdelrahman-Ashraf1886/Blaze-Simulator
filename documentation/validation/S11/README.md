# S11 · Desktop reliability

**Status: passed on Windows x64, 2026-12-27.** The release fixtures exist and the gaps below are fixed. The project closed this item without a review. None has been done.

Owner: Moaz Islam. Reviewer: Abdelrahman Talaat.

Base commit `15f9efa`, Windows 11 x64. Each fixture was run and failed before its fix.

| Item | Before | Now | Check |
| --- | --- | --- | --- |
| Asset serving | `blaze-asset://` served any file in the folder with a digest for a name, even if it was never imported or had changed | Only models listed in the database are served, through a bounded read, and only while the bytes match the digest | [release-fixtures.test.ts](../../../tests/unit/release-fixtures.test.ts) |
| Component pack reads | The import checked the size, then read the file again without a limit | Uses the existing bounded reader | Same file and [hostile-inputs.test.ts](../../../tests/unit/hostile-inputs.test.ts) |
| Recording index | On Windows, a rewrite of equal length could return the previous contents. 1,142 of 2,999 quick rewrites kept the same timestamps | A file changed in the last 100 ms is always read again | [recording-format.test.ts](../../../tests/unit/recording-format.test.ts), 20 of 20 repeats under load |
| Long engine runs | A scenario over 3 s failed, and the health check could end the engine during it | 30 s for batch runs, no ping during one | [supervisor.test.ts](../../../tests/unit/supervisor.test.ts) |
| Links to a field | A link could open the right Workshop section and lose its focus while the project reloaded | Focus moves to the reloaded field | [links.spec.ts](../../../tests/e2e/links.spec.ts) |
| Terrain parsing | Ran on the main process. Importing and reading a full 512 × 512 grid stalled it for 87 ms (median of 5, 79 to 102) | Runs in the asset worker. 14 ms (11 to 34). The limit in the test is 60 ms | [terrain-import.spec.ts](../../../tests/e2e/terrain-import.spec.ts) · [hull-worker.test.ts](../../../tests/unit/hull-worker.test.ts) |
| Graph labels | Very small values repeated, for example `0.001, 0.001, 0, 0, -0` | Neighbouring labels always differ, and the axis makes room for them. Run durations are rounded | [telemetry-graphs.test.ts](../../../tests/unit/telemetry-graphs.test.ts) |
| Corrupted imports, rollback, restore | Covered | Unchanged | [project-transfer.test.ts](../../../tests/unit/project-transfer.test.ts) · [data-safety.test.ts](../../../tests/unit/data-safety.test.ts) |
| 1100×700, 1920×1080, 3840×2160 | Not tested as a set | Pass in Workshop, Flight, Electrical, Tuning and Telemetry | [window-sizes.spec.ts](../../../tests/e2e/window-sizes.spec.ts) |

## Window sizes

One test grows the window through the three sizes and shrinks it back to the first. At each size it checks:

- No visible control overlaps another, is covered, or is cut off. The test then covers a button on purpose to prove the check notices.
- The window itself does not scroll, and graphs stay inside the work area.
- The Workshop build and the aircraft in flight and in replay stay in view. The flight keeps running during the resize.
- 3D views fill their panel and draw at the screen's density, between 1 and 2.
- A Workshop panel the user hid stays hidden.

The sizes are set through Chromium's viewport emulation, so a real 4K monitor and Windows display scaling were not tried.

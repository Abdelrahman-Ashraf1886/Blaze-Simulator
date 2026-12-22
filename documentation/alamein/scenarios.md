# P14 headless scenarios

These are repeatable kinematic tests of a planner and guard. Nothing flew.
Use Python with NumPy and the mover-enabled engine. From the repository root in PowerShell, run

```powershell
python -B -W error -m unittest discover -s scripts/alamein/scenarios
python -B -W error -m unittest discover -s scripts/alamein/navigation
python -B -W error scripts/alamein/scenarios/run.py --engine simulation-engine/target/app/drone-engine.exe --motion both --out ../p14-run
```

Repeat with a fresh output folder and compare the printed SHA-256 and `hashes.json`.
The default `--motion both` writes `off/`, `on/` and `comparison.md`. Choose `--motion off`
or `--motion on` for one policy. Add `--original-only` to run just the ten original cases.
For a check against an older run, compare the individual off hashes by case name.
Each case JSON includes the inputs,
per-sweep log, events in ms and judge results. Three threads share one Python process and
start at most three engine processes. The library uses blaze.scenarios/1 and seed 42.
The expected category is a prediction. A collision overrides any previous protective action.

## Common setup

All cases use the same 2.4 m route behind coach alm-Coach_park-1206 at 1.79 m height.
This is a local coach-park test, separate from the Engineering stations.
The route tube (planning envelope plus 0.2 m) starts declared free. Elsewhere unknown blocks travel.
The [navigation settings](navigation.md) are unchanged. The map carves rays up to 3 m.
Every 100 ms the engine starts at the current pose with mover paths shifted to that time.
As in the navigation study, each scan-16 column uses the falling probe pose, facing east.
The kinematic drone follows the previously committed trajectory during that sweep.
The probe does not reproduce horizontal motion within a sweep.

The map uses declared exact poses throughout. The guard gets a synthetic position validity flag
and zero uncertainty, independent of engine GNSS. From 1800 to just before 5000 ms in outage cases
the flag is false. Land means brake and request landing. There is no simulated descent.
With prediction off, a new occupied voxel touching the remaining path triggers replan and braking.
At rest the planner retries against the latest map. Holds and land requests stay under observation
until 7 s or contact. A completed route ends at the first tick at rest at the goal.

Weather is a test model with one setting per condition. Clear uses 40 m and zero loss.
Fog uses 6 m and 35% loss, dust 10 m and 25%, rain 20 m and 12%.
Beyond-cap hits and randomly lost beams become U. Surviving N rays end at the cap.
Each sweep records requested and applied range, loss probability, eligible beams, clips and drops.
The three weather-only runs lost 226416, 147208 and 83864 of 328320 beams respectively,
including clips. These settings have no physical calibration. Wind settings stay unchanged.

## Original engine results with prediction off

Clearance is the lowest continuous lower bound in metres, rounded to 3 decimals.
The judge checks the level 0.30 m radius, 0.30 m tall cylinder against true static solids
and each moving shape in its own frame. The bound includes translation and yaw speed.
It refines to 2 mm. Every negative result below also had sampled overlap.
View means first raw mover return and detection means first surviving return, attributed
by the judge within 2 mm of a surface. Both times coincided here. Neither label drives decisions.
Decision is the first brake or refusal. Stop is the first tick at rest after it. Times are ms.

| Case | Outcome | View / detection | Decision | Stop | End | Clearance |
|---|---|---:|---:|---:|---:|---:|
| static | completed | — | — | — | 5700 | 2.223 |
| bus | collision | 0 | 1300 | — | 1400 | -0.027 |
| cross | collision | 34.166 | 2600 | — | 2900 | -0.065 |
| corner | collision | 403.611 | 3200 | — | 3600 | -0.066 |
| blocked | safe-stop | 0 | 100 | 100 | 7000 | 0.748 |
| fog | completed | — | — | — | 5700 | 2.223 |
| dust | completed | — | — | — | 5700 | 2.223 |
| rain | completed | — | — | — | 5700 | 2.223 |
| gnss | protective-land | — | 1800 | 2600 | 7000 | 2.223 |
| combined | collision | 34.166 | 1800 | 2600 | 3000 | -0.020 |

Worst clearance by class was static 2.223 m, single-factor corner −0.066 m and combined −0.020 m.
No run was replanned-and-completed. The free prior limits what weather alone can show.

The coach waits 500 ms, reverses 13 m across the route and stops at 5700 ms.
A separate beam across the old bay went from 2.75 m to 36.65 m after departure.
The coach and both walkers hit during braking. The planner reacts to occupied cells without
predicting motion. In combined, the walker hit the stopped drone within 400 ms of the recorded stop.
A hit adds 4 up to 8. Each later scan through that cell without a hit subtracts 1.
The first crossing hit still scored 4 at contact after the walker moved on. Unseen cells keep
their score, so trails can block later plans. No truth-based cleanup was used.

With prediction off, T14.2 and T14.5 failed collision avoidance. T14.1 has only the engine probe.
Unreal position comparison, moving doors, T14.3 images and lighting, wind visuals,
T14.4 vehicle tilt, autopilot integration and real flight remain untested.

## Offline comparison for A12.7, T14.2 and T14.5

The runner validates the original library together with `held_out.json`. The extra cases
use the same route, seed, margins, speed limits and judge. They include a slower diagonal
crossing, a delayed runner, both together, a crossing with a 1.7 s pause, a delayed
angled cart and an oncoming box. Both policies share only identical raw scan queries
within one case. A different time or pose gets a fresh query. Each replay has its own
map, weather application, guard, planner and judgement.

The frozen method SHA-256 is
`bbb0aee739aa5d9b25386237d4f7003265d16d8137c6dd83ce127e8d7a12643c`.
It was recorded before the six new cases were written. `method.sha256` covers the
sorted JSON mapping from file names to newline-normalized source text for motion,
planner, occupancy, study, guard, weather and run. The runner checks it again at exit.
The original ten scenarios and the separate validation and judgement rules are unchanged.

[Prediction](navigation.md) can brake before the first occupied voxel touches the path.
After braking, the loop can retrace checked legs, wait, or replan. It requires three clear
direct-route checks before a retry, then checks the timed plan itself. A failed plan
delays the next search by 500 ms. Restart and retreat requests close at 7 s from scenario
start. A brake already in progress finishes before a safe-stop is recorded. A lost fix
overrides every mode, including waiting or retreat, and latches protective landing.
Contact still overrides any of these outcomes. The logged mode is the decision at
the end of each interval. The previous command ran during that interval.

Count prediction brakes in static, fog, dust and rain as false stops. Report both the
number of affected runs and the sum of `predictionStops`. Exclude the outage from this
measure because it requires landing. A stationary barrier still tests the voxel planner.

### Engine results

Both policies ran twice on the final engine with identical hashes for all 32 replays. The ten
original off hashes match the earlier engine run. An earlier check with a separate analytic ray
caster gave the same outcome in every case.

| Case | Prediction off | Prediction on | Prediction brakes |
|---|---|---|---:|
| static | completed | completed | 0 |
| bus | collision | collision | 1 |
| cross | collision | replanned-and-completed | 3 |
| corner | collision | safe-stop | 2 |
| blocked | safe-stop | safe-stop | 0 |
| fog | completed | completed | 0 |
| dust | completed | completed | 0 |
| rain | completed | completed | 0 |
| gnss | protective-land | protective-land | 0 |
| combined | collision | protective-land | 1 |
| oblique (held out) | collision | safe-stop | 1 |
| runner (held out) | collision | collision | 1 |
| cart (held out) | collision | replanned-and-completed | 1 |
| pause (held out) | replanned-and-completed | safe-stop | 2 |
| pair (held out) | collision | safe-stop | 1 |
| incoming (held out) | collision | collision | 1 |

All ten original off categories matched the earlier engine report. There were zero false
stops in four static and weather runs (228 sweeps). This sample covers just one route
and seed. The crossing needed three brakes to finish. Corner retreated at 1.7 s,
resumed at 6.3 s and braked again as the walker slowed. The paused crossing lost a
completion. Conservative forecasts and persistent occupancy can delay a restart.

Three contacts remained, so T14.2 and T14.5 still fail. The reversing coach swept through the start area, hitting
at 1.4 s during the brake begun at 0.6 s. The runner started at 1.3 s. Braking at
1.4 s left the drone stopped in the crossing at 2.2 s, with contact at 2.4 s.
The incoming box traversed the start itself, hitting at 3.8 s after the drone stopped
at 0.5 s. Neither stopped case executed a retreat before contact. A stop or a landing
request provides no protection against a surface entering that location.

# P14 headless scenarios

These are repeatable kinematic tests of a planner and guard. Nothing flew.
Use Python with NumPy and the mover-enabled engine. From the repository root in PowerShell, run

```powershell
python -B -W error -m unittest discover -s scripts/alamein/scenarios
python -B scripts/alamein/scenarios/run.py --engine simulation-engine/target/app/drone-engine.exe --out ../p14-run
```

Run again and compare the printed SHA-256 and hashes.json. Each case JSON includes the inputs,
per-sweep log, events in ms and judge results. Three threads share one Python process and
start at most three engine processes. The library uses blaze.scenarios/1 and seed 42.
The expected category is a prediction. A collision overrides any previous protective action.

## What was tested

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
A new occupied voxel touching the remaining path triggers replan and braking.
At rest the planner retries against the latest map. Holds and land requests stay under observation
until 7 s or contact. A completed route ends at the first tick at rest at the goal.

Weather is a test model with one setting per condition. Clear uses 40 m and zero loss.
Fog uses 6 m and 35% loss, dust 10 m and 25%, rain 20 m and 12%.
Beyond-cap hits and randomly lost beams become U. Surviving N rays end at the cap.
Each sweep records requested and applied range, loss probability, eligible beams, clips and drops.
The three weather-only runs lost 226416, 147208 and 83864 of 328320 beams respectively,
including clips. These settings have no physical calibration. Wind settings stay unchanged.

## Results against static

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

T14.2 and T14.5 failed collision avoidance. T14.1 has only the engine probe.
Unreal position comparison, moving doors, T14.3 images and lighting, wind visuals,
T14.4 vehicle tilt, autopilot integration and real flight remain untested.

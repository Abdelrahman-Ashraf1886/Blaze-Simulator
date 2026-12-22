# P14 headless scenarios

These are repeatable kinematic tests of a planner and guard. Nothing flew.
Use Python with NumPy and the mover-enabled engine. From the repository root in PowerShell, run

```powershell
python -B -W error -m unittest discover -s scripts/alamein/scenarios
python -B -W error -m unittest discover -s scripts/alamein/navigation
python -B -W error scripts/alamein/scenarios/run.py --engine simulation-engine/target/app/drone-engine.exe --motion all --out ../p14-run
```

Repeat with a fresh output folder and compare the printed SHA-256 and `hashes.json`.
Use `--motion all` for `off/`, `predict/`, `evade/` and `comparison.md`. Select a single policy
with `--motion off`, `--motion predict` or `--motion evade`. The default `both` retains the old
`off/` and `on/` folders, and `on` aliases `predict`. Add `--original-only` for the original ten.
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

The runner validates the original library together with `held_out.json`. The six extra cases are now development cases. They
use the same route, seed, margins, speed limits and judge. They include a slower diagonal
crossing, a delayed runner, both together, a crossing with a 1.7 s pause, a delayed
angled cart and an oncoming box. Policies share only identical raw scan queries
within one case. A different time or pose gets a fresh query. Each replay has its own
map, weather application, guard, planner and judgement.

The prior prediction freeze was
`bbb0aee739aa5d9b25386237d4f7003265d16d8137c6dd83ce127e8d7a12643c`.
It predates the six additional development cases. `method.sha256` covers the
sorted JSON mapping from file names to newline-normalized source text for motion,
planner, occupancy, study, guard, weather and run. The current hash also covers evade. The runner checks it again at exit.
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

### Previous engine results for off and predict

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
| oblique (development) | collision | safe-stop | 1 |
| runner (development) | collision | collision | 1 |
| cart (development) | collision | replanned-and-completed | 1 |
| pause (development) | replanned-and-completed | safe-stop | 2 |
| pair (development) | collision | safe-stop | 1 |
| incoming (development) | collision | collision | 1 |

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

## Evasive moves on unseen cases

The 12 cases in `held_out_evade_2.json` were written after the method was frozen. All results come from the engine sensor. A second run gave identical hashes.

| Case | off | predict | evade | Smallest gap with evade |
|---|---|---|---|---:|
| headonright | collision | collision | safe-stop | 0.92 m |
| slowovertake | completed | collision | safe-stop | 0.08 m |
| rightcross | collision | replanned-and-completed | replanned-and-completed | 0.56 m |
| diagonal | collision | collision | safe-stop | 0.14 m |
| trolley | collision | collision | safe-stop | 0.58 m |
| passby | completed | replanned-and-completed | replanned-and-completed | 0.96 m |
| turnaway | completed | replanned-and-completed | replanned-and-completed | 1.38 m |
| stopgo | safe-stop | safe-stop | replanned-and-completed | 0.75 m |
| bystander | completed | completed | completed | 0.86 m |
| backheadon | collision | collision | collision | contact |
| backovertake | collision | collision | safe-stop | 0.04 m |
| backcross | collision | replanned-and-completed | replanned-and-completed | 0.65 m |

Collisions fall from 7 with `off` and 6 with `predict` to 1 with `evade`. No case where the person stays clear of the route caused an evasive move.

![Smallest gap in the 12 unseen cases](evidence/P14-evasive-gaps.png)

Open problems

- **backheadon still collides.** The drone moved about 0.2 m sideways, then held with no safe option until contact. Whether it was avoidable has not been checked.
- **Three escapes are very close.** The gaps in slowovertake, diagonal and backovertake are 0.04 to 0.14 m, inside the planning margin.
- The drone follows declared poses here. Vehicle dynamics and an autopilot are not included.

Run the cases with

```sh
python -B -W error scripts/alamein/scenarios/held_out_evade.py --set 2 --engine simulation-engine/target/app/drone-engine.exe --out ../p14-review
```

`--set 1` runs the 12 earlier cases. They showed that the first version of the method moved too little, so they are now development cases.

## Evasive moves on development cases

These 28 cases informed the method. The outcomes below were first found with analytic ray intersections, and the engine then gave the same outcome in every case.

| Evade outcome | Cases |
|---|---|
| safe-stop | blocked, blocker, cart, follow, headon, incoming, overtake, pair, pause, strollfog, turning |
| collision | bus, runner |
| protective-land | combined, gnss |
| replanned-and-completed | corner, cross, followfirst, followsecond, jogger, oblique, parallel, stroll |
| completed | dust, fog, lowcart, rain, static |

The [escape policy](navigation.md) separates uncertainty-driven braking from
confirmed threats to the stopping position. It can descend to observe a side
exit, then use a longer diagonal shift. Only the evasive policy uses this logic.
The parallel walker triggered braking without an evasive move. Static, fog, dust,
rain and lowcart also had no evasive moves.

### Contact avoidability from the first usable track

The first usable time is the sweep end when a velocity estimate was available.
The preceding command had already executed. A positive continuous judge bound
on the replay witnesses that at least one allowed sequence avoided contact
during the test, including any initial braking or waiting. The controller does
not see judge data. To check logs from both drivers offline, run

```sh
python -B scripts/alamein/scenarios/avoidability.py ../p14-run/evade ../p14-review/evade
```

| Case | First track | First evasive move | Physical lower bound | Outcome |
|---|---:|---:|---:|---|
| headon | 0.2 s | 0.7 s | 0.883 m | safe-stop |
| overtake | 0.2 s | 0.2 s | 0.047 m | safe-stop |
| turning | 2.7 s | 2.7 s | 0.152 m | safe-stop |
| incoming | 0.2 s | 0.3 s | 0.319 m | safe-stop |

Headon and overtake took rising diagonal exits after observing from lower down.
For overtake the initial descent moved forward, away from the approaching person.
Turning had already stopped by 2.3 s. It could still retreat at the first track.
In both overtake and turning the moving surface entered the planning margin.
A newly reported overlap within the current footprint made braking uncertifiable.
The vehicle continued its previously checked exit. These are close escapes,
not demonstrations of uninterrupted margin clearance.

For the two remaining collisions, offline reachability bounds cover all possible
controls, even allowing unknown space and dropping the requirement to stop.

* **Bus, no.** At 0.6 s the drone has moved 0.073 m along the route at 0.375 m/s.
  At 1.7 s it can have shifted at most 0.55 m along the coach axis. Even the
  extreme position extends only 0.075 m beyond the coach end. Initial forward
  speed and the acceleration bound limit overhang across its side to 0.070 m.
  The reachable heights all overlap. Reflecting the farthest coordinate on each
  axis to the approaching corner gives an upper bound of -0.197 m on the gap.
* **Runner, no.** At 1.4 s acceleration is zero. Relative to constant velocity,
  displacement after t seconds is bounded by integrating min(4t, 1) twice.
  At 2.510 s the reachable ball has radius 0.488 m. Adding this radius to the
  reference penetration measured by the judge still gives a gap below -0.016 m.
  These bounds cover simultaneous steering and vertical motion as well.

Compared with the prior engine run, the new method removes contact in
headon, overtake and turning. Cart, follow, pair and pause now reach the wait
limit instead of finishing. Followsecond finished but also breached its planning
margin, with a physical lower bound of 0.049 m. The zero false moves above refer
to the static, weather-only, lowcart and parallel controls. They do not establish
that every move in a crossing was necessary. 

Frozen method SHA-256

`dbdcbbf1923ebaf8e445b596b5fdb45b77afac8967d00c2f6d059636162fcc1f`

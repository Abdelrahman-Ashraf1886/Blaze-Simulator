# P12 · Offline mapping, planning and checks

This is the sensor-side part of P12 (A12.4 to A12.6, test T12.3). It runs offline on recorded scans. Every pose is a
declared pose. There is no VIO, ROS or flight controller here, and nothing has flown.

## What is in `scripts/alamein/navigation/`

| File | What it does |
| --- | --- |
| `occupancy.py` | 0.10 m voxel map: unknown, free, occupied. `H` frees up to the hit, `N` frees to range, `U` and `C` add nothing |
| `planner.py` | A* for a cylinder envelope with margins, then a jerk-limited path that ends at rest and is rechecked. Unknown is blocked. Braking and replan |
| `motion.py` | Offline A12.7 surface tracking, time-aligned conflict checks and known-free retreat |
| `evade.py` | Sensor-based escape candidates and rolling clearance checks |
| `guard.py` | Returns `proceed`, `slow`, `stop-hold` or `land-without-position` with a reason. A bad position never gives `stop-hold` |
| `clearance.py` | Separate judge on the true colliders, with a proven lower bound between samples |
| `study.py` | Records engine scans and writes `report.json` and `report.csv` |

## Run

```sh
python -B -m unittest discover -s scripts/alamein/navigation
python -B scripts/alamein/navigation/study.py --engine <drone-engine> --out <folder>
```

The study takes about 1 minute with 4 worker processes. It reuses recordings already in `<folder>/streams`, so
delete them after an engine or
collider change.

## Settings used

- Envelope radius 0.30 m and height 0.30 m. Margins: 10° tilt, 0.05 m position, 0.2 s latency at 0.5 m/s.
- Limits: 0.5 m/s, 1 m/s², 4 m/s³. Planning altitude is kept between 1.2 m and 2.6 m.
- The drone falls while recording, so each column uses the free-fall pose. The engine starts with the sensor facing
  map east, not the route heading.
- Assumption: the space around the start (planning envelope plus 0.2 m) is declared free.
- `single` uses one scan per station at 1.79 m. `stack` adds declared-pose scans at 1.49, 2.09 and 2.39 m.
- `stack-both-sides` also assumes scans at the goal at the same heights, and declares the space the sensor filled there
  free, as at the start. No plan shows how the drone would get there first.

## Measured results (T12.3)

"Unknown blocked" is the real rule. The last column is a diagnostic that treats unknown as free. Numbers are judged
clearance. A negative number means the drone would enter the wing.

| Scans | Wing crossing, unknown blocked | 1.5 m away | Door | Wing, unknown as free |
| --- | --- | --- | --- | --- |
| `reference-36` single | refused: goal unseen | refused: goal unseen | refused: goal unseen | enters, −0.142 m |
| `reference-36` stack | refused: goal unseen | refused: goal unseen | refused: goal unseen | enters, −0.101 m |
| `reference-36` stack-both-sides | refused: no known-free route | same | same | enters, −0.002 m |
| `scan-16` single | refused: goal unseen | refused: goal unseen | refused: no known-free route | goes over, +0.067 m |
| `scan-16` stack | refused: goal unseen | path, 0.550 m | path, 0.688 m | path, 0.315 m |
| `scan-16` stack-both-sides | **path, 0.316 m** | path, 0.550 m | path, 0.688 m | path, 0.316 m |

- "Goal unseen" means the report says the goal envelope overlaps occupied or unknown space. The earlier wing refusals
  came from this, so they did not show that the planner avoids the wing.
- `scan-16` stack-both-sides is the only case that tests the crossing with both ends known free. The path climbs to 2.25 m, goes over the wing and
  never enters it: 3.9 m in 11.6 s, nearest solid the wing at 0.316 m (T12.6 asks for 0.25 m).
- The straight line across the wing has −0.142 m clearance.
- One flat ring certifies no path. A missing return is not read as open space.
- Stacked scans open the door (2.3 m, 5.35 s, nearest wall `alm-B1-329`).
- The `+0.067 m` path is too close to the wing. Do not treat it as safe.

## Limits

- A thin obstacle in a voxel can be cleared by misses from other viewpoints: a hit adds 4 (up to 8), and each later
  scan that only passes through subtracts 1. A unit test shows 4 such scans clearing a once-seen voxel.
- The search and the recheck use one envelope test. The search is 3 mm stricter so that sampling cannot disagree.
- Stacked scans assume the drone can be at those heights with exact poses. No plan shows how it gets there.
- The door here is the plan's door, about 2 m wide. Narrow gaps (0.7 m refused, 1.4 m passed) are unit tests only.
- The path stops at every corner. It is not time-optimal.
- Margins do not grow while flying, and the envelope is kept level in the judge.
- The station study uses static maps. No VIO, SLAM or live command link (A12.1 to A12.3).
- The judge checks colliders only, not the ground plane.
- The guard is not wired to any autopilot, and the planner does not call it.

## A12.7 offline motion prediction

The [scenario loop](scenarios.md) runs the guard and tracker. Mapping returns the unrounded
hit coordinates, origins and times from the degraded scan. The tracker sees only those arrays
and the sweep start time. The map still integrates every usable beam. For replay, a dense
local array caches the same occupancy scores and sampled ray cells, with distant hits kept
in a dictionary. A lost beam adds no free evidence.

The tracker removes ground below 0.12 m and selects the nearest-to-horizontal surviving
hit in each column within 9 m and 0.60 m vertically of the sensor. It splits the map-plane
points at gaps over 0.26 m, joins the azimuth seam and requires three columns. A surface
observation uses the mean acquisition time of its supporting columns. Associations use
predicted centre distance and change in visible radius, with a 5 m/s association gate.
Unmatched tracks coast for up to 0.4 s.

Motion requires a median nearest-point displacement in both directions, above a threshold
set by sampling density. This rejects many newly exposed or partly hidden stationary faces.
For small patches the velocity comes from bounding-box centres over up to three sweep
intervals. For patches over 0.65 m in radius only displacement normal to the fitted line
is used. The last interval is also checked for a sudden start. The speed error allowance
includes range sampling, changing width and the elapsed time between observations.

For a prediction age of t seconds the observed radius grows by 0.18 m for unseen extent,
plus speed error times t and 0.5 × 0.24 × t² metres. The conflict test adds the existing
planning radius and accounts for travel between 50 ms samples. It checks the remaining
timed trajectory and the braking path after one more committed sweep, including at least
2.5 s of lookahead. From rest, a threatened drone can reverse over already travelled
waypoints only if the full envelope passes the current map check and the minimum
predicted clearance improves. A retreat can still have negative predicted clearance.
New occupancy and predicted threats are checked again during retreat.

These are engineering allowances for level motion, without calibrated confidence or a
guarantee. Sparse or merged returns, motion along a long face, sudden path changes,
objects outside the height band and occlusion can defeat the estimator. A hidden side
can extend beyond the allowance. The rapid starts and stops in the library can exceed
the assumed acceleration. No track substitutes for the voxel check.

## Evasion in declared-pose replay

The optional `evade` policy uses the same tracker and voxel scores. At the end of a
sweep it starts from the position, velocity and acceleration already committed.
A rolling 2.5 s check screens the route and the stop available after one more sweep.
If braking alone is threatened, it compares the brake with left and right shifts,
vertical changes and reversals. It also checks for danger while stopped or braking.
The direction reference is the horizontal start-to-goal vector.

Velocity transitions ramp acceleration up and down with constant jerk. Once the
current acceleration has unwound, each transition follows a straight segment in
velocity space between two speeds within the limit. This bounds the vector speed
even in a turn. The final transition ends at zero velocity and acceleration.
The planner checks the swept cylinder with its full tilt, latency, position and
sampling allowances. The 1.2 to 2.6 m centre bounds also apply at vertical extrema.
The existing declared route tube remains a prior. Outside it every needed voxel
must have been carved free by the sensor. An unknown or occupied voxel rejects a move.

The score is the minimum predicted gap over all tracks and a common horizon covering
the longest option and at least 2.5 s. Early arrivals stay at their endpoints.
While vertical intervals overlap, the score uses horizontal separation. Vertical
clearance counts only beyond a visible edge padded by a beam spacing, the unseen
allowance, the planning half-height and intersample travel. An edge clipped by the
scan stays unbounded. This assumes level obstacle motion. Occlusion and missing
beams can still give misleading heights.

A conservative conflict can brake the drone. A displacement additionally requires
the estimated surface to enter the inflated stopping footprint within 4.5 s under
constant velocity. For distant conflicts at least three distinct track observations
must support entry. The estimate is checked against the mean of up to five recent
velocities for distant or uncertain conflicts. The controller can act earlier if
entry is within one shift (1.5 s) or a descent and shift (3 s for traffic travelling
along the route). These time budgets are heuristics. An erroneous urgent track can
still trigger a move.

For an approaching track aligned with the route, the drone can descend inside
checked space to observe the exit. It moves forward for a threat from behind.
The next scan must support the full swept escape before it starts. The controller
remembers the intended side and evaluates longer straight and diagonal exits.
A positive conservative score has priority. With a side selected and no certified
escape, the fallback ranks the minimum time-aligned constant-velocity gap, capped
at zero, plus 5% of the conservative score. Reversing sides costs 0.25 m in that
ranking. This keeps distant uncertainty from dominating the choice. The log always
reports the full conservative gap, including when every forecast fails.

If new returns enter the current envelope and the brake also fails the map check,
the drone can continue its already checked exit when no additional new voxel
outside the current footprint intersects it. The log records this exception.
It does not authorize a new move through a blocked cell. If no candidate passes
the map check the controller requests braking with `mapped=false`. Position loss
always takes priority and latches protective landing.

Restart requires three clear scans acquired at rest, a map-checked plan and a
clear rolling forecast. The same 7 s deadline applies to moves and restarts.
These checks provide neither a future free-space guarantee nor a proof that
the finite candidate list contains every possible escape.

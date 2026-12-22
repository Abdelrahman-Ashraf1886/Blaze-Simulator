# P12 · Offline mapping, planning and checks

This is the sensor-side part of P12 (A12.4 to A12.6, test T12.3). It runs offline on recorded scans. Every pose is a
declared pose. There is no VIO, ROS or flight controller here, and nothing has flown.

## What is in `scripts/alamein/navigation/`

| File | What it does |
| --- | --- |
| `occupancy.py` | 0.10 m voxel map: unknown, free, occupied. `H` frees up to the hit, `N` frees to range, `U` and `C` add nothing |
| `planner.py` | A* for a cylinder envelope with margins, then a jerk-limited path that ends at rest and is rechecked. Unknown is blocked. Braking and replan |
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
- Unit tests use synthetic maps. No VIO, SLAM, moving obstacles or live command link (A12.1 to A12.3, A12.7).
- The judge checks colliders only, not the ground plane.
- The guard is not wired to any autopilot, and the planner does not call it.

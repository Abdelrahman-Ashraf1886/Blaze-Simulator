# Timed movers (P14 engine)

Add an optional `movers` array beside `obstacles`. Omit it for a static scene.
This example replaces a parked bus whose obstacle ID is `parked`.

```json
{
  "id": "bus-1", "type": "box", "halfExtents": [5, 1.2, 1.5],
  "friction": 0.6, "restitution": 0, "replaces": ["parked"], "loop": false,
  "path": [
    {"timeMs": 0,    "positionM": [0, 0, 1.5], "yawRad": 0},
    {"timeMs": 2000, "positionM": [8, 0, 1.5], "yawRad": 0},
    {"timeMs": 5000, "positionM": [8, 0, 1.5], "yawRad": 0}
  ]
}
```

A vertical `cylinder` takes `radius` and full `height` in place of `halfExtents`.
Dimensions are positive metres. Friction is nonnegative and restitution is 0 to 1.
IDs must be nonempty and unique across movers and obstacles.
Optional `replaces` lists existing obstacle IDs. Those shapes are removed before placement.
Unknown fields and nonfinite values are errors. A scene allows up to 64 movers.

Each path has 1 to 1024 points. Integer milliseconds begin at zero and increase strictly.
The centre moves in a straight line at up to 30 m/s. Repeated positions allow waits.
Yaw turns about world +Z along the shortest arc. A nonlooping path holds the last pose.
A loop must close in position and yaw. A single point stays still.

## Physics and measurements

Each mover has one position-driven Rapier body. Each step sets the next path pose.
The vehicle responds to impacts. Body and blade contact speeds include the
surface's linear velocity and rotation at each contact point. Blade strikes
use the relative velocity in the vehicle's axes at the start of the step.
Start checks and contacts use `obstacle:<id>`. Only plane or terrain supports ground starts.
Moving support alone clears the landing flags and timers.
Both `Environment::height_below(x, y)` and `Simulation::height_below(x, y)`
return only ground or terrain. Wind and turbulence use this height at the
vehicle centre and at each rotor, even when a bus passes underneath.

`Simulation::support_height_below(x, y, z)` returns the highest ground, terrain
or mover top at or below z. An overhead mover cannot reduce clearance.
The hover estimator uses this support at the centre of mass. Ground effect
uses it at each hub or, with airflow enabled, across the rotor disc.
The fixed rotor index still handles static obstacles separately.

- External range and LiDAR exclude the vehicle and retain detached parts.
- Mounted range uses `only_fixed()` for the background, excluding all dynamic parts.
- Each beam tests mover colliders separately and takes the nearest hit. The background
  query skips kinematics to avoid stale or duplicate hits. Range uses the current step.
  LiDAR uses each column's timestamp. Glass and mesh keep their existing return rules.

`Simulation::mover_states()` yields IDs, centres, yaw, linear velocities and yaw rates
in scene order at the current step. At a waypoint, velocity follows the outgoing segment.
This API is for evaluation. Sensor and viewer packets carry no extra fields.

## Flight page

In the AAST New Alamein world, **Setup → Moving buses and students** sets what moves. It is off by default. The app draws each mover at the simulation time of the displayed frame, so pause and reset stay in step.

| Choice | Buses | Students | What it is for |
| --- | ---: | ---: | --- |
| 1 bus and 2 people beside the launch point | 1 | 2 | Short preset, also shown by the Unreal viewer |
| Quiet | 1 | 10 | First flights with traffic |
| Crossing | 1 | 14 | Most students near the launch point |
| Busy | 4 | 44 | Buses both ways on the loop road, students in the garden, at Engineering and by the mosque |

The first preset is in `src/domain/movers.ts`. The other three are described under [Campus traffic](#campus-traffic). They show in the lightweight preview only, because the Unreal viewer accepts just the short preset.

The switch applies to local flights. The Unreal campus viewer moves the existing parked coach and two visual walkers from the same paths at each received flight timestamp. The walkers are stylized, and the engine uses cylinders for their contacts. SITL and exported models keep the V8 campus static. In the V9 world they include the traffic, which has paths of its own there. Recording replay reads the movers from the recording. **World overview** is available in the lightweight preview and replay.

![A flight with busy traffic at the launch point](evidence/P14-busy-traffic.png)

![The bus and walkers at about 5 s and 9 s of one flight](evidence/P14-flight-movers.png)

![A replay of a recorded flight at 5 s and 9 s](evidence/P14-replay-movers.png)

## Campus traffic

`scripts/alamein/scenarios/traffic.py` writes `src/domain/campus-traffic.json`. The same seed gives the same file. Every path repeats after 280 s, and the whole cycle is checked while it is built.

- **Buses** drive on the right around the loop road at up to 6 m/s, slow to 2.5 m/s in corners, brake and pull away at 0.6 m/s², and stop at Medicine and at Engineering. The collision box is the 11.95 × 2.5 × 2.91 m coach.
- **Students** are cylinders 1.55 to 1.88 m tall walking at 0.9 to 1.55 m/s with pauses. Some cross the bus road.
- **Room kept.** People stay 0.35 m from walls, 0.25 m from each other, 0.8 m from buses and 1.5 m from the launch point. Buses stay 0.3 m from walls. The paths also avoid the V9 buildings and the garden pool, so they fit both campus maps.
- Nobody reacts to the drone. A drone that stops in someone's way will be walked into.

Use `--seed N --out other.json` to make scenes an algorithm has not seen before.

### Testing an avoidance algorithm

`scripts/alamein/scenarios/avoid_traffic.py` has three commands.

```sh
# Where everything is and how fast it moves
python3 -B scripts/alamein/scenarios/avoid_traffic.py truth busy truth.csv --seconds 60 --hz 20
# Judge a flight given as timeS,x,y,z
python3 -B scripts/alamein/scenarios/avoid_traffic.py score busy flight.csv
# Run the three built-in policies on automatically found conflicts
python3 -B scripts/alamein/scenarios/avoid_traffic.py bench --engine ENGINE --out DIR --cases 40
```

`score` reports collisions, passes closer than 0.5 m, the closest mover and the closest wall, for a drone 0.6 m wide and 0.3 m tall. Keep `truth` for judging. The algorithm should find the traffic with its own sensors.

Results on 24 December 2026, 40 short flights at 1.5 m height that would each hit something if nothing were done:

| | No motion handling | `predict` (stops early) | `evade` (moves away) |
| --- | ---: | ---: | ---: |
| Collisions with 30 student conflicts | 29 | 10 | 8 |
| Collisions with 10 bus conflicts | 10 | 8 | 8 |
| All 40 | 39 | 18 | 16 |

In 7 of the 8 student collisions with `evade` the drone had stopped at some point before contact. These policies fly at 0.5 m/s and track moving objects within 9 m, while a bus covers 9 m in 1.5 s. They were tuned on single walkers, so treat this as the baseline to beat, not as a finished method. One flight with `evade` was still going, without contact, when the study's 15 s ended. The flights use a declared position, not PX4 or ArduPilot. A different seed or traffic file gives different conflicts, so compare methods on the same ones.

## Checks

Fifteen mover tests cover validation, paths, replacement, rotor loads, wind,
hover estimation, landing, impacts, blade speed, replay and empty-scene hashes.
Range and scan checks use a 1e-9 m tolerance.
The desktop suite had 444 passes, 9 ignored and two known failures,
`k4_iterative_matrix` and `k4_normal_impulses_match_momentum_through_rest`.
The release build and repeatability smoke test passed.
Run them with `npm run engine:test:app` and `npm run engine:build`.

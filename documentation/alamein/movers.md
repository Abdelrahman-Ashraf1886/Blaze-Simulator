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

In the AAST New Alamein world, **Setup → Moving bus and people** adds one bus and two walkers. It is off by default. The preset is in `src/domain/movers.ts`. The app draws each mover at the simulation time of the displayed frame, so pause and reset stay in step.

The switch applies to local flights. The Unreal campus viewer moves the existing parked coach and two visual walkers from the same paths at each received flight timestamp. The walkers are stylized, and the engine uses cylinders for their contacts. SITL and exported models keep the campus static. Recording replay reads the movers from the recording. **World overview** is available in the lightweight preview and replay.

![The bus and walkers at about 5 s and 9 s of one flight](evidence/P14-flight-movers.png)

![A replay of a recorded flight at 5 s and 9 s](evidence/P14-replay-movers.png)

## Checks

Fifteen mover tests cover validation, paths, replacement, rotor loads, wind,
hover estimation, landing, impacts, blade speed, replay and empty-scene hashes.
Range and scan checks use a 1e-9 m tolerance.
The desktop suite had 444 passes, 9 ignored and two known failures,
`k4_iterative_matrix` and `k4_normal_impulses_match_momentum_through_rest`.
The release build and repeatability smoke test passed.
Run them with `npm run engine:test:app` and `npm run engine:build`.

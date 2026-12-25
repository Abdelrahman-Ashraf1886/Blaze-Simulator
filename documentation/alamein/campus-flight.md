# P13 campus flight and pitch tests

The [desktop run](evidence/campus-flight.json) flew a continuous 1,041.134 m route in 282.5 simulated seconds. All 1,240 static obstacles stayed loaded. There were 29 waypoint arrivals, zero contacts with obstacles and a return within 0.3 mm of the starting point in simulation. The last state hash was `1187367edcd33cbf`. These results concern the fixed self-check vehicle and a simulated truth-feedback controller. They do not establish navigation performance with a real aircraft, wind, moving actors or a live Unreal viewport.

## Reproduce

Build the desktop engine with `npm run engine:build` in the repository root, then run the following.

```sh
python3 -B scripts/alamein/world/traverse_campus.py --out ../campus-flight.json
python3 -B scripts/alamein/world/test_traverse_campus.py -v
```

Use `--engine PATH` for another compatible desktop binary. The full-flight test skips if the default desktop binary is absent. The main script requires an executable and fails on an unsuccessful route, scan or collision challenge. The geometry and test vehicle digests are in the output. Each flight waypoint records the leg name, elapsed steps and achieved X, Y, Z in the local [Engineering frame](unreal-campus.md), in metres.

## Medical opening and connected flight

The original V8 `Checks/Portal_route.csv` was unavailable. **T13.3 remains provisional.** The default seven stations are estimated from Medical_2 and A2 colliders. The output labels their source and records the normalized CSV digest. To test the independent route, append `--portal PATH/TO/Checks/Portal_route.csv`. The CSV must carry the V8 headers and seven ordered waypoint names. The caller must verify the file's provenance.

The P00 corridor check samples the centreline at intervals of at most 5 cm, tests floor support and clears a 0.626 m radius up to 2 m above floor. It checked 1,157 samples of the estimate. The flight then uses a nominal 1.52 m height above the 0.98 m medical landing, flies below the banner, turns into the court and exits the same way. The controller uses the waypoint locations and does not track the CSV camera yaw.

T13.5 starts on the Engineering apron. The vehicle enters the doorway, reverses out from under the canopy, crosses to the medical complex, visits the court, enters the pitch through its ground opening, climbs above the fence and lands back at the apron. A 10 m crossing encountered a visual palm crown near the medical approach. The final crossing target is 14 m. Tree crowns remain visual details without their own colliders.

The engine integrates at 1 ms. Every 50 ms the harness sends an attitude and altitude command, verifies the clock, checks contact records and rejects premature termination. Each 10 ms sample must agree with its step time, have a unit quaternion, move at most 10 cm and agree with trapezoidal velocity integration within 2 mm. The largest sampled displacement was 7.94 cm. The largest sampled tilt was 19.1°.

Each sample reserves a 0.44 m sphere around the centre of mass, covering the 0.212 m motor arm and an assumed 0.20 m rotor radius in every orientation. The clearance check subtracts the whole preceding sample chord as additional margin against boxes and cylinders. The ground plane is excluded only on takeoff and landing. The minimum remaining margin was 0.524 m. Separately, 5,606 airborne 50 ms boxes expanded by the same radius cleared the bounding boxes of all generated visual faces. This conservative check only includes batches entirely above 0.6 m, excluding the intentional ground approach. These are geometry tests. Aerial and ground image matching and streamed-world checks still require a running Unreal build.

## Pitch and lawn

For T13.4, six panels, including the upper gate section, received separate inside and outside trials. From each side the nearest normal beam of the 36-ray LiDAR profile returned 1.26947 m. After projecting the ray onto the normal, its range had to match the expected panel distance within 5 mm. Each flight contacted the intended panel within 1.35 s and remained on its starting side through at least 150 ms of follow-up. Each fence entry records the collider ID, side, slant range in metres and first contact detection batch in milliseconds. The route also proves passage beneath the gate lintel.

The visual audit checks pitch turf and lawn materials separately. It measures the projected wire area directly from the authored strand boxes and compares the resulting panel vertices with the assembled scene. Depending on panel, **89.96% to 91.85% of the rendered mesh area is open** at normal incidence. The collision and range models use continuous solids. A narrow beam can pass through a physical mesh. Actual return rates depend on beam footprint, angle, materials and sampling. The area fraction is a geometric warning, neither a measured dropout rate nor a validated sensor model. No field scan was available for this test.

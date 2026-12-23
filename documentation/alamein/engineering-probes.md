# Engineering surface and contact tests

The [probe report](evidence/engineering-probes.json) compares the staged Blender FBXs with the desktop physics engine. It records 17 rays, five derived measurements, seven slow challenges and three instrumented wing approaches. Its `failedComparisons` array contains every measured exception to the 20 mm limit, including disagreements about whether a surface is present. A width or height may flag the same defect as an individual ray.

## Registered result · 23 December 2026

The [initial export](evidence/engineering-probes-before.json) had eight failed comparisons. We moved the visible doorway frame and handles to the glazed opening and matched the wing collider to the exhibit mesh. All 17 rays and five dimensions in the [repeat](evidence/engineering-probes.json) agreed within 20 mm. The largest measured discrepancy was the floor finish. Dimensions below are estimates of campus geometry.

| Measured span or height | Simulation (m) | FBX (m) | Difference (mm) |
| --- | ---: | ---: | ---: |
| Doorway | 1.980 | 1.979995 | 0.005 |
| Passage | 5.710 | 5.710 | 0 |
| Floor | 0.787 | 0.7985 | 11.5 |
| Wing upper surface | 1.515 | 1.515 | 0 |
| Clear column gap | 4.54328 | 4.5452 | 1.92 |

### Fast wing impact and response

The seven settled flight checks passed at a commanded **0.8 m/s limit**. The original 1.5 m/s approach still provides a negative control. With a continuing command through the wing, the vehicle exchanges momentum, pitches up and crosses the edge at 1.613625 m above the apron. The old event log missed this impact. A positive solver impulse briefly slowed the centre even though the next geometric sample remained outside the 0.10 mm contact tolerance.

The engine now records an obstacle impulse that ends without a geometric contact as a closed `impulseOnly` interval. The inspector and reports distinguish it from contact. The solver, aircraft dimensions, wing geometry and ground touchdown definition are unchanged. A speculative pair without a positive impulse creates no event. A pair that reaches the contact tolerance still produces the usual single event. The separate interval becomes available on the first subsequent step without the impulse. A run cut off before that step may still have a pending interval.

The P11 simulation controller now cancels the blocked leg and commands a return to the verified starting hover at the first reported obstacle load. This response uses the original approach trajectory and controller until the impact. It does not set the vehicle's velocity or move the collider. The unassisted control produces the same first impact and the same pre-response path. No automatic flight commands were added to manual piloting or ArduPilot.

| Trial | Speed limit | Measured normal speed | First impulse | Max centre advance | Outcome |
| --- | ---: | ---: | ---: | ---: | --- |
| Continuing command | 1.5 m/s | 1.105 m/s | 1.062 N·s | 1.440717 m | Crosses above wing |
| Abort on load | 1.5 m/s | 1.105 m/s | 1.062 N·s | 1.277948 m | Retreats |
| Longer target beyond the same face | 2.0 m/s | 1.892 m/s | 1.809 N·s | 1.283301 m | Retreats |

All three trials start at the same 1.46 m height, 1.335437 m from the leading edge. The faster trial increases target distance from 2 to 4 m without changing the start. It must reach at least 1.5 m/s normal speed at impact. The test checks every 1 ms physics sample for the full 2.25 s approach, keeps a 50 ms trace and requires at least 150 ms after detection, no centre crossing beyond the 2 mm allowance and nonpositive final closing speed. This is a centre-of-mass check on the self-check body's 100 × 100 × 40 mm box. It does not assess rotor strikes, a full airframe envelope, or physical vehicle recovery.

## V8 regression and change in the hall

The [registration](../../src/domain/alamein-registration.json) changes only row 448. Its new dimensions are 1.47 × 10.48 × 0.11 m, centred at height 1.46 m. The original V8 table and its ID list remain available to replay the baseline. The active desktop, Blender and Unreal manifest use the new wing identity and digest `872b52781f1a681298e0700bf350db56a98c74e1`. Re-export older levels before use.

Both [Rust range tests](../../simulation-engine/engine-core/tests/alamein_contacts.rs) reproduce the seven stations at 1.79 m. This includes 0.993777 m for the 72-beam doorway scan and 2.612322 m for the 720-beam hall scan. At 1.70 m the hall's 36-beam minimum changed from 0.895368 to 2.654718 m because the rays now clear the thinner wing. A horizontal beam toward the wing at 1.46 m and a beam pitched down 21° from 1.79 m both see it about 0.864 m away horizontally. The original tilt test remains at 4° down.

```sh
cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-core --test alamein_contacts engineering_door_and_hall_ranges -- --nocapture
```

## Reproduce

Use the [campus build instructions](../../unreal-renderer/README.md) to generate the FBX stage and run `npm run engine:build`. From the repository root, invoke Blender in background mode.

```sh
blender -b --factory-startup --python-exit-code 1 -P scripts/alamein/world/engineering_probes.py -- --out ../engineering-probes.json
python3 -B scripts/alamein/world/test_engineering_probes.py -v
```

By default, a geometry failure writes the report and fails the Blender process. Append `--report-only` to collect out-of-tolerance measurements. Invalid inputs, failed slow challenges, failed guarded stops and sensor errors remain fatal. The unassisted control is recorded separately. Use `--stage PATH` and `--engine PATH` for other build locations. Python unit tests check the report and rerun all three fast approaches when the desktop binary is available. Blender is required to generate new surface measurements.

## Measurements

The test verifies the staging manifest and reopens every B1 FBX in an empty Blender scene. It restores local pivots from the registered ENU actor positions and traces triangles in the Engineering doorway frame. Transparent glazing counts as a surface. The sensor model uses the same pinned Alamein solids and entity IDs as the desktop flight tests.

Horizontal distances come from the first `reference-36` scan, with zero time offsets and a level sensor at the vehicle origin. A hit beyond the end of a probe establishes that its segment is open. An unreadable return cannot establish clearance. The width probes project the measured hit coordinates onto the local X axis. The opposite doorway rays start at slightly different depths so both cross the narrow sidelight plane near Y = −0.11 m despite the 1° scanner offset. Column gap means the sampled clear span between adjacent ribs. Passage width measures one cross-section beside reception.

For downward rays, the first ideal rangefinder sample occurs after 40 ms of free fall. A paired run at the same starting height over the bare Z = 0 plane cancels the sensor mount offset and drop. The recovered surface height is the bare-plane distance minus the observed distance. The wing probes check its leading edge, upper surface and a ray 1.19 m above the apron.

## Contact challenges

The self-check vehicle hovers for 12 simulated seconds at each origin and must settle within 1 cm. In an early immediate-start trial the regulator overshot the wing probe height by about 0.34 m. The vehicle grazed the top and continued beyond the leading edge. A contact event alone would have hidden that problem.

The settled test sends the body through the centre opening and challenges the two glazed areas, frame, entry pier, ribbed column and exhibit wing separately. For a blocked attempt the first contact must involve the intended V8 entity. The body centre must stay on the approach side of the ray hit, allowing 2 mm numerical tolerance, through 150 ms after contact detection. The report gives times at 50 ms batch boundaries and maximum sampled progress at 10 ms intervals. `expectedRow` gives the intended V8 target. Only the contact attempts verify obstacle identity directly.

## Initial findings

The first export, with staging manifest SHA-256 starting `3ee010b4`, had a 1.935 m visible doorway against a 1.980 m physical opening. The visible frame projected 52.5 mm ahead of the glass collision plane. The aircraft wing's upper face was at 1.515 m against the proxy's 1.780 m, its leading edge was 120 mm behind the proxy, and the proxy blocked a beam below the visible wing. The column gap, passage width and floor height agreed within the target. The centre flight and six settled contact challenges passed. Use the linked report for the latest staged geometry.

The tests are limited to the named surfaces and simulated probes. They do not verify a cooked Unreal level, true campus dimensions, human visibility through glass, real sensor returns or unsampled flight paths. Those checks require the corresponding Unreal and independent survey evidence.

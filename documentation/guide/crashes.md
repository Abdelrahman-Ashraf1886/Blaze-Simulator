# Crashes and damage

When a drone hits something, the parts that touch it can be damaged. Blaze measures each impact, checks the parts that took it against their strength, and flies on with what is left. This page covers what happens, what is not modelled, where the numbers come from, how to enter your own measured values, and how to read the results. The [design](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/ad35d57eecd8be1f91b923d670dafafc668dc1a3/documentation/plans/collision-damage.md) and the [values and sources](../validation/damage-sources.md) hold the detail.

## What happens in a crash

**Every impact is measured.** From first touch to separation, the app records the part, what it hit (the ground, terrain or a fixed obstacle), the speed, the impulse, the energy lost and the peak force. The peak force comes from the impact model, not from the impulse divided by the step length.

**Propellers chip or break.** A spinning propeller collides as its swept disc. The app works out the blade speed at the contact, how many blade passes hit, and which blade reached the contact first. Each blade is checked from the tip towards the root against its bending strength. A failure at an outer station chips the blade; a failure at the root loses the blade. A propeller can be intact, chipped, blade lost or destroyed.

A lost or chipped blade reduces thrust and torque in proportion to the blade area left. The rotor's centre of mass moves, so the spinning rotor shakes the drone. The IMU senses that shaking as a real one would. A contact inside the hub hits no blade; it only brakes the rotor.

**A propeller that digs in slows its rotor.** The friction at the contact gives a braking torque, which slows the rotor and pushes back on the drone. This is how a real drone can flip when a prop digs into the ground.

**Motors stall, and the ESC boosts rather than cutting.** A rotor stops when the braking torque is larger than the motor can deliver, and a stalled motor gives no thrust. The library's Tekko32 ESCs are modelled as AM32. Its stall protection never cuts the motor: below a stall speed it raises the throttle, up to a limit. A lost sync (desync) lowers the throttle, and the motor can recover when the throttle drops. This replaces an earlier assumption that the ESC cuts a stalled motor, which the AM32 source does not support.

**Arms crack or break.** Each arm is treated as a spring-mass impact at the contact, and the bending moment at its root is compared with the arm's strength. An arm past the matrix-cracking onset keeps its stiffness and is flagged as cracked. An arm past its full strength breaks, and its motor and propeller come off.

**Parts loosen or come off.** A part on a plate or arm has a holding force from its Attachment (see below). Above that force it loosens. The sources estimate that complete detachment comes at about twice the holding force, within 1.5 to 3 times. A detached part falls as its own body, starting with the drone's velocity at that point. The drone's mass and balance are recalculated without it. The flight controller is not told, as a real one is not. At most 16 parts per flight can come off.

**Battery hazard.** A crush from a hard impact that reaches the battery's crush force is reported as a hazard. The pack's mass does not change.

## What is not simulated

- **Random breakage.** Damage is repeatable: the same flight and inputs give the same damage.
- **Fatigue.** Each strength check uses the peak load of one impact. Repeated loading over time is not modelled.
- **Structural bending and cracking.** No finite-element stress simulation. Strength is checked at the impact, not inside the part.
- **Controller awareness.** The controller is not told about lost parts. Its hover-thrust estimate adapts as it would on a real drone.
- **Battery fire and thermal runaway.** A punctured or crushed pack is reported, not simulated.
- **Moving objects.** Birds, people, other drones and vehicles are not simulated.
- **Flat impacts with several contact points.** The engine rebounds these too little (65.7 mm against 120 mm in the [K4 test](../validation/k4-rebound.md)). Damage is judged on the first-impact impulse, which is checked, not on the rebound.
- **Blade-shaped collisions.** A propeller collides as a disc. Blade-shaped colliders would pass through objects at rotor speed, so the blade that hits is worked out from the rotor's angle instead.

## Where the values come from

Every value is one of four kinds, in this order: **measured** (a test in the source), **stated** (a datasheet or code), **calculated** (worked out from stated inputs) or **estimate** (no source found; the reasoning is given). Estimates always carry a low-high range, and the app shows which kind each value is. The [values and sources](../validation/damage-sources.md) page lists each value, its range, its source and the date it was retrieved.

Some of the values you will see:

| Value | Kind | Figure (range) |
| --- | --- | --- |
| Carbon fibre, unidirectional, flexural strength | stated | 1470 MPa |
| Carbon fibre, unidirectional, flexural modulus | stated | 120 GPa |
| Frame plate laminate, flexural strength | estimate | 700 MPa (450-900) |
| Glass-filled nylon (PA6-GF30), flexural strength | stated | 270 MPa dry, 180 MPa conditioned |
| M3 screw into a standoff, per fastener | estimate | 400 N (200-800) |
| Hook-and-loop strap, shear | estimate | 30 N per cm² of overlap (10-60) |
| LiPo pack, crush force to a short circuit | estimate | 2000 N (500-20000) |
| AM32 stall-protection speed | estimate | 10 % of max rpm (5-25) |
| AM32 largest added duty | estimate | 0.25 (0.1-0.5) |
| AM32 throttle after a desync | estimate | 0.5 of the throttle (0.25-0.75) |

Other points to know:

- **Propeller material.** APC's material is not confirmed. The app uses the nylon values as a stand-in, labelled as such. T-Motor's carbon propellers have an estimated strength.
- **Blade sections.** The T-Motor 13 and 15 inch blade sections are calculated from their Sculta models. The APC 10, 11 and 12 inch sections come from their published chord and thickness.
- **AM32 values.** The AM32 behaviour is stated in its source. Its numbers, listed above, are estimates. The Tekko32 may run BLHeli_32 instead; this has not been checked.
- **Real drop tests.** The published drop tests listed in the sources are for a later comparison with the simulated force. That comparison is not reported yet.

## Entering measured values

Each estimate can be replaced by your own measurement for that component. The Workshop's **Crash survival** readout for each part shows its thresholds and marks each one as measured or estimated.

- **Propeller strength.** Enter the flexural strength and flexural modulus you measured or have from a reliable data sheet.
- **Blade stations.** The blade is checked at ten stations along its radius, from 0.14 to 0.95 of the radius. Enter the chord and thickness at each station. When only chord and thickness are known, the research treated the section as an ellipse, which is a rough stand-in. For an APC 10 inch, that ellipse was 6 to 20 % away from the file's own cross-section area inboard.
- **ESC values.** Enter the stall-protection speed, the largest added duty, the desync throttle and the lost-sync deceleration threshold, if you have measured them. All four are estimates today.
- **Attachment and fastener count.** Each part on a plate or arm has an Attachment: screws, standoffs, strap, tape or press-fit. Enter the number of fasteners. For screws, the holding force is the per-fastener value times the count: an M2, M2.5 or M3 screw into a standoff is estimated at 150, 250 or 400 N. A nylon screw is estimated at 40, 70 or 110 N. Strap is per square centimetre of overlap, and tape per square centimetre, so enter the area. The sources give no value for press-fit, so enter a measured one.

## Reading the results

- **Live flight.** A damaged part is outlined, and a short note says what happened, for example "Propeller 3 lost a blade at 21 m/s tip speed". The viewport draws the missing blade, a stopped rotor and any detached part.
- **Report.** The "Collisions and damage" section lists every impact: the part, what it hit, the speed, the impulse, the peak g and the result. It also gives the source of each threshold.
- **Workshop.** The "Crash survival" readout on each part shows its thresholds and whether each is measured or estimated.
- **Recordings.** Damage can be read back from a recording.

## The Damage switch

The flight setup has a **Damage** switch. It is on for every new flight, including in existing projects.

- **Off.** The flight behaves as it did before the damage model. A flight with no contact gives the same results either way.
- **On.** Contacts can damage parts, and the effects above apply.
- **Recordings.** A recorded flight replays with the setting it was recorded with, so changing the switch later does not change an old recording.

Speed: with damage on, an engine step costs more. In a release build, the median step was 22.28 µs against 27.97 µs with contact, and 11.40 µs against 15.43 µs without. That is 26 to 35 % more, above the 10 % target. The live flight-performance check decides whether it matters in use.

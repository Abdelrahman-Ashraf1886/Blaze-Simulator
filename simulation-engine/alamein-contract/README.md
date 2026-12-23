# Alamein frame and clock contract

A P01 workspace crate for the Blaze campus scenario. It uses the Rust
standard library only. The host enables it through the autopilot feature.
The Alamein frame conversion runs in both PX4 and ArduPilot sample paths
when the exported model contains `"twinWorldId": "alamein"`.
Existing worlds retain their original axis conventions and home defaults.

Run from the Blaze repository root with stable Rust after fetching workspace dependencies.

```sh
cargo test --locked --offline --manifest-path simulation-engine/alamein-contract/Cargo.toml
cargo test --locked --offline --manifest-path simulation-engine/Cargo.toml -p engine-host --features autopilot alamein
cargo run --quiet --locked --offline --manifest-path simulation-engine/alamein-contract/Cargo.toml --example timing_csv > capture-deadlines.csv
```

## First frame conversion

```rust
use alamein_contract::frames::{EnuM, FluToEnu, NedM, Rotation};

let stair = EnuM([429.1924, 105.1165, 0.0]);
assert_eq!(stair.ned(), NedM([105.1165, 429.1924, 0.0]));
assert_eq!(stair.nwu().ned(), stair.ned());

let nose_east = FluToEnu(Rotation::from_xyzw([0., 0., 0., 1.]).unwrap());
let autopilot_wxyz = nose_east.ned().0.wxyz();
assert!(autopilot_wxyz[3] > 0.0);
```

| Boundary | Representation |
|---|---|
| V8 / ROS map | ENU metres, FLU body, camera optical axes right/down/forward |
| North-aligned Blaze configuration | NWU metres with FLU body |
| Autopilot | NED metres and FRD body |
| V8 Unreal renderer | East, south, up in centimetres and FRU body |

Blaze retains ENU for the Alamein physics world and its visualization.
The host converts ENU directly to NED at the autopilot boundary. The NWU
adapter is for explicitly north-aligned worlds. Applying the old NWU sign
flip to the raw ENU stair
coordinates yields a 624.91 m discrepancy in the test fixture.

Quaternions rotate body coordinates into world coordinates. Input uses
Hamilton XYZW. The WXYZ accessor changes ordering only. When reflecting
Y for Unreal, angular velocity and torque use the axial-vector rule with
no centimetre scaling. Decoded telemetry must pass finite-value checks.

The V8 latitude and longitude are approximate. PX4 defaults to this origin
with an unsurveyed altitude placeholder of zero metres AMSL. An explicit
model `home` overrides those defaults. ArduPilot needs its own matching
geographic origin because its JSON interface receives local NED positions.
Use a surveyed datum and the rotated antenna offset for precision GNSS work.

## First scheduled capture

```rust
use alamein_contract::clock::{Clock, DEFAULT_STEP_NS};

let mut clock = Clock::new(1, DEFAULT_STEP_NS).unwrap();
let mut requests = Vec::new();
for _ in 0..100 {
    let now = clock.advance().unwrap();
    if let Some(index) = clock.due(30, 1).unwrap() {
        requests.push((index, now.tick));
    }
}
assert_eq!(requests, [(1, 34), (2, 67), (3, 100)]);
```

Choose a fresh increasing session ID on reset, invalidate old input queues,
and accept one controller command per tick via `accept_command`. The host
chooses how to handle absent commands. It advances the clock after each
successful physics step. Call `due(num, den)` once per sensor per committed
step. Sample zero is a separate initialization event. Frequencies above
one sample per step are rejected. A paused clock only advances through
`single_step`. The host must also pause its physics integrator.

## Consume a delayed observation

Keep one `SensorCursor` per vehicle, sensor channel and consumer. Save the
session ID with the request. A 100 Hz logger can first see a GPS reading
at tick 80 even though the sensor acquired it at 1 and delivered it at 71.

```rust
use alamein_contract::clock::{Clock, SensorCursor, DEFAULT_STEP_NS};

let mut clock = Clock::new(1, DEFAULT_STEP_NS).unwrap();
let mut gps = SensorCursor::default();
let request_session = clock.stamp().session;
for _ in 0..80 {
    clock.advance().unwrap();
}
let (sample, delivery) = gps.accept(&clock, request_session, 1, 71).unwrap().unwrap();
assert_eq!((sample.time_ns, delivery.time_ns), (1_000_000, 71_000_000));
assert_eq!(gps.accept(&clock, request_session, 1, 71), Ok(None));
```

Apply a measurement only on `Ok(Some(...))`. A repeated or older acquisition
returns `Ok(None)`. A wrong session or invalid tick pair returns an error
without advancing the cursor. The caller must retain any pending future
delivery to retry when due. Clear cached values on reset. The same cursor
can then accept lower ticks under the new session ID.

## Evidence and scope

- T01.1 checks axis signs, units and body/world rotations on all three axes.
- T01.2 compares the stairs against the expected NED position and a deliberately mislabelled input.
- T01.3 runs 60,000 ticks and verifies each deadline for 30 Hz and 30,000/1,001 Hz.
- T01.4 checks stale packets, pause and reset. Its replay uses a small integer fixture at two display rates with a fixed sensor seed. The timing CSV contains requested capture times only.

The host tests exercise the converted plant sample and compare body
measurements with the legacy world. `engine-host/tests/flight_session.rs`
also drives 60 s of real engine physics against this clock (T01.3), changes
the display rate under fixed seeds, and refuses requests from a previous
`sessionId` (T01.4). The host keeps its own integer step counter. No host
component schedules camera captures yet. Live firmware exchange on this map
and GPU capture still require separate tests. Frames, step order, datum and
session rules are in `documentation/alamein/frames-and-time.md`.

//! P00 T00.3. Synthetic open-loop command log, not a flight capture.
//! Set BLAZE_REPLAY_CSV=1 and run with --nocapture to retain both traces.
use engine_core::{
    flight::Flight,
    propulsion::Propulsion,
    sim::{SimConfig, SimState, Simulation},
    vehicle::Vehicle,
};

const DT_S: f64 = 0.001;
const TICKS: usize = 1000;
type Command = [f64; 4];

// One-based tick of application, then normalized m1..m4 throttle commands.
// Hold each command up to the next entry. Include asymmetric motor pulses.
const LOG: &[(usize, Command)] = &[
    (1, [0.25; 4]),
    (101, [0.43; 4]),
    (351, [0.41, 0.39, 0.39, 0.41]),
    (451, [0.39, 0.41, 0.41, 0.39]),
    (551, [0.37; 4]),
    (801, [0.32; 4]),
];

#[derive(Debug, PartialEq)]
struct Sample {
    body: SimState,
    rpm: [f64; 4],
    charge_c: f64,
    // Includes unrounded rotor speeds and battery state in addition to body state.
    hash: u64,
}

fn replay(commands: &[Command]) -> Vec<Sample> {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../scripts/release/fixtures/self-check.json"
    ))
    .unwrap();
    let load = &fixture["vehicleLoad"];
    let vehicle = Vehicle::from_json(load["vehicle"].clone()).unwrap();
    let propulsion =
        Propulsion::from_json(load["propulsion"].clone(), &vehicle.definition).unwrap();
    let mut flight = Flight::new(&vehicle, propulsion, None, None).unwrap();
    let mut sim = Simulation::new(
        &vehicle,
        SimConfig {
            dt_s: DT_S,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(flight.motor_count(), 4);
    let mut trace = Vec::with_capacity(commands.len());
    for (index, command) in commands.iter().enumerate() {
        flight.step(&mut sim, command);
        assert_eq!(flight.ended(), None);
        let body = sim.state();
        assert_eq!(body.steps, index as u64 + 1);
        let motors = flight.motors();
        let rpm = std::array::from_fn(|i| motors[i].rpm);
        let charge_c = flight.battery().charge_used_c;
        assert!(
            rpm.iter()
                .chain(&body.position_m)
                .chain(&body.quaternion)
                .chain(&body.linear_velocity_mps)
                .chain(&body.angular_velocity_radps)
                .all(|x| x.is_finite())
                && charge_c.is_finite()
        );
        trace.push(Sample {
            body,
            rpm,
            charge_c,
            hash: sim.state_hash_with(&flight.hash_words()),
        });
    }
    trace
}

fn first_difference(a: &[Sample], b: &[Sample]) -> Option<usize> {
    assert_eq!(a.len(), b.len(), "replay length changed");
    a.iter().zip(b).position(|(x, y)| x != y)
}

#[test]
fn open_loop_motor_replay_and_single_tick_negative_control() {
    let mut commands = [[0.0; 4]; TICKS];
    for &(tick, command) in LOG {
        commands[tick - 1..].fill(command);
    }
    let a = replay(&commands);
    let b = replay(&commands);
    if std::env::var("BLAZE_REPLAY_CSV").as_deref() == Ok("1") {
        println!("\nP00_CSV,run,tick,time_s,rpm1,rpm2,rpm3,rpm4,charge_c,x_m,y_m,z_m,state_hash");
        for (run, trace) in [("a", &a), ("b", &b)] {
            for sample in trace {
                let [r1, r2, r3, r4] = sample.rpm;
                let [x, y, z] = sample.body.position_m;
                println!(
                    "P00_CSV,{run},{},{},{r1},{r2},{r3},{r4},{},{x},{y},{z},{:016x}",
                    sample.body.steps, sample.body.time_s, sample.charge_c, sample.hash
                );
            }
        }
    }
    if let Some(i) = first_difference(&a, &b) {
        panic!("first mismatch at tick {}: {:?} vs {:?}", i + 1, a[i], b[i]);
    }
    let last = a.last().unwrap();
    assert_eq!(last.body.steps, TICKS as u64);
    assert!(last.charge_c > 0.0 && last.rpm.iter().all(|&rpm| rpm > 0.0));
    assert!(a
        .iter()
        .any(|s| s.body.angular_velocity_radps.iter().any(|v| v.abs() > 0.01)));

    // Disturb m3 for exactly one tick. Compare measured outputs, not command echoes.
    const CHANGED_TICK: usize = 501;
    commands[CHANGED_TICK - 1][2] += 0.01;
    let changed = replay(&commands);
    let i = first_difference(&a, &changed).expect("motor perturbation went undetected");
    assert_eq!(i + 1, CHANGED_TICK);
    assert_ne!(a[i].rpm[2], changed[i].rpm[2]);
    assert_ne!(a[i].hash, changed[i].hash);
    let body_tick = a
        .iter()
        .zip(&changed)
        .position(|(x, y)| x.body != y.body)
        .expect("perturbation did not reach the body")
        + 1;
    println!("\nP00_REPLAY,ticks={TICKS},mismatches=0,final_hash={:016x},charge_c={},first_delta_tick={},m3_rpm={},changed_m3_rpm={},first_body_delta_tick={body_tick}",
        last.hash, last.charge_c, i + 1, a[i].rpm[2], changed[i].rpm[2]);
}

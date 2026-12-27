//! S01. Propulsion and closed-loop sensitivity to the simulation rate.
//! The contact sweep lives in alamein_contacts/rate.rs. These rows report the
//! deviation from the same model at a much finer step, so they measure time
//! discretisation only and say nothing about agreement with a real aircraft.
//! scripts/validation/s01_rates.py evaluates them and compares repeated runs.
use engine_core::{
    closed_loop::ClosedLoop,
    controller::{Gains, Setpoint},
    flight::Flight,
    flight_loop::FlightLoop,
    flight_modes::FlightCommand,
    hover_thrust::HoverThrustParams,
    position_control::{PositionGains, PositionSetpoint},
    propulsion::Propulsion,
    sim::{SimConfig, Simulation},
    vehicle::Vehicle,
};
use std::{fs, path::Path};

const RATES: [u32; 4] = [250, 500, 1000, 2000];
const PROPULSION_REFERENCE_HZ: u32 = 32_000;
const LOOP_REFERENCE_HZ: u32 = 16_000;
// Every rate has a step on this grid, so no sample is interpolated.
const GRID_HZ: u32 = 250;
// The position loop needs a whole number of steps per 10 ms, so compare it at 50 Hz.
const POSITION_GRID_HZ: u32 = 50;

fn reference() -> (Vehicle, Propulsion) {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/release/fixtures/self-check.json");
    let fixture: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let load = &fixture["vehicleLoad"];
    let vehicle = Vehicle::from_json(load["vehicle"].clone()).unwrap();
    let motors = Propulsion::from_json(load["propulsion"].clone(), &vehicle.definition).unwrap();
    (vehicle, motors)
}

fn config(hz: u32) -> SimConfig {
    SimConfig { dt_s: 1. / f64::from(hz), ..Default::default() }
}

/// FNV-1a over the exact bits of every sample.
fn hash(rows: &[Vec<f64>]) -> u64 {
    rows.iter()
        .flatten()
        .flat_map(|x| x.to_bits().to_le_bytes())
        .fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100_0000_01b3))
}

/// Largest absolute difference of one column over the shared grid.
fn worst(rows: &[Vec<f64>], exact: &[Vec<f64>], column: usize) -> f64 {
    assert_eq!(rows.len(), exact.len());
    rows.iter().zip(exact).map(|(a, b)| (a[column] - b[column]).abs()).fold(0., f64::max)
}

fn row(case: &str, hz: u32, metric: &str, unit: &str, value: f64, trace: u64) {
    assert!(value.is_finite(), "{case} {hz} {metric}");
    println!("S01_RATE,{case},{hz},{metric},{unit},{value:e},{trace:016x}");
}

/// Spin up, slow down and stop all four motors on the shared pack.
/// Columns are rotor speed (rad/s) and charge used (C).
fn propulsion(hz: u32) -> Vec<Vec<f64>> {
    let (_, model) = reference();
    let mut state = model.rest();
    let mut rows = Vec::new();
    for tick in 0..hz * 3 / 5 {
        let duty = [0.6, 0.3, 0.][(tick * 5 / hz) as usize];
        model.step(&mut state, &[duty; 4], 1. / f64::from(hz));
        if (tick + 1) % (hz / GRID_HZ) == 0 {
            rows.push(vec![state.omega[0], state.charge_used_c]);
        }
    }
    rows
}

#[test]
#[ignore = "S01 timestep sensitivity, run by scripts/validation/s01_rates.py"]
fn propulsion_sweep() {
    let exact = propulsion(PROPULSION_REFERENCE_HZ);
    for hz in RATES {
        let rows = propulsion(hz);
        let trace = hash(&rows);
        row("propulsion", hz, "rotor_speed_error", "rad/s", worst(&rows, &exact, 0), trace);
        row("propulsion", hz, "charge_error", "C", worst(&rows, &exact, 1), trace);
    }
}

fn plant(hz: u32) -> (Vehicle, Simulation, Flight, f64) {
    let (vehicle, motors) = reference();
    let sim = Simulation::new(&vehicle, config(hz)).unwrap();
    let yaw = motors.yaw_ratio();
    let flight = Flight::new(&vehicle, motors, None, None).unwrap();
    (vehicle, sim, flight, yaw)
}

/// World position (m) and the body's tilt from vertical (rad).
fn sample(sim: &Simulation) -> Vec<f64> {
    let s = sim.state();
    let [x, y, _, _] = s.quaternion;
    let tilt = 2. * x.hypot(y).clamp(0., 1.).asin();
    vec![s.com_m[0], s.com_m[1], s.com_m[2], tilt]
}

/// Attitude and height loop. Climb to 1 m, then roll 5 degrees from 2 to 2.5 s.
fn attitude(hz: u32) -> Vec<Vec<f64>> {
    let (vehicle, mut sim, flight, yaw) = plant(hz);
    let mut control = ClosedLoop::new(&vehicle, flight, yaw, Gains::px4_v1_13_3()).unwrap();
    let (s, c) = (2.5_f64.to_radians()).sin_cos();
    let mut rows = Vec::new();
    for tick in 0..hz * 6 {
        let rolling = tick >= hz * 2 && tick < hz * 5 / 2;
        let target = if rolling { [s, 0., 0., c] } else { [0., 0., 0., 1.] };
        let sp = Setpoint { attitude: target, yaw_rate: 0., z: Some(1.), z_velocity: 0. };
        control.step(&mut sim, &sp);
        if (tick + 1) % (hz / GRID_HZ) == 0 {
            rows.push(sample(&sim));
        }
    }
    rows
}

/// The full position loop used in flight, one metre forward and one metre up.
fn position(hz: u32) -> Result<Vec<Vec<f64>>, String> {
    let (vehicle, mut sim, flight, yaw) = plant(hz);
    let mut control = FlightLoop::new(&vehicle, flight, yaw, Gains::px4_v1_13_3(),
        PositionGains::px4_v1_13_3(), 0, HoverThrustParams::default())?;
    let command = FlightCommand::PositionSetpoint(PositionSetpoint {
        position: [1., 0., 1.], yaw: 0., ..Default::default()
    });
    let mut rows = Vec::new();
    for tick in 0..hz * 10 {
        control.step(&mut sim, command)?;
        if (tick + 1) % (hz / POSITION_GRID_HZ) == 0 {
            rows.push(sample(&sim));
        }
    }
    Ok(rows)
}

fn report(case: &str, hz: u32, rows: &[Vec<f64>], exact: &[Vec<f64>], target: &[(usize, f64)]) {
    let trace = hash(rows);
    let path = (0..3).map(|i| worst(rows, exact, i)).fold(0., f64::max);
    row(case, hz, "position_error", "m", path, trace);
    row(case, hz, "tilt_error", "deg", worst(rows, exact, 3).to_degrees(), trace);
    let last = rows.last().unwrap();
    let miss = target.iter().map(|(i, x)| (last[*i] - x).abs()).fold(0., f64::max);
    row(case, hz, "final_setpoint_error", "m", miss, trace);
}

#[test]
#[ignore = "S01 timestep sensitivity, run by scripts/validation/s01_rates.py"]
fn attitude_sweep() {
    let exact = attitude(LOOP_REFERENCE_HZ);
    for hz in RATES {
        report("attitude", hz, &attitude(hz), &exact, &[(2, 1.)]);
    }
}

#[test]
#[ignore = "S01 timestep sensitivity, run by scripts/validation/s01_rates.py"]
fn position_sweep() {
    let exact = position(LOOP_REFERENCE_HZ).unwrap();
    for hz in RATES {
        match position(hz) {
            Ok(rows) => report("position", hz, &rows, &exact, &[(0, 1.), (1, 0.), (2, 1.)]),
            Err(message) => println!("S01_REFUSED,position,{hz},{}", message.replace(',', ";")),
        }
    }
}

/// 4 ms does not divide the 10 ms estimator interval. The position loop must
/// say so instead of flying with a stretched one.
#[test]
fn position_loop_refuses_250_hz() {
    assert!(position(250).unwrap_err().contains("must divide"));
}

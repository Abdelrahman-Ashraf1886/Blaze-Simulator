//! Headless 1 ms replay for scripts/alamein/benchmarks/p08_replay.py.
//! Commands start at t=0. Logged state is at the end of each step.
use engine_core::{
    aero::{rotate, BodyDrag},
    esc::{Esc, EscConfig},
    flight::Flight,
    math::Vec3,
    propulsion::Propulsion,
    sim::{SimConfig, Simulation},
    vehicle::Vehicle,
};
use serde::Deserialize;
use serde_json::Value;
use std::io::{self, Write};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Replay {
    load: Value,
    commands: Vec<[f64; 4]>,
    delay_ms: usize,
}

fn main() -> Result<(), String> {
    let Replay {
        load,
        commands,
        delay_ms,
    } = serde_json::from_reader(io::stdin().lock()).map_err(|e| e.to_string())?;
    if !(1..=10_000).contains(&commands.len())
        || commands.iter().flatten().any(|m| !(0.0..=1.).contains(m))
    {
        return Err("Expected 1 to 10000 rows of normalized motor commands".into());
    }
    let vehicle = Vehicle::from_json(load["vehicle"].clone()).map_err(|e| format!("{e:?}"))?;
    if vehicle.definition.motors.len() != 4 || !vehicle.definition.missing_mass.is_empty() {
        return Err("Replay requires four motors and complete mass data".into());
    }
    let prop = Propulsion::from_json(load["propulsion"].clone(), &vehicle.definition)
        .map_err(|e| format!("{e:?}"))?;
    let drag = load
        .get("aero")
        .cloned()
        .map(BodyDrag::from_json)
        .transpose()
        .map_err(|e| format!("{e:?}"))?;
    let mut flight = Flight::new(&vehicle, prop, drag, Some(1.225))?;
    flight
        .scale_to_air_density(1.225)
        .map_err(|e| e.to_string())?;
    let config = SimConfig {
        dt_s: 0.001,
        ..Default::default()
    };
    let mut sim = Simulation::new(&vehicle, config)?;
    // P03 armed profile. Each channel gets an independent delay queue.
    let profile = EscConfig {
        delay_ticks: delay_ms,
        idle: 0.06,
        rise_per_s: 20.,
        fall_per_s: 35.,
    };
    let mut esc = vec![Esc::new(profile, config.dt_s)?; 4];
    let mut out = io::BufWriter::new(io::stdout().lock());
    writeln!(out, "time_ms,rpm1,rpm2,rpm3,rpm4,thrust_n,current_a,voltage_v,charge_c,roll_radps,pitch_radps,yaw_radps,x_m,y_m,z_m,vx_mps,vy_mps,vz_mps,heading_rad")
        .map_err(|e| e.to_string())?;
    for row in commands {
        let mut duty = [0.; 4];
        for i in 0..4 {
            duty[i] = esc[i].step(row[i], true)?;
        }
        flight.step(&mut sim, &duty);
        let state = sim.state();
        if let Some(reason) = flight.ended() {
            return Err(format!("Replay ended at tick {}: {reason:?}", state.steps));
        }
        let motors = flight.motors();
        let thrust: f64 = motors.iter().map(|m| m.thrust_n).sum();
        let pack = flight.battery();
        let [p, q, r] = state.angular_velocity_body_radps;
        let [x, y, z] = state.com_m;
        let [vx, vy, vz] = state.linear_velocity_mps;
        let forward = rotate(state.quaternion, Vec3::new(1., 0., 0.));
        let heading = forward.y.atan2(forward.x);
        writeln!(
            out,
            "{},{},{},{},{},{thrust},{},{},{},{p},{q},{r},{x},{y},{z},{vx},{vy},{vz},{heading}",
            state.steps,
            motors[0].rpm,
            motors[1].rpm,
            motors[2].rpm,
            motors[3].rpm,
            pack.current_a,
            pack.voltage_v,
            pack.charge_used_c
        )
        .map_err(|e| e.to_string())?;
    }
    out.flush().map_err(|e| e.to_string())
}

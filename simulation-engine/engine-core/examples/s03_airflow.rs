//! S03 normal-flight, measured-shaft, and steady voltage diagnostics.
use engine_core::{
    environment::{Environment, Obstacle, ObstacleShape, Surface},
    esc::EscConfig,
    flight::Flight,
    math::STANDARD_GRAVITY,
    propulsion::{BatteryParams, MotorModel, MotorPropulsion, Propulsion, PropulsionDefinition},
    rotor_aero::{Blade, PropData, RotorAero},
    sim::{SimConfig, Simulation},
    vehicle::Vehicle,
    wind::Wind,
};
use serde::Deserialize;
use serde_json::json;
use std::{io::{self, BufRead, Read, Write}, time::Instant};

// Existing analytical flight fixture (flight/tests.rs and tests/rotor_aero.rs).
const R: f64 = 0.127;
const ARM: f64 = 0.15;
const RHO: f64 = 1.225;
const KT: f64 = 2e-5;
const W: f64 = 350.0;
const Q: f64 = 1e-7;
const QUAD: [[f64; 3]; 4] = [
    [-ARM, -ARM, 0.0], [ARM, -ARM, 0.0], [-ARM, ARM, 0.0], [ARM, ARM, 0.0],
];

fn motor(part_id: String, thrust: f64, torque: f64) -> MotorPropulsion {
    MotorPropulsion {
        part_id, kv_rad_per_sv: 100.0, resistance_ohm: 0.1, no_load_current_a: 0.5,
        thrust_coef_ns2: thrust, torque_coef_nms2: torque, inertia_kg_m2: 2e-5,
        throttle_map: None, reference_density_kg_m3: None,
    }
}

fn rig(
    positions: &[[f64; 3]], mass: f64, kt: f64, kq: f64, voltage: f64, rho: Option<f64>,
) -> Result<(Vehicle, Flight), String> {
    // The mass-normalized replay uses this box only as an inert simulation
    // container. It has no collisions or rigid-body integration.
    let inertia = [0.01, 0.01, 0.02, 0.0, 0.0, 0.0];
    let motors: Vec<_> = positions.iter().enumerate().map(|(i, p)| json!({
        "partId": format!("m{}", i + 1), "position": p, "thrustAxis": [0, 0, 1],
        "spin": if i == 0 || i == 3 { "cw" } else { "ccw" },
    })).collect();
    let vehicle = Vehicle::from_json(json!({
        "version": 1, "parts": [{
            "partId": "body", "massKg": mass, "com": [0, 0, 0], "inertia": inertia,
            "pose": {"position": [0, 0, 0], "quaternion": [0, 0, 0, 1]},
            "shape": {"type": "box", "halfExtents": [0.05, 0.05, 0.02]},
        }], "motors": motors, "totalMassKg": mass, "com": [0, 0, 0],
        "inertia": inertia, "missingMass": [],
    })).map_err(|e| format!("{e:?}"))?;
    let definition = PropulsionDefinition {
        version: 1, board_resistance_ohm: None, board_ports_ohm: None, board_thermal: None,
        motors: vehicle.definition.motors.iter().map(|m| motor(m.part_id.clone(), kt, kq)).collect(),
        battery: BatteryParams { open_circuit_voltage_v: voltage, internal_resistance_ohm: 0.01, capacity_c: 18_720.0 },
    };
    let propulsion = Propulsion::from_definition(definition, &vehicle.definition).map_err(|e| format!("{e:?}"))?;
    let flight = Flight::new(&vehicle, propulsion, None, rho)?;
    Ok((vehicle, flight))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReplayConfig {
    kt_over_mass: f64,
    mass_kg: Option<f64>,
    air_density_kg_m3: Option<f64>,
    hubs_body_m: Option<[[f64; 3]; 4]>,
    aero: Option<RotorAero>,
}

fn replay() -> Result<(), String> {
    let stdin = io::stdin();
    let mut input = stdin.lock();
    let mut config = String::new();
    input.read_line(&mut config).map_err(|e| e.to_string())?;
    let conf: ReplayConfig = serde_json::from_str(&config).map_err(|e| e.to_string())?;
    if let Some(aero) = conf.aero {
        aero.validate()?;
        if conf.mass_kg.is_none() || conf.air_density_kg_m3.is_none() || conf.hubs_body_m.is_none() {
            return Err("Aerodynamic replay needs a sourced mass, air density and hub positions".into());
        }
    }
    let mass = conf.mass_kg.unwrap_or(1.0);
    let (vehicle, mut flight) = rig(
        &conf.hubs_body_m.unwrap_or([[0.0; 3]; 4]), mass, conf.kt_over_mass * mass, Q,
        10.0, conf.air_density_kg_m3,
    )?;
    let settings = SimConfig { dt_s: 0.0025, ..SimConfig::default() };
    let env = Environment { rotor_aero: conf.aero, ..Environment::default() };
    let sim = Simulation::with_environment(&vehicle, settings, &env, [0.0, 0.0, 10.0])?;
    const WIDTH: usize = 10 * 8;
    const MAX: usize = 100_000 * WIDTH;
    let mut data = Vec::new();
    input.take((MAX + 1) as u64).read_to_end(&mut data).map_err(|e| e.to_string())?;
    if data.is_empty() || data.len() > MAX || data.len() % WIDTH != 0 {
        return Err("Expected 1 to 100000 complete samples".into());
    }
    let mut output = Vec::with_capacity(data.len() / 5);
    let mut elapsed = 0;
    for (i, row) in data.chunks_exact(WIDTH).enumerate() {
        let mut values = row.chunks_exact(8).map(|b| f64::from_le_bytes(b.try_into().unwrap()));
        let shaft: [f64; 4] = std::array::from_fn(|_| values.next().unwrap());
        let vel = std::array::from_fn(|_| values.next().unwrap());
        let rates = std::array::from_fn(|_| values.next().unwrap());
        let start = Instant::now();
        let sample = flight.replay_rotors(&sim, &shaft, vel, rates, i as f64 * settings.dt_s)?;
        elapsed += start.elapsed().as_nanos();
        if !sample.specific_force_z_m_s2.is_finite() {
            return Err(format!("Nonfinite physical replay force at sample {i}"));
        }
        output.extend_from_slice(&sample.specific_force_z_m_s2.to_le_bytes());
        output.extend_from_slice(&f64::from(u8::from(sample.outside_range)).to_le_bytes());
    }
    io::stdout().lock().write_all(&output).map_err(|e| e.to_string())?;
    eprintln!("{}", json!({"runtimeNs": elapsed, "ranges": flight.range_counts().collect::<Vec<_>>() }));
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Voltage {
    kt: f64,
    kq: f64,
    kv: f64,
    resistance: f64,
    no_load: f64,
    duty_map: Vec<[f64; 2]>,
    rows: Vec<[f64; 3]>,
}

fn voltage() -> Result<(), String> {
    let config: Voltage = serde_json::from_reader(io::stdin().lock()).map_err(|e| e.to_string())?;
    let mut motor = motor("m1".into(), config.kt, config.kq);
    motor.kv_rad_per_sv = config.kv;
    motor.resistance_ohm = config.resistance;
    motor.no_load_current_a = config.no_load;
    motor.throttle_map = Some(config.duty_map);
    let model = MotorModel::new(&motor);
    for [supply, throttle, measured_w] in config.rows {
        let w = model.steady_omega(supply * model.effective_duty(throttle), 0.0);
        println!("{}", json!([w, model.thrust(w), model.thrust(measured_w)]));
    }
    Ok(())
}

fn aero(effect: &str) -> RotorAero {
    RotorAero {
        radius_m: R, blade: Some(Blade { solidity: 0.125, lift_slope_per_rad: 5.73 }),
        advance_ratio: (effect == "advanceRatio").then_some(PropData::ApcSf10x47),
        pitch_to_diameter: None, rotor_drag_ns_per_m_rad: None,
        descent: effect == "descent", dynamic_inflow: effect == "dynamicInflow",
        forward_flight: false,
        coaxial: effect == "coaxial", interaction: effect == "interaction",
        ceiling: effect == "ceiling", wall: effect == "wall",
    }
}

fn screen(effect: &str, enabled: bool, hz: u32, point: f64, ticks: u32) -> Result<(), String> {
    let dt = 1.0 / f64::from(hz);
    let active = if enabled { effect } else { "plain" };
    let axial_stack = [[0.0, 0.0, -0.1], [0.0, 0.0, 0.1]];
    let one = [[0.0; 3]];
    let positions: &[[f64; 3]] = match effect {
        "coaxial" => &axial_stack,
        "wall" | "ceiling" | "ground" | "crosswind" => &one,
        _ => &QUAD,
    };
    let actuator = matches!(effect, "voltage" | "esc");
    let voltage = if active == "voltage" { 14.8 } else if effect == "voltage" { 11.1 } else { 10.0 };
    let (vehicle, mut flight) = rig(positions, 1.0, KT, Q, voltage, Some(RHO))?;
    let settings = SimConfig { dt_s: dt, ..SimConfig::default() };
    let surface = Surface { friction: 0.5, restitution: 0.0 };
    let mut env = Environment { rotor_aero: enabled.then(|| aero(effect)), ..Environment::default() };
    let mut z = 0.0;
    if matches!(effect, "ground" | "crosswind") {
        env.ground = Some(surface);
        z = if effect == "ground" { point * R } else { 0.88 * R };
        if enabled {
            flight.set_ground_effect(&[R])?;
        }
    }
    if matches!(effect, "wall" | "ceiling") {
        let (center, half_extents) = if effect == "wall" {
            ([point * R + 0.1, 0.0, 0.0], [0.1, 10.0, 10.0])
        } else {
            ([0.0, 0.0, point * R + 0.1], [10.0, 10.0, 0.1])
        };
        env.obstacles.push(Obstacle {
            id: effect.into(), center, shape: ObstacleShape::Box { half_extents },
            quaternion: [0.0, 0.0, 0.0, 1.0], surface,
        });
    }
    let mut sim = Simulation::with_environment(&vehicle, settings, &env, [0.0, 0.0, z])?;
    if active == "esc" {
        // The analytical airborne-start test uses this delay at 1 kHz.
        flight.set_esc(EscConfig { delay_ticks: (hz * 3).div_ceil(1000) as usize, idle: 0.06,
            rise_per_s: 20.0, fall_per_s: 35.0 }, dt)?;
    }
    let h = (KT * W * W / (2.0 * RHO * std::f64::consts::PI * R * R)).sqrt();
    if effect == "crosswind" {
        flight.set_wind(Wind::from_json(&json!({
            "fromDeg": 0.0, "gust": null, "mean": {"kind": "constant", "speedMps": point * h},
        })).map_err(|e| e.to_string())?);
    }
    // Trim-like load normalization, with a smooth command/speed pulse for the
    // rate comparison. The velocity sweeps hold the shaft speed measured.
    let mut rows = Vec::with_capacity(ticks as usize);
    let mut elapsed = 0;
    for i in 0..ticks {
        let time = f64::from(i) * dt;
        let pulse = (std::f64::consts::TAU * time).sin().powi(2);
        let shaft = if effect == "dynamicInflow" { W * (1.0 + 0.2 * pulse) } else { W };
        let v = match effect {
            "descent" => [0.0, 0.0, point * h],
            "advanceRatio" => [0.0, 0.0, point * W * (2.0 * R) / std::f64::consts::TAU],
            _ => [0.0; 3],
        };
        let start = Instant::now();
        let sample = if actuator {
            flight.try_step(&mut sim, &[0.4 + 0.2 * pulse; 4]).map_err(|e| e.to_string())?;
            flight.last_rotor_output()
        } else {
            flight.replay_rotors(&sim, &vec![shaft; positions.len()], v, [0.0; 3], time)?
        };
        elapsed += start.elapsed().as_nanos();
        rows.push(json!([time, sample.force_body_n[0], sample.force_body_n[2], sample.shaft_power_w,
            sample.min_axial_thrust_n, sample.min_shaft_power_w, sample.outside_range]));
    }
    println!("{}", json!({"rows": rows, "nsPerStep": elapsed as f64 / f64::from(ticks),
        "ranges": flight.range_counts().collect::<Vec<_>>(), "hoverInflowMps": h, "gravityMps2": STANDARD_GRAVITY}));
    Ok(())
}

fn main() -> Result<(), String> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    fn parse<T: std::str::FromStr>(s: &str) -> Result<T, String> {
        s.parse().map_err(|_| format!("Invalid value {s}"))
    }
    match args.as_slice() {
        [cmd] if cmd == "replay" => replay(),
        [cmd] if cmd == "voltage" => voltage(),
        [cmd, effect, enabled, hz, point, ticks] if cmd == "screen" => {
            screen(effect, parse(enabled)?, parse(hz)?, parse(point)?, parse(ticks)?)
        }
        _ => Err("Usage: s03_airflow replay | voltage | screen EFFECT ENABLED HZ POINT TICKS".into()),
    }
}

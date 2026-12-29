//! `rotorAero` through the normal Flight step. Expected values are hand
//! calculations from the sources in `rotor_aero.rs`.
use super::*;
use crate::environment::{Obstacle, ObstacleShape};
use crate::rotor_aero::{Blade, PropData, RotorAero};

const R: f64 = 0.127;
const W: f64 = 350.0;
const T: f64 = 2e-5 * W * W;
const Q: f64 = 1e-7 * W * W;
const D: f64 = 0.254;
const SIGMA: f64 = 0.125;
const LIFT: f64 = 5.73;
const A: f64 = 0.15; // quad() arm offsets

fn off() -> RotorAero {
    RotorAero {
        radius_m: R, advance_ratio: None, rotor_drag_ns_per_m_rad: None,
        blade: Some(Blade { solidity: SIGMA, lift_slope_per_rad: LIFT }),
        dynamic_inflow: false, forward_flight: false, descent: false, coaxial: false, ceiling: false,
        pitch_to_diameter: None, wall: false, interaction: false,
    }
}

fn env(aero: Option<RotorAero>) -> Environment {
    Environment { rotor_aero: aero, ..ground_plane() }
}

fn flight(v: &Vehicle) -> Flight {
    let mut f = Flight::new(v, propulsion(v), None, Some(WIND_RHO)).unwrap();
    f.set_rotor_speeds(&vec![W; v.definition.motors.len()]).unwrap();
    f
}

/// One step at a prescribed world velocity and yaw rate.
fn probe_on(v: &Vehicle, env: &Environment, velocity: Vector, yaw_rate: f64) -> (Flight, Simulation) {
    let mut sim = Simulation::with_environment(v, SimConfig::default(), env, [0.0, 0.0, 10.0]).unwrap();
    sim.set_velocity(velocity, Vector::Z * yaw_rate);
    let mut f = flight(v);
    f.step(&mut sim, &vec![0.4; v.definition.motors.len()]);
    (f, sim)
}

fn probe(aero: Option<RotorAero>, velocity: Vector, yaw_rate: f64) -> (StepLoads, u64) {
    let (f, sim) = probe_on(&quad(1.0), &env(aero), velocity, yaw_rate);
    (f.loads().clone(), sim.state_hash_with(&f.hash_words()))
}

fn thrust_z(loads: &StepLoads) -> f64 {
    loads.thrust_body_n[2]
}

/// Momentum hover inflow and blade element k = ∂T/∂U at thrust `T`, speed `W`.
fn hover() -> (f64, f64) {
    let area = std::f64::consts::PI * R * R;
    ((T / (2.0 * WIND_RHO * area)).sqrt(), WIND_RHO * area * W * R * SIGMA * LIFT / 4.0)
}

#[test]
fn absent_or_all_off_leaves_the_step_bit_identical() {
    let velocity = Vector::new(2.0, -1.0, 3.0);
    let base = probe(None, velocity, 2.0);
    let idle = probe(Some(off()), velocity, 2.0);
    assert_eq!((base.0.clone(), base.1), (idle.0.clone(), idle.1));
    assert_eq!(base.0.rotor_aero_added_thrust_n, 0.0);
}

#[test]
fn advance_ratio_matches_hand_values_at_rest_and_two_j() {
    let on = RotorAero { advance_ratio: Some(PropData::ApcSf10x47), ..off() };
    assert_eq!(probe(Some(on), Vector::ZERO, 0.0), probe(None, Vector::ZERO, 0.0));
    let n = W / std::f64::consts::TAU;
    // A published row, and the midpoint of two rows.
    for (j, ct, cp) in [(0.231, 0.0908, 0.0452), (0.4735, 0.0457, 0.03425)] {
        let (loads, _) = probe(Some(on), Vector::Z * (j * n * D), 0.0);
        close(thrust_z(&loads), 4.0 * T * ct / 0.122929, 1e-9, "thrust");
        close(loads.drag_reaction_torque_nm[2], 0.0, 1e-12, "quad yaw");
        // The reaction of one rotor follows C_P: check through a single-motor vehicle.
        let one = vehicle(1.0, &[([0.0; 3], Spin::Ccw)]);
        let (f, _) = probe_on(&one, &env(Some(on)), Vector::Z * (j * n * D), 0.0);
        close(f.loads().drag_reaction_torque_nm[2], -Q * cp / 0.049670, 1e-9, "torque");
    }
}

#[test]
fn advance_ratio_unloads_the_motor_and_restores_its_coefficient() {
    let on = RotorAero { advance_ratio: Some(PropData::ApcSf10x47), ..off() };
    let climb = Vector::Z * (0.4 * W / std::f64::consts::TAU * D);
    let (with, _) = probe_on(&quad(1.0), &env(Some(on)), climb, 0.0);
    let (without, _) = probe_on(&quad(1.0), &env(None), climb, 0.0);
    let (a, b) = (with.motors()[0].clone(), without.motors()[0].clone());
    assert!(a.rpm > b.rpm, "less load spins faster: {} {}", a.rpm, b.rpm);
    let w = a.rpm * std::f64::consts::TAU / 60.0;
    close(a.drag_torque_nm, 1e-7 * w * w, 1e-12, "static coefficient restored");
}

#[test]
fn rotor_drag_opposes_motion_and_counts_the_arm_once() {
    let c = 1e-4;
    let on = RotorAero { rotor_drag_ns_per_m_rad: Some(c), ..off() };
    let (loads, _) = probe(Some(on), Vector::new(3.0, -2.0, 5.0), 0.0);
    close(loads.rotor_drag_body_n[0], -4.0 * c * W * 3.0, 1e-12, "x");
    close(loads.rotor_drag_body_n[1], 4.0 * c * W * 2.0, 1e-12, "y");
    assert_eq!(loads.rotor_drag_body_n[2], 0.0, "nothing along the thrust axis");
    let base = probe(None, Vector::new(3.0, -2.0, 5.0), 0.0).0;
    close(loads.total_torque_nm[2], base.total_torque_nm[2], 1e-12, "symmetric hubs");
    // Pure yaw rate r: each hub moves at r·a√2 and the four moments add.
    let r = 4.0;
    let yaw = probe(Some(on), Vector::ZERO, r).0;
    let moment = yaw.total_torque_nm[2] - probe(None, Vector::ZERO, r).0.total_torque_nm[2];
    close(moment, -4.0 * c * W * r * 2.0 * QUAD_ARM_M * QUAD_ARM_M, 1e-12, "yaw damping");
}

#[test]
fn descent_thrust_matches_the_hand_value() {
    let (h, k) = hover();
    let on = RotorAero { descent: true, ..off() };
    let area = std::f64::consts::PI * R * R;
    // V/v_h = −0.5, −1 and −1.5 at the hover inflow of the thrust made: v_i/v_h from the fit.
    for (x, induced) in [(-0.5, 1.393_312_5), (-1.0, 1.816), (-1.5, 2.082_812_5), (-2.0, 1.026)] {
        // 2ρA s² = T − k((x + v_i/v_h)s − h), solved for s.
        let (a, b) = (2.0 * WIND_RHO * area, k * (x + induced));
        let s = (-b + (b * b + 4.0 * a * (T + k * h)).sqrt()) / (2.0 * a);
        let (loads, _) = probe(Some(on), Vector::Z * (x * s), 0.0);
        close(thrust_z(&loads), 4.0 * a * s * s, 1e-9, "descent");
    }
    let held = |sink: f64| thrust_z(&probe(Some(on), Vector::Z * -sink, 0.0).0);
    close(held(40.0), held(60.0), 1e-12, "held in the windmill brake");
    assert_eq!(probe(Some(on), Vector::Z * h, 0.0).0.rotor_aero_added_thrust_n, 0.0, "climb untouched");
}

#[test]
fn forward_flight_lift_satisfies_both_equations() {
    let (h, k) = hover();
    let on = RotorAero { forward_flight: true, ..off() };
    assert_eq!(probe(Some(on), Vector::ZERO, 0.0), probe(None, Vector::ZERO, 0.0), "still air");
    assert_eq!(probe(Some(on), Vector::Z * h, 0.0), probe(None, Vector::Z * h, 0.0), "pure climb");
    let area = std::f64::consts::PI * R * R;
    let one = vehicle(1.0, &[([0.0; 3], Spin::Ccw)]);
    let mut last = T;
    for speed in [2.0, 5.0, 8.0] {
        let (f, _) = probe_on(&one, &env(Some(on)), Vector::X * speed, 0.0);
        let thrust = thrust_z(f.loads());
        let v = h - (thrust - T) / k;
        close(thrust, 2.0 * WIND_RHO * area * v * (speed * speed + v * v).sqrt(), 1e-9, "momentum");
        assert!(thrust > last, "{speed}");
        last = thrust;
        close(thrust_z(&probe(Some(on), Vector::Y * -speed, 0.0).0),
            thrust_z(&probe(Some(on), Vector::X * speed, 0.0).0), 1e-12, "any heading");
    }
    // The lagged state settles on the same value, so a steady start has no jump.
    let lagged = RotorAero { dynamic_inflow: true, ..on };
    close(thrust_z(probe_on(&one, &env(Some(lagged)), Vector::X * 8.0, 0.0).0.loads()), last, 1e-9, "steady start");
    assert!(RotorAero { blade: None, ..on }.validate().is_err());
}

#[test]
fn a_rotor_behind_another_loses_lift() {
    let (h, k) = hover();
    let on = RotorAero { forward_flight: true, ..off() };
    let lift = |hubs: &[([f64; 3], Spin)], velocity: Vector| {
        let (f, _) = probe_on(&vehicle(1.0, hubs), &env(Some(on)), velocity, 0.0);
        (thrust_z(f.loads()), f.loads().total_torque_nm[1])
    };
    let speed = 8.0;
    let single = lift(&[([0.0; 3], Spin::Ccw)], Vector::X * speed).0;
    let v = h - (single - T) / k;
    let pair = |z: f64| [([0.3, 0.0, 0.0], Spin::Ccw), ([-0.3, 0.0, z], Spin::Cw)];
    for z in [0.0, 0.05] {
        let depth = (z + 0.6 * v / speed) / (0.55 * R);
        let loss = k * 2.0 * v / (1.0 + depth * depth);
        close(2.0 * single - lift(&pair(z), Vector::X * speed).0, loss, 1e-9, "loss");
    }
    assert!(lift(&pair(0.05), Vector::X * speed).0 > lift(&pair(0.0), Vector::X * speed).0, "a higher rear rotor loses less");
    // Less lift behind raises the nose: a negative pitch moment in FLU, reversed when flying backwards.
    assert!(lift(&pair(0.0), Vector::X * speed).1 < 0.0 && lift(&pair(0.0), Vector::X * -speed).1 > 0.0);
    close(lift(&pair(0.0), Vector::Y * speed).0, 2.0 * single, 1e-12, "side by side");
}

#[test]
fn the_rear_rotor_loss_fades_out_in_a_descent() {
    let (h, k) = hover();
    let on = RotorAero { forward_flight: true, ..off() };
    let speed = 8.0;
    let lift = |hubs: &[([f64; 3], Spin)], sink: f64| {
        let (f, _) = probe_on(&vehicle(1.0, hubs), &env(Some(on)), Vector::new(speed, 0.0, -sink), 0.0);
        thrust_z(f.loads())
    };
    // Without `descent` a single rotor makes the level-flight thrust.
    let single = lift(&[([0.0; 3], Spin::Ccw)], 0.0);
    let v = h - (single - T) / k;
    let loss = |sink: f64| 2.0 * single - lift(&[([0.3, 0.0, 0.0], Spin::Ccw), ([-0.3, 0.0, 0.0], Spin::Cw)], sink);
    for part in [0.0, 0.25, 0.5, 0.75] {
        let depth = 0.6 * (1.0 - part) * v / speed / (0.55 * R);
        close(loss(part * v), k * 2.0 * v * (1.0 - part) / (1.0 + depth * depth), 1e-9, "fading");
    }
    for sink in [v, 2.0 * v, 10.0] {
        close(loss(sink) + single, single, 1e-12, "no loss once air rises through the front disc");
    }
}

#[test]
fn dynamic_inflow_decays_with_the_analytic_time_constant() {
    let v = quad(1.0);
    let on = RotorAero { dynamic_inflow: true, ..off() };
    let mut sim = Simulation::with_environment(&v, SimConfig::default(), &env(Some(on)), [0.0, 0.0, 10.0]).unwrap();
    let mut f = flight(&v);
    let mut step = |f: &mut Flight, w: f64| {
        sim.set_velocity(Vector::ZERO, Vector::ZERO);
        f.set_rotor_speeds(&[w; 4]).unwrap();
        f.step(&mut sim, &[0.4; 4]);
        f.loads().rotor_aero_added_thrust_n / 4.0
    };
    assert_eq!(step(&mut f, W), 0.0, "steady inflow keeps the static curve");
    let w2 = 1.2 * W;
    let area = std::f64::consts::PI * R * R;
    let inflow = |w: f64| (2e-5 * w * w / (2.0 * WIND_RHO * area)).sqrt();
    let k = WIND_RHO * area * w2 * R * SIGMA * LIFT / 4.0;
    // τ = (8/3)ρR³ / (4ρπR² v_h + k)
    let tau = 8.0 / 3.0 * WIND_RHO * R.powi(3) / (4.0 * WIND_RHO * area * inflow(w2) + k);
    let dt = SimConfig::default().dt_s;
    for n in 0..10 {
        let extra = step(&mut f, w2);
        let expected = k * (inflow(w2) - inflow(W)) * (-(n as f64) * dt / tau).exp();
        close(extra, expected, 1e-9, "inflow lag");
    }
    assert!(tau > dt && tau < 20.0 * dt, "{tau}");
}

#[test]
fn stopped_rotors_stay_finite_with_every_switch() {
    let all = RotorAero {
        advance_ratio: Some(PropData::ApcSf10x47), rotor_drag_ns_per_m_rad: Some(1e-4),
        dynamic_inflow: true, forward_flight: true, descent: true, coaxial: true, ceiling: true, ..off()
    };
    let v = quad(1.0);
    for velocity in [Vector::ZERO, Vector::Z * -5.0, Vector::new(4.0, 0.0, 5.0)] {
        let mut sim = Simulation::with_environment(&v, SimConfig::default(), &env(Some(all)), [0.0, 0.0, 10.0]).unwrap();
        let mut f = flight(&v);
        f.set_rotor_speeds(&[0.0; 4]).unwrap();
        for throttle in [0.0, 0.0, 0.6, 0.6, 0.0] {
            sim.set_velocity(velocity, Vector::ZERO);
            f.step(&mut sim, &[throttle; 4]);
            let l = f.loads();
            assert!(l.thrust_body_n.iter().chain(&l.total_torque_nm).chain(&l.rotor_drag_body_n).all(|x| x.is_finite()));
        }
        assert!(sim.state().position_m.iter().all(|x| x.is_finite()));
        assert!(f.hash_words().len() > 5, "inflow states are hashed");
    }
    let (f, _) = {
        let mut sim = Simulation::with_environment(&v, SimConfig::default(), &env(Some(all)), [0.0, 0.0, 10.0]).unwrap();
        sim.set_velocity(Vector::Z * -5.0, Vector::ZERO);
        let mut f = flight(&v);
        f.set_rotor_speeds(&[0.0; 4]).unwrap();
        f.step(&mut sim, &[0.0; 4]);
        (f, sim)
    };
    assert_eq!(f.loads().thrust_body_n, [0.0; 3]);
}

#[test]
fn coaxial_wake_reduces_only_the_lower_rotor() {
    let (h, k) = hover();
    let on = RotorAero { coaxial: true, ..off() };
    let stack = vehicle(1.0, &[([0.0, 0.0, 0.1], Spin::Ccw), ([0.0, 0.0, -0.1], Spin::Cw)]);
    let (f, _) = probe_on(&stack, &env(Some(on)), Vector::ZERO, 0.0);
    // Wake 2v_h over half the disc: w = v_h, v_i(w) = 0.618 v_h.
    let loss = k * (1.0 + (1.25_f64.sqrt() - 0.5) - 1.0) * h;
    close(f.loads().rotor_aero_added_thrust_n, -loss, 1e-9, "lower rotor");
    assert_eq!(probe(Some(on), Vector::ZERO, 0.0).0.rotor_aero_added_thrust_n, 0.0, "coplanar quad");
}

#[test]
fn ceiling_covers_the_disc_in_proportion() {
    let on = RotorAero { ceiling: true, ..off() };
    let one = vehicle(1.0, &[([0.0; 3], Spin::Ccw)]);
    let run = |center_x: f64, gap: f64| {
        let mut env = env(Some(on));
        env.obstacles.push(Obstacle {
            id: "slab".into(),
            center: [center_x, 0.0, 10.0 + gap + 0.1],
            quaternion: [0.0, 0.0, 0.0, 1.0],
            shape: ObstacleShape::Box { half_extents: [1.0, 1.0, 0.1] },
            surface: Surface { friction: 0.5, restitution: 0.0 },
        });
        probe_on(&one, &env, Vector::ZERO, 0.0).0.loads().rotor_aero_added_thrust_n
    };
    let full = T * ((0.5 + 0.5 * 1.125_f64.sqrt()).powf(2.0 / 3.0) - 1.0);
    close(run(0.0, R), full, 1e-9, "ceiling at d = R");
    close(run(1.0, R), 0.5 * full, 1e-9, "half covered");
    assert_eq!(run(3.0, R), 0.0);
    assert_eq!(run(0.0, -0.5), 0.0, "a slab below is not a ceiling");
}

#[test]
fn neighbours_load_the_motors_without_changing_thrust_or_trim_torque() {
    let on = RotorAero { interaction: true, ..off() };
    let (base, _) = probe(None, Vector::ZERO, 0.0);
    let (loads, _) = probe(Some(on), Vector::ZERO, 0.0);
    assert_eq!(loads.thrust_body_n, base.thrust_body_n);
    // Opposite spins cancel, so a symmetric quad gets no yaw torque.
    assert!(loads.drag_reaction_torque_nm[2].abs() < 1e-12);
    // Each rotor turns against more torque: it slows by Q (k − 1) dt / J more.
    let v = quad(1.0);
    let speed = |aero| probe_on(&v, &env(aero), Vector::ZERO, 0.0).0.motors()[0].rpm;
    let slower = (speed(None) - speed(Some(on))) * std::f64::consts::TAU / 60.0;
    let spacing = |m: f64| 0.03 * (2.0 - m / D);
    let k = 2.0 * spacing(2.0 * A) + spacing(2.0 * A * 2.0_f64.sqrt());
    let m = &propulsion(&v).motors[0];
    // The motor resists the slowdown within the step at rate λ = (Kt²/R_eff + 2 k ω) / J, with the
    // four motors sharing the pack: R_eff = R + 4 d² R_batt. The load is the step's mean k ω².
    let mean = f64::midpoint(W, speed(None) * std::f64::consts::TAU / 60.0);
    let rate = (0.01 * 0.01 / (0.1 + 4.0 * 0.4 * 0.4 * 0.01) + 2.0 * 1e-7 * W) / m.j;
    let expected = 1e-7 * mean * mean * k / m.j * -(-rate * 1e-3).exp_m1() / rate;
    assert!((slower / expected - 1.0).abs() < 1e-3, "{slower} vs {expected}");
}

#[test]
fn a_wall_pulls_and_tips_the_vehicle_toward_it() {
    let v = quad(1.0);
    let wall = |x: f64| Environment {
        obstacles: vec![Obstacle {
            id: "wall".into(), center: [x + 0.1 * x.signum(), 0.0, 10.0], quaternion: [0.0, 0.0, 0.0, 1.0],
            shape: ObstacleShape::Box { half_extents: [0.1, 20.0, 10.0] }, surface: ground_plane().ground.unwrap(),
        }],
        ..env(Some(RotorAero { wall: true, ..off() }))
    };
    // Near rotor hubs 1.2 R from the face.
    let x = A + 1.2 * R;
    let load = |x: f64| probe_on(&v, &wall(x), Vector::ZERO, 0.0).0.loads().clone();
    let (right, left) = (load(x), load(-x));
    let unit = WIND_RHO * (W / std::f64::consts::TAU).powi(2) * D.powi(4);
    // Two near rotors give the measured vehicle coefficient; the far pair is beyond 3 R.
    let force = right.rotor_drag_body_n[0] / unit;
    assert!((0.0099..0.0115).contains(&force), "{force}");
    assert!((right.rotor_drag_body_n[0] + left.rotor_drag_body_n[0]).abs() < 1e-9);
    assert_eq!(right.thrust_body_n, probe(None, Vector::ZERO, 0.0).0.thrust_body_n);
    assert!(right.total_torque_nm[1] > 0.0 && left.total_torque_nm[1] < 0.0);
    assert_eq!(load(5.0).rotor_drag_body_n, [0.0; 3]);
}

#[test]
fn an_airborne_start_has_the_esc_already_at_its_command() {
    let v = quad(1.0);
    let esc = crate::esc::EscConfig { delay_ticks: 3, idle: 0.06, rise_per_s: 20.0, fall_per_s: 35.0 };
    let run = |esc: Option<crate::esc::EscConfig>, speed: f64| {
        let mut sim = Simulation::with_environment(&v, SimConfig::default(), &env(None), [0.0, 0.0, 10.0]).unwrap();
        let mut f = Flight::new(&v, propulsion(&v), None, Some(WIND_RHO)).unwrap();
        f.set_rotor_speeds(&[speed; 4]).unwrap();
        if let Some(esc) = esc { f.set_esc(esc, 1e-3).unwrap(); }
        for _ in 0..50 { f.step(&mut sim, &[0.4; 4]); }
        f.motors()[0].rpm
    };
    // A held command passes unchanged. From rest it arms at idle, waits and ramps.
    assert_eq!(run(Some(esc), W), run(None, W));
    assert!(run(Some(esc), 0.0) < 0.95 * run(None, 0.0));
}

#[path = "ranges.rs"]
mod ranges;

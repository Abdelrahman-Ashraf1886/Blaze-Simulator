use super::*;
use crate::airflow::{Airflow, Profile};
use crate::ground_effect::MIN_HEIGHT_RATIO;
use crate::rotor_aero::{MAX_BLADE_CLIMB_RATIO, MAX_EDGEWISE_RATIO, REAR_WAKE_HEIGHT_R, MIN_CEILING_R, MIN_DESCENT_RATIO, WALL_NEAREST_R};
use crate::wind::{MAX_SHEAR_HEIGHT_M, MIN_SHEAR_HEIGHT_M};

fn exercise(
    effect: Effect,
    observations: [(f64, bool); 3],
    mut setup: impl FnMut(f64) -> (Flight, Simulation),
) {
    for (input, outside) in observations {
        let (mut f, mut sim) = setup(input);
        let throttle = vec![0.4; f.motor_count()];
        let hash = sim.state_hash_with(&f.hash_words());
        f.set_strict_ranges(true);
        let result = f.try_step(&mut sim, &throttle);
        if outside {
            let error = result.unwrap_err();
            assert_eq!(error.effect, effect);
            assert!(error.excess > 0.0);
            assert!(error.to_string().contains("outside ["));
            assert_eq!(sim.state_hash_with(&f.hash_words()), hash, "refused tick is atomic");
            assert_eq!(f.try_step(&mut sim, &throttle), Err(error));
            assert_eq!(f.range_counts().find(|c| c.worst.effect == effect).unwrap().steps, 1);
        } else {
            assert!(result.is_ok(), "{input}: {result:?}");
        }
    }
}

fn setup(v: &Vehicle, environment: &Environment, at: [f64; 3]) -> (Flight, Simulation) {
    (flight(v), Simulation::with_environment(v, SimConfig::default(), environment, at).unwrap())
}

#[test]
fn advance_ratio_counts_both_ends_and_only_once_per_tick() {
    let v = quad(1.0);
    let environment = env(Some(RotorAero { advance_ratio: Some(PropData::ApcSf10x47), ..off() }));
    let make = |j: f64| {
        let (f, mut s) = setup(&v, &environment, [0.0, 0.0, 10.0]);
        s.set_velocity(Vector::Z * (j * (W / std::f64::consts::TAU * D)), Vector::ZERO);
        (f, s)
    };
    exercise(Effect::AdvanceRatio, [(0.0, false), (0.4, false), (-0.1, true)], make);
    exercise(Effect::AdvanceRatio, [(0.782, false), (0.4, false), (0.9, true)], make);
    let (mut f, mut s) = make(0.9);
    for _ in 0..2 {
        s.set_velocity(Vector::Z * (0.9 * (W / std::f64::consts::TAU * D)), Vector::ZERO);
        f.set_rotor_speeds(&[W; 4]).unwrap();
        f.try_step(&mut s, &[0.4; 4]).unwrap();
    }
    let count = f.range_counts().next().unwrap();
    assert_eq!(count.steps, 2);
}

#[test]
fn descending_below_the_vortex_ring_fit_refuses_before_stepping() {
    let v = quad(1.0);
    let environment = env(Some(RotorAero { descent: true, ..off() }));
    exercise(Effect::Descent, [(MIN_DESCENT_RATIO, false), (-1.0, false), (-2.01, true)], |x| {
        let (f, mut s) = setup(&v, &environment, [0.0, 0.0, 10.0]);
        s.set_velocity(Vector::Z * (x * hover().0), Vector::ZERO);
        (f, s)
    });
}

#[test]
fn dynamic_inflow_reports_unsupported_axial_flow() {
    let v = quad(1.0);
    let environment = env(Some(RotorAero { dynamic_inflow: true, ..off() }));
    let make = |x: f64| {
        let (f, mut s) = setup(&v, &environment, [0.0, 0.0, 10.0]);
        s.set_velocity(Vector::Z * (x * hover().0), Vector::ZERO);
        (f, s)
    };
    exercise(Effect::DynamicInflow, [(MAX_BLADE_CLIMB_RATIO, false), (0.4, false), (1.31, true)], make);
    exercise(Effect::DynamicInflow, [(0.0, false), (0.4, false), (-0.1, true)], make);
}

#[test]
fn forward_flight_reports_speeds_beyond_the_comparison() {
    let v = quad(1.0);
    let environment = env(Some(RotorAero { forward_flight: true, ..off() }));
    exercise(Effect::ForwardFlight, [(0.0, false), (0.99 * MAX_EDGEWISE_RATIO, false), (1.01 * MAX_EDGEWISE_RATIO, true)], |mu| {
        let (f, mut s) = setup(&v, &environment, [0.0, 0.0, 10.0]);
        s.set_velocity(Vector::X * (mu * W * R), Vector::ZERO);
        (f, s)
    });
}

#[test]
fn rear_wake_reports_heights_beyond_the_measured_ones() {
    let environment = env(Some(RotorAero { forward_flight: true, ..off() }));
    exercise(Effect::RearWake, [(0.0, false), (0.99 * REAR_WAKE_HEIGHT_R, false), (1.01 * REAR_WAKE_HEIGHT_R, true)], |z| {
        let v = vehicle(1.0, &[([0.2, 0.0, 0.0], Spin::Ccw), ([-0.2, 0.0, z * R], Spin::Cw)]);
        let (f, mut s) = setup(&v, &environment, [0.0, 0.0, 10.0]);
        s.set_velocity(Vector::X * 5.0, Vector::ZERO);
        (f, s)
    });
}

#[test]
fn coupling_range_checks_apply_to_candidate_neighbours() {
    let test = |effect, rows| {
        exercise(effect, rows, |height| {
            let lateral = if effect == Effect::Coaxial { 0.0 } else { 2.0 * R };
            let v = vehicle(1.0, &[([0.0, 0.0, 0.0], Spin::Ccw), ([lateral, 0.0, height * R], Spin::Cw)]);
            let aero = RotorAero { coaxial: effect == Effect::Coaxial, interaction: effect == Effect::NeighbourHeight, ..off() };
            setup(&v, &env(Some(aero)), [0.0, 0.0, 10.0])
        });
    };
    test(Effect::Coaxial, [(1.0, false), (1.2, false), (0.9, true)]);
    test(Effect::NeighbourHeight, [(0.5, false), (0.4, false), (0.6, true)]);
}

#[test]
fn surface_ranges_check_ground_wall_and_ceiling() {
    let v = vehicle(1.0, &[([0.0; 3], Spin::Ccw)]);
    let mut definition = v.definition;
    definition.parts[0].shape = crate::vehicle::CollisionShape::Box { half_extents: [0.01; 3] };
    let v = Vehicle::from_definition(definition).unwrap();
    let radius = 0.125;
    for (effect, bound) in [(Effect::Ground, MIN_HEIGHT_RATIO), (Effect::Wall, WALL_NEAREST_R), (Effect::Ceiling, MIN_CEILING_R)] {
        exercise(effect, [(bound, false), (bound + 0.1, false), (bound - 0.1, true)], |d| {
            let aero = RotorAero { radius_m: radius, wall: effect == Effect::Wall, ceiling: effect == Effect::Ceiling, ..off() };
            let mut e = env(Some(aero));
            let gap = d * radius;
            let surface = e.ground.unwrap();
            let at = if effect == Effect::Ground {
                [0.0, 0.0, gap]
            } else {
                e.ground = None;
                let (center, half_extents) = if effect == Effect::Wall {
                    ([gap + 0.125, 0.0, 0.0], [0.125, 10.0, 10.0])
                } else {
                    ([0.0, 0.0, gap + 0.125], [10.0, 10.0, 0.125])
                };
                e.obstacles.push(Obstacle {
                    id: "surface".into(), center,
                    shape: ObstacleShape::Box { half_extents },
                    quaternion: [0.0, 0.0, 0.0, 1.0], surface,
                });
                [0.0; 3]
            };
            let (mut f, s) = setup(&v, &e, at);
            if effect == Effect::Ground {
                f.set_ground_effect(&[radius]).unwrap();
            }
            (f, s)
        });
    }
}

#[test]
fn wind_ranges_count_height_holds_and_refusals() {
    let v = vehicle(1.0, &[([0.0; 3], Spin::Ccw)]);
    for (effect, lo, hi, wind) in [
        (Effect::WindShear, MIN_SHEAR_HEIGHT_M, MAX_SHEAR_HEIGHT_M,
            json!({"fromDeg": 0, "gust": null, "mean": {"kind": "shear", "speedAt20FtMps": 5, "roughness": {"kind": "categoryC"}}})),
        (Effect::Dryden, crate::turbulence::MIN_HEIGHT_M, crate::turbulence::MAX_HEIGHT_M,
            json!({"fromDeg": 0, "gust": null, "mean": {"kind": "constant", "speedMps": 5}, "turbulence": {"kind": "dryden", "seed": 1}})),
        (Effect::CampusWind, 0.0, 30.0,
            json!({"fromDeg": 0, "gust": null, "mean": {"kind": "constant", "speedMps": 5}})),
    ] {
        let make = |z| {
            let mut e = Environment::default();
            e.airflow = (effect == Effect::CampusWind).then_some(Airflow { profile: Profile::AlameinV2, gust_seed: None });
            let (mut f, s) = setup(&v, &e, [0.0, 0.0, z]);
            f.set_wind(Wind::from_json(&wind).unwrap());
            (f, s)
        };
        exercise(effect, [(lo, false), (10.0, false), (lo - 0.1, true)], make);
        exercise(effect, [(hi, false), (10.0, false), (hi + 0.1, true)], make);
    }
}

#[test]
fn throttle_and_fitted_map_domains_are_distinct() {
    let v = quad(1.0);
    let (mut f, mut s) = setup(&v, &env(None), [0.0, 0.0, 10.0]);
    for motor in &mut f.propulsion.motors {
        motor.map = vec![[0.4, 0.4], [0.8, 0.8]];
    }
    f.set_strict_ranges(true);
    for x in [0.0, 0.4, 0.6, 0.8] {
        f.try_step(&mut s, &[x; 4]).unwrap();
    }
    assert_eq!(f.try_step(&mut s, &[0.3; 4]).unwrap_err().effect, Effect::ThrottleMap);
    let (mut f, mut s) = setup(&v, &env(None), [0.0, 0.0, 10.0]);
    f.set_strict_ranges(true);
    for x in [0.0, 0.6, 1.0] {
        f.try_step(&mut s, &[x; 4]).unwrap();
    }
    assert_eq!(f.try_step(&mut s, &[1.1; 4]).unwrap_err().effect, Effect::Throttle);
}

#[test]
fn tick_ranges_reset_and_keep_the_worst_sample() {
    let (mut f, mut s) = setup(&quad(1.0), &env(None), [0.0, 0.0, 10.0]);
    f.try_step(&mut s, &[-0.1, 1.5, 0.4, 0.4]).unwrap();
    assert!(f.last_rotor_output().outside_range);

    f.try_step(&mut s, &[0.4; 4]).unwrap();
    assert!(!f.last_rotor_output().outside_range);
    assert_eq!(f.range_counts().next().unwrap().steps, 1);

    f.set_strict_ranges(true);
    let error = f.try_step(&mut s, &[-0.125, 0.4, 0.4, 0.4]).unwrap_err();
    assert_eq!(error.value, -0.125);
    let count = f.range_counts().next().unwrap();
    assert_eq!(count.steps, 2);
    assert_eq!(count.worst.value, 1.5);
    assert!(!f.last_rotor_output().outside_range);
}

#[test]
fn rotor_output_uses_the_speeds_before_integration() {
    let (mut f, mut s) = setup(&quad(1.0), &env(None), [0.0, 0.0, 10.0]);
    f.set_rotor_speeds(&[W; 4]).unwrap();
    let power = f.propulsion.motors[0].drag_torque(W) * W;
    f.try_step(&mut s, &[0.0; 4]).unwrap();
    f.set_rotor_speeds(&[0.0; 4]).unwrap();
    let output = f.last_rotor_output();
    assert_eq!(output.min_shaft_power_w.to_bits(), power.to_bits());
    assert_eq!(output.shaft_power_w.to_bits(), (4.0 * power).to_bits());
}

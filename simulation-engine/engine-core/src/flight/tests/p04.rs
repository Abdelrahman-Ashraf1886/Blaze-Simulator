//! P04 tests use the normal Flight step, including the per-motor force path.
//! Prescribed poses and velocities isolate aerodynamic loads from the controller.
use super::*;
use crate::airflow::{Airflow, Profile};
use crate::environment::{Obstacle, ObstacleShape};

const DOOR: Vector = Vector::new(425.59231, 107.27964, 1.79);
const FIELD: Airflow = Airflow {
    profile: Profile::AlameinV1,
    gust_seed: None,
};
const RADIUS: f64 = 0.10;
const OMEGA: f64 = 350.0;
const THRUST: f64 = 2e-5 * OMEGA * OMEGA;

fn constant(speed: f64, bearing: f64) -> Wind {
    Wind::from_json(
        &json!({"fromDeg": bearing, "mean":{"kind":"constant","speedMps":speed},"gust":null}),
    )
    .unwrap()
}

fn probe(env: &Environment, pos: Vector, wind: Wind, velocity: Vector, yaw_rate: f64) -> StepLoads {
    let v = quad(1.0);
    let mut sim = Simulation::with_environment(&v, SimConfig::default(), env, arr(pos)).unwrap();
    sim.set_velocity(velocity, Vector::Z * yaw_rate);
    let drag = BodyDrag {
        cd_body: [1.0; 3],
        area_m2: [0.01; 3],
    };
    let mut f = Flight::new(&v, propulsion(&v), Some(drag), Some(WIND_RHO)).unwrap();
    f.set_rotor_speeds(&[OMEGA; 4]).unwrap();
    f.set_wind(wind);
    f.set_ground_effect(&[RADIUS; 4]).unwrap();
    f.step(&mut sim, &[0.4; 4]);
    assert!(!f.loads().wind_invalid);
    f.loads().clone()
}

fn passing_platform(top: f64, airflow: Option<Airflow>) -> Environment {
    let mut env = Environment::from_json(&json!({
        "ground": {"friction": 0.5, "restitution": 0}, "obstacles": [],
        "movers": [{"id": "platform", "type": "box", "halfExtents": [1, 1, 0.125],
            "friction": 0.5, "restitution": 0, "loop": false, "path": [
                {"timeMs": 0, "positionM": [0, 0, top - 0.125], "yawRad": 0},
                {"timeMs": 200, "positionM": [2, 0, top - 0.125], "yawRad": 0}
            ]}]
    })).unwrap();
    env.airflow = airflow;
    env
}

#[test]
fn mover_overhead_leaves_hover_loads_unchanged() {
    for airflow in [None, Some(FIELD)] {
        let clear = Environment { airflow, ..ground_plane() };
        let overhead = passing_platform(3., airflow);
        let hover = |env| probe(env, Vector::Z * 2., shear_wind(), Vector::ZERO, 0.);
        assert_eq!(hover(&overhead), hover(&clear), "airflow {airflow:?}");
        assert_eq!(overhead.height_below(0., 0.), Some(0.));
    }
}

#[test]
fn mover_top_adds_ground_effect_at_ground_relative_wind_speed() {
    for airflow in [None, Some(FIELD)] {
        let clear = Environment { airflow, ..ground_plane() };
        let platform = passing_platform(1.875, airflow);
        let hover = |env| probe(env, Vector::Z * 2., shear_wind(), Vector::ZERO, 0.);
        let baseline = hover(&clear);
        let loads = hover(&platform);
        let expected = ground_effect::thrust_ratio(&RotorInput {
            hub_height_m: 0.125, radius_m: RADIUS,
            horizontal_airspeed_m_s: vec(baseline.wind_com_world_mps).length(),
            thrust_n: THRUST, air_density_kg_m3: WIND_RHO,
        }).unwrap();
        assert!(loads.ground_effect_added_thrust_n > baseline.ground_effect_added_thrust_n);
        close(loads.ground_effect_added_thrust_n, 4. * THRUST * (expected.ratio - 1.), 1e-12, "platform");
    }
}

#[test]
fn mover_passing_below_preserves_wind_and_turbulence() {
    let trace = |env: Environment| {
        let v = quad(1.);
        let mut sim = Simulation::with_environment(&v, SimConfig::default(), &env, [0., 0., 2.]).unwrap();
        let mut flight = Flight::new(&v, propulsion(&v), None, Some(WIND_RHO)).unwrap();
        flight.set_wind(Wind::from_json(&json!({
            "fromDeg": 0, "mean": {"kind": "shear", "speedAt20FtMps": 4,
                "roughness": {"kind": "categoryC"}},
            "gust": null, "turbulence": {"kind": "dryden", "seed": 7}
        })).unwrap());
        let mut samples = Vec::new();
        for _ in 0..200 {
            let handle = sim.vehicle_body();
            sim.world_mut().bodies[handle].set_translation(Vector::Z * 2., true);
            sim.set_velocity(Vector::ZERO, Vector::ZERO);
            flight.step(&mut sim, &[0.; 4]);
            samples.push(flight.loads().wind_com_world_mps);
        }
        samples
    };
    let baseline = trace(Environment { airflow: Some(FIELD), ..ground_plane() });
    let passing = trace(passing_platform(1.5, Some(FIELD)));
    for (a, b) in baseline.iter().zip(&passing) {
        assert_eq!(a, b);
    }
}

#[test]
fn t041_relative_velocity_and_sign() {
    let env = Environment {
        airflow: Some(FIELD),
        ..ground_plane()
    };
    let pos = 10.0 * Vector::Z;
    let drag = |x, speed| probe(&env, pos, constant(speed, 0.0), Vector::X * x, 0.0).drag_body_n;
    for i in -20..=20 {
        let x = i as f64 * 0.5;
        let [fx, fy, fz] = drag(x, 0.0);
        assert_eq!([fx, fy, fz], drag(x - 4.0, 4.0));
        assert_eq!([fx, fy, fz], [-drag(-x, 0.0)[0], 0.0, 0.0]);
        close(fx, -0.5 * WIND_RHO * 0.01 * x * x.abs(), 1e-12, "axis drag");
        println!("P04_DRAG,{x},{fx}");
    }
    assert_eq!(drag(-4.0, 4.0), [0.0; 3]);
}

#[test]
fn t041_hub_air_uses_pure_yaw_and_crosswind() {
    let env = Environment {
        airflow: Some(FIELD),
        ..ground_plane()
    };
    let pos = Vector::Z * 0.25;
    for (speed, yaw) in [(0., 0.), (0., 8.), (3., 0.), (3., 8.)] {
        let loads = probe(&env, pos, constant(speed, 0.), Vector::ZERO, yaw);
        let mut expected = 0.;
        let mut roll = 0.;
        for y in [-QUAD_ARM_M, QUAD_ARM_M] {
            let horizontal = (-yaw * y - loads.wind_com_world_mps[0]).hypot(yaw * QUAD_ARM_M);
            let effect = ground_effect::thrust_ratio(&RotorInput {
                hub_height_m: pos.z,
                radius_m: RADIUS,
                horizontal_airspeed_m_s: horizontal,
                thrust_n: THRUST,
                air_density_kg_m3: WIND_RHO,
            })
            .unwrap();
            expected += 2. * THRUST * (effect.ratio - 1.);
            roll += 2. * y * THRUST * effect.ratio;
        }
        close(
            loads.ground_effect_added_thrust_n,
            expected,
            1e-12,
            "hub speed",
        );
        close(loads.arm_torque_nm[0], roll, 1e-12, "hub roll");
        if yaw != 0. && speed != 0. {
            assert!(roll.abs() > 1e-6);
        }
    }
}

fn slab(id: &str, x: f64, top: f64) -> Obstacle {
    Obstacle {
        id: id.into(),
        center: [x, 0., top - 0.05],
        quaternion: [0., 0., 0., 1.],
        shape: ObstacleShape::Box {
            half_extents: [1., 1., 0.05],
        },
        surface: Surface {
            friction: 0.6,
            restitution: 0.,
        },
    }
}

#[test]
fn t043_partial_platform_ceiling_self_and_open_space() {
    let v = quad(1.);
    let mut env = Environment {
        airflow: Some(FIELD),
        obstacles: vec![
            slab("ceiling", 0., 2.),
            slab("platform", 1., 0.787),
            slab("lower", 1., 0.60),
        ],
        ..Default::default()
    };
    let sim = Simulation::with_environment(&v, SimConfig::default(), &env, [0., 0., 1.]).unwrap();
    let query = |x| sim.rotor_footprint(Vector::new(x, 0., 1.), RADIUS).unwrap();
    // At the CoM the query starts inside the aircraft. Only fixed faces count.
    assert_eq!(query(0.).disc_m.iter().flatten().count(), 16);
    assert_eq!(query(-0.15).hub_m, None);
    close(query(0.15).hub_m.unwrap(), 0.213, 1e-12, "nearest");
    let flat = probe(
        &env,
        Vector::new(0.5, 0., 1.),
        Wind::calm(),
        Vector::ZERO,
        0.,
    );
    let half = probe(&env, Vector::Z, Wind::calm(), Vector::ZERO, 0.);
    close(
        half.ground_effect_added_thrust_n,
        flat.ground_effect_added_thrust_n / 2.,
        1e-12,
        "half platform",
    );
    assert!(half.arm_torque_nm[1] < 0.);
    assert!(matches!(
        half.ground_effect_status[1],
        RotorGroundEffect::Inactive
    ));
    let edge = probe(
        &env,
        Vector::new(-0.15, 0., 1.),
        Wind::calm(),
        Vector::ZERO,
        0.,
    );
    close(
        edge.ground_effect_added_thrust_n,
        flat.ground_effect_added_thrust_n / 4.,
        1e-12,
        "two half discs",
    );
    env.ground = ground_plane().ground;
    let sim = Simulation::with_environment(&v, SimConfig::default(), &env, [0., 0., 1.]).unwrap();
    let disc = sim.rotor_footprint(Vector::Z, RADIUS).unwrap();
    assert_eq!(disc.disc_m.iter().filter(|&&d| d == Some(1.)).count(), 16);
}

#[test]
fn t042_force_sweep() {
    for (mode, airflow) in [("before", None), ("after", Some(FIELD))] {
        let env = Environment {
            airflow,
            obstacles: vec![slab("floor", 0., 0.787)],
            ..ground_plane()
        };
        for i in 0..=40 {
            let z = 1.0 + (i as f64 - 4.) * 0.025;
            let loads = probe(&env, Vector::Z * z, Wind::calm(), Vector::ZERO, 0.);
            let h = z - if airflow.is_some() { 0.787 } else { 0. };
            let expected = 4. * THRUST * (1. / (1. - (RADIUS / (4. * h)).powi(2)) - 1.);
            close(
                loads.ground_effect_added_thrust_n,
                expected,
                1e-12,
                "floor response",
            );
            println!(
                "P04_GAIN,{mode},{i},{z},{h},{}",
                loads.ground_effect_added_thrust_n
            );
        }
    }
}

#[test]
fn t044_door_pass_and_gust_replay() {
    let v = quad(1.);
    let (sin, cos) = 2.600541_f64.sin_cos();
    let heading = Vector::new(cos, sin, 0.);
    let pass = |field: Option<Airflow>| {
        let env = Environment {
            airflow: field,
            ..ground_plane()
        };
        let mut sim =
            Simulation::with_environment(&v, SimConfig::default(), &env, arr(DOOR)).unwrap();
        let drag = BodyDrag {
            cd_body: [1.; 3],
            area_m2: [0.01; 3],
        };
        let mut f = Flight::new(&v, propulsion(&v), Some(drag), Some(WIND_RHO)).unwrap();
        f.set_wind(constant(6., 31.));
        let handle = sim.vehicle_body();
        let mut trace = Vec::new();
        for i in 0..=4000 {
            let d = i as f64 * DT * 4. - 8.;
            sim.world_mut().bodies[handle].set_translation(DOOR + heading * d, true);
            sim.set_velocity(heading * 4., Vector::ZERO);
            f.step(&mut sim, &[0.; 4]);
            let loads = f.loads();
            assert!(!loads.wind_invalid);
            trace.push([
                d,
                vec(loads.wind_com_world_mps).length(),
                vec(loads.drag_body_n).dot(heading),
            ]);
        }
        trace
    };
    let seeded = |seed| {
        Some(Airflow {
            gust_seed: Some(seed),
            ..FIELD
        })
    };
    let after = pass(seeded(42));
    assert_eq!(after, pass(seeded(42)));
    let other = pass(seeded(43));
    assert_ne!(after, other);
    for trace in [&after, &other] {
        assert!(trace.windows(2).all(|p| (p[1][1] - p[0][1]).abs() < 0.015));
        assert!(trace[4000][1] < trace[0][1] * 0.2);
    }
    let before = pass(None);
    for (mode, trace) in [("before", before), ("after", after), ("seed43", other)] {
        for (tick, [d, w, f]) in trace.into_iter().enumerate().step_by(20) {
            println!("P04_PASS,{mode},{tick},{d},{w},{f}");
        }
    }
}

#[test]
fn t044_layers_and_directional_lee() {
    let (s, c) = 1.029744259_f64.sin_cos();
    let along = Vector::new(-s, c, 0.);
    let point = Vector::new(408.748974, 117.400143, 10.) + along * 25.;
    let factor = |p, dir| FIELD.factors(p, 10., 0., dir).0;
    assert!(factor(point, along) < 0.7);
    assert_eq!(factor(point, -along), 1.);
    assert_eq!(factor(point + Vector::Z * 20., along), 1.);
    for (z, want) in [(0., 0.7), (3., 0.85), (10., 1.), (100., 1.)] {
        close(
            FIELD.factors(Vector::Z * z, z, 0., along).0,
            want,
            1e-12,
            "layer",
        );
    }
}

#[test]
fn t044_dryden_zero_and_small_relative_speed() {
    let wind = Wind::from_json(&json!({"fromDeg":0,"mean":{"kind":"constant","speedMps":4},
        "gust":null,"turbulence":{"kind":"dryden","seed":7}}))
    .unwrap();
    for delta in [0., 1e-10, 0.01] {
        let v = quad(1.);
        let env = Environment {
            airflow: Some(FIELD),
            ..ground_plane()
        };
        let mut sim =
            Simulation::with_environment(&v, SimConfig::default(), &env, [0., 0., 3.]).unwrap();
        let mut f = Flight::new(&v, propulsion(&v), None, Some(WIND_RHO)).unwrap();
        f.set_wind(wind);
        let handle = sim.vehicle_body();
        let mut first = None;
        for _ in 0..256 {
            sim.world_mut().bodies[handle].set_translation(Vector::Z * 3., true);
            sim.set_velocity(Vector::X * (-4. * 0.85 + delta), Vector::ZERO);
            f.step(&mut sim, &[0.; 4]);
            let t = f.loads().turbulence.unwrap();
            assert!(
                t.below_range && !f.loads().wind_invalid && vec(t.velocity_world_mps).is_finite()
            );
            if delta == 0. {
                assert_eq!(
                    *first.get_or_insert(t.velocity_world_mps),
                    t.velocity_world_mps
                );
            }
        }
    }
}

//! P02 contact checks and V8 sensor regression, entirely inside engine-core.
//! All loads are synthetic. This exercises the rigid body and its proxies,
//! not a powered aircraft, rotating-blade damage model or external autopilot.
use engine_core::{
    environment::{Environment, Obstacle, ObstacleShape, Surface},
    land_detector::{LandDetector, LandDetectorInput, LandDetectorParams},
    math::STANDARD_GRAVITY as G,
    sim::{BodyInput, SimConfig, Simulation},
    vehicle::{recompute_totals, CollisionShape, PartBody, ShapePose, Vehicle, VehicleDefinition},
};
use rapier3d_f64::math::{Rotation, Vector};
use serde::Deserialize;

const IDENTITY: [f64; 4] = [0., 0., 0., 1.];
const TILE: Surface = Surface {
    friction: 0.65,
    restitution: 0.05,
};
const ZERO_G: SimConfig = SimConfig {
    dt_s: 0.001,
    gravity_mps2: 0.0,
};

fn brick(name: &str, mass: f64, com: [f64; 3], half_extents: [f64; 3]) -> PartBody {
    let [x, y, z] = half_extents.map(|h| mass * h * h / 3.);
    PartBody {
        part_id: name.into(),
        mass_kg: mass,
        com,
        inertia: [y + z, x + z, x + y, 0., 0., 0.],
        pose: ShapePose {
            position: com,
            quaternion: IDENTITY,
        },
        shape: CollisionShape::Box { half_extents },
    }
}

fn vehicle(parts: Vec<PartBody>) -> Vehicle {
    let totals = recompute_totals(&parts);
    Vehicle::from_definition(VehicleDefinition {
        version: 1,
        parts,
        motors: vec![],
        total_mass_kg: totals.mass_kg,
        com: totals.com,
        inertia: totals.inertia,
        missing_mass: vec![],
    })
    .unwrap()
}

fn body() -> PartBody {
    brick("body", 1.0, [0.; 3], [0.12, 0.09, 0.03])
}

// T02.4. The support pads extend from z = -0.03 to -0.10 in body coordinates.
// Calculate the lowest box vertex even when the four-pad assembly tilts.
#[test]
fn landing_on_one_and_four_pads() {
    for pads in [1, 4] {
        let mut parts = vec![body()];
        for i in 0..pads {
            let (x, y) = if pads == 1 {
                (0., 0.)
            } else {
                (
                    if i & 1 == 0 { 0.09 } else { -0.09 },
                    if i & 2 == 0 { 0.06 } else { -0.06 },
                )
            };
            parts.push(brick(
                &format!("pad{i}"),
                0.12 / f64::from(pads),
                [x, y, -0.065],
                // Equal support footprint and total mass for the skid and four feet.
                if pads == 1 {
                    [0.109, 0.074, 0.035]
                } else {
                    [0.019, 0.014, 0.035]
                },
            ));
        }
        let v = vehicle(parts);
        let ground = Environment {
            ground: Some(TILE),
            ..Default::default()
        };
        let mut sim =
            Simulation::with_environment(&v, SimConfig::default(), &ground, [0., 0., 0.5]).unwrap();
        let mut detector = LandDetector::new(LandDetectorParams::default()).unwrap();
        let mut peak_penetration = 0_f64;
        let mut landed_at = None;
        let mass = v.totals.mass_kg;
        let initial = mass * G * sim.state().com_m[2];
        for tick in 1..=2500 {
            let before = Vector::from_array(sim.state().linear_velocity_mps);
            sim.step(&BodyInput::default());
            let s = sim.state();
            let [x, y, z, w] = s.quaternion;
            let inv = Rotation::from_xyzw(x, y, z, w).inverse();
            let up = inv * Vector::Z;
            for pad in &v.definition.parts[1..] {
                let CollisionShape::Box { half_extents } = pad.shape else {
                    unreachable!()
                };
                let lowest = s.position_m[2] + up.dot(Vector::from_array(pad.pose.position))
                    - up.abs().dot(Vector::from_array(half_extents));
                assert!(lowest.is_finite());
                peak_penetration = peak_penetration.max(-lowest);
            }
            // Allow gravity acting over one worst-case step at impact.
            let total = sim.kinetic_energy() + mass * G * s.com_m[2];
            assert!(total <= initial + mass * G * (2. * G * 0.4).sqrt() * 0.001);
            let velocity = Vector::from_array(s.linear_velocity_mps);
            let specific_force = inv * ((velocity - before) * 1000. + Vector::Z * G);
            let now_us = tick * 1000;
            let detection = detector.step(LandDetectorInput {
                now_us,
                armed: true,
                local_position_timestamp_us: now_us,
                vertical_velocity_up_m_s: Some(velocity.z),
                horizontal_velocity_m_s: Some([velocity.x, velocity.y]),
                body_rates_rad_s: s.angular_velocity_body_radps,
                specific_force_body_m_s2: specific_force.to_array(),
                // Clear the detector's initial landed flag at the release tick.
                collective_thrust: if tick == 1 { 0.5 } else { 0.0 },
                hover_thrust_estimate_update: None,
                climb_rate_control_enabled: true,
                vertical_velocity_setpoint_up_m_s_update: Some(-0.7),
            });
            if detection.landed || tick > 2000 {
                assert!(
                    sim.touching_ground() && velocity.length() < 1e-3,
                    "{pads} pads moving at t={} s",
                    s.time_s
                );
                assert!(Vector::from_array(s.angular_velocity_radps).length() < 1e-3);
            }
            if detection.landed {
                landed_at.get_or_insert(s.time_s);
            }
            if tick > 2000 {
                assert!(detection.landed);
            }
        }
        let (events, lost) = sim.contacts();
        assert_eq!(lost, 0);
        for i in 0..pads {
            assert!(events.iter().any(|e| e.part_id == format!("pad{i}")
                && e.with == "ground"
                && e.impulse_ns > 0.));
        }
        assert!(
            !events.iter().any(|e| e.part_id == "body"),
            "{pads} pad support, body hit at {:?}",
            events.iter().find(|e| e.part_id == "body")
        );
        println!(
            "P02_DROP,{pads},max_penetration_m,{peak_penetration:.8},landed_s,{:.3}",
            landed_at.unwrap()
        );
        // 1 ms sampling can cross the plane by up to one tick of impact speed.
        assert!(peak_penetration < (2. * G * 0.4).sqrt() * 0.001 + 0.0001);
        assert!((sim.state().position_m[2] - 0.1).abs() < 0.0005);
    }
}

// T02.5. The top bar is a rigid surrogate for the swept propeller envelope.
// A 20 mm barrier blocks the centre, but a 1 m doorway lets it through.
// Offset the centre 31 cm, so only the rotor envelope overlaps a jamb.
#[test]
fn thin_barrier_and_doorway() {
    let v = vehicle(vec![
        body(),
        brick("rotor-envelope", 0.08, [0., 0., 0.045], [0.15, 0.28, 0.005]),
    ]);
    let slab = |y: f64| Obstacle {
        id: format!("panel-{y}"),
        center: [1., y, 1.],
        quaternion: IDENTITY,
        shape: ObstacleShape::Box {
            half_extents: [0.01, 0.5, 0.4],
        },
        surface: TILE,
    };
    for speed in [1., 5., 10.] {
        for (case, y, obstacles) in [
            ("clear", 0., vec![slab(-1.), slab(1.)]),
            ("closed", 0., vec![slab(0.)]),
            ("rotor", 0.31, vec![slab(-1.), slab(1.)]),
        ] {
            let env = Environment {
                obstacles,
                ..Default::default()
            };
            let mut sim = Simulation::with_environment(&v, ZERO_G, &env, [0., y, 1.]).unwrap();
            // Accelerate for 50 ms, coast through the obstacle plane.
            let input = BodyInput {
                force_body_n: Vector::X * (speed / 0.05 * v.totals.mass_kg),
                ..Default::default()
            };
            for _ in 0..50 {
                sim.step(&input);
            }
            assert!((sim.state().linear_velocity_mps[0] - speed).abs() < 1e-9);
            for _ in 0..(1700. / speed) as u32 {
                sim.step(&BodyInput::default());
                if case != "clear" && !sim.contacts().0.is_empty() {
                    break;
                }
            }
            let x = sim.state().position_m[0];
            let (events, lost) = sim.contacts();
            assert_eq!(lost, 0);
            if case == "clear" {
                assert!(x > 1.6 && events.is_empty());
            } else {
                let first = events.first().expect("missed the thin panel");
                assert_eq!(first.part_id, "rotor-envelope");
                assert_eq!(
                    first.with,
                    if case == "closed" {
                        "obstacle:panel-0"
                    } else {
                        "obstacle:panel-1"
                    }
                );
                assert!(first.impulse_ns > 0. && x < 1.);
            }
            println!(
                "P02_WALL,{case},speed_mps,{speed},x_m,{x:.5},contacts,{}",
                events.len()
            );
        }
    }
}

// Read the same dimensions and yaw angles as the V8 TS asset loader.
// These are ENU metres, with full box dimensions and Z-axis cylinders.
#[derive(Deserialize)]
struct Fixture {
    id: String,
    center: [f64; 3],
    #[serde(flatten)]
    shape: Shape,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Shape {
    Box { size: [f64; 3], yaw: f64 },
    Cylinder { radius: f64, height: f64 },
}

fn campus() -> Environment {
    let fixtures: Vec<Fixture> =
        serde_json::from_str(include_str!("../../../src/domain/alamein-colliders.json")).unwrap();
    assert_eq!(
        fixtures.len(),
        1240,
        "Check the fixture version before changing V8 goldens"
    );
    let obstacles = fixtures
        .into_iter()
        .map(|f| {
            let (shape, quaternion) = match f.shape {
                Shape::Box { size, yaw } => {
                    let (s, c) = (0.5 * yaw).sin_cos();
                    (
                        ObstacleShape::Box {
                            half_extents: size.map(|d| d / 2.),
                        },
                        [0., 0., s, c],
                    )
                }
                Shape::Cylinder { radius, height } => {
                    (ObstacleShape::Cylinder { radius, height }, IDENTITY)
                }
            };
            Obstacle {
                id: f.id,
                center: f.center,
                shape,
                quaternion,
                surface: TILE,
            }
        })
        .collect();
    Environment {
        ground: Some(TILE),
        obstacles,
        ..Default::default()
    }
}

// T11.5 V8 ideal rays only. The vehicle starts at identity, so rotate its rays
// by the recorded ENU heading. The zero-load tick populates the query pipeline.
#[test]
fn engineering_door_and_hall_ranges() {
    let env = campus();
    let v = vehicle(vec![body()]);
    // Coordinates and yaw from Checks/Engineering_route.csv. The final
    // duplicate location has a deliberately lower sensor height.
    for (place, x, y, yaw, z, cases) in [
        (
            "Landing",
            426.70663,
            106.61010,
            2.600541,
            1.79,
            &[(36, 1.540)][..],
        ),
        (
            "Door",
            425.59231,
            107.27964,
            2.600541,
            1.79,
            &[(36, 3.0), (72, 0.994)],
        ),
        (
            "Reception",
            418.90641,
            111.29694,
            3.542541,
            1.79,
            &[(36, 5.836)],
        ),
        ("Turn", 413.27117, 108.90810, 2.600541, 1.79, &[(36, 3.260)]),
        (
            "Passage",
            408.64246,
            111.68931,
            2.192909,
            1.79,
            &[(36, 2.463)],
        ),
        (
            "Exhibits",
            407.24598,
            113.63670,
            2.600541,
            1.79,
            &[(36, 2.490)],
        ),
        (
            "Hall",
            404.33161,
            115.38783,
            1.029744,
            1.79,
            &[(36, 2.655), (720, 2.612)],
        ),
        ("Hall", 404.33161, 115.38783, 1.029744, 1.70, &[(36, 0.895)]),
    ] {
        let mut sim = Simulation::with_environment(&v, ZERO_G, &env, [x, y, z]).unwrap();
        sim.step(&BodyInput::default());
        assert_eq!(sim.state().position_m, [x, y, z]);
        let down = sim.external_range_m([0., 0., -1.], 40.).unwrap();
        let floor = if place == "Landing" { 0.790 } else { 0.787 };
        assert!(
            (z - down - floor).abs() < 0.001,
            "{place}: floor {}",
            z - down
        );
        if place == "Hall" && z > 1.78 {
            // A beam aimed left and 4° below the horizontal must pick up the
            // wing that even 720 horizontal beams miss at this height.
            let (s, c) = (yaw + std::f64::consts::FRAC_PI_2).sin_cos();
            let (sv, cv) = (-4_f64).to_radians().sin_cos();
            let distance = sim.external_range_m([c * cv, s * cv, sv], 40.).unwrap();
            println!("P02_TILT,{place},pitch_deg,-4,range_m,{distance:.6}");
            assert!((distance * cv - 0.895).abs() < 0.01);
        }
        for &(count, expected) in cases {
            let actual = (0..count)
                .filter_map(|i| {
                    let (s, c) =
                        (yaw + std::f64::consts::TAU * f64::from(i) / f64::from(count)).sin_cos();
                    sim.external_range_m([c, s, 0.], 40.)
                })
                .fold(f64::INFINITY, f64::min);
            println!(
                "P02_RAY,{place},z_m,{z},beams,{count},min_range_m,{actual:.6},floor_m,{:.6}",
                z - down
            );
            assert!(
                (actual - expected).abs() < 0.01,
                "{place} {count} beams: {actual} vs {expected}"
            );
        }
    }
}

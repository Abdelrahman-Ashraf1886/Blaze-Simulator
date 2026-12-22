use super::quad;
use crate::{
    environment::Environment,
    math::STANDARD_GRAVITY,
    sensors::lidar::{Config, Profile, Scanner},
    sim::{BodyInput, SimConfig, Simulation},
};
use rapier3d_f64::math::Vector;
use serde_json::{json, Value};

fn point(ms: u64, x: f64, y: f64, yaw: f64) -> Value {
    json!({"timeMs":ms, "positionM":[x, y, 1], "yawRad":yaw})
}

fn scene() -> Value {
    json!({"ground":null, "obstacles":[
        {"id":"old", "center":[1, 0, 1], "quaternion":[0, 0, 0, 1], "halfExtents":[0.2, 0.2, 0.2],
         "friction":0.3, "restitution":0}
    ], "movers":[
        {"id":"bus", "type":"box", "halfExtents":[0.5, 0.5, 1], "friction":0.4, "restitution":0,
         "loop":false, "replaces":["old"], "path":[point(0, 3., 0., 0.), point(1000, 5., 0., 0.)]}
    ]})
}

fn start(value: &Value, p: [f64; 3], gravity_mps2: f64) -> Result<Simulation, String> {
    let env = Environment::from_json(value).unwrap();
    Simulation::with_environment(&quad(1., [0.; 3]), SimConfig { dt_s: 0.001, gravity_mps2 }, &env, p)
}

fn advance(sim: &mut Simulation, n: usize) {
    for _ in 0..n {
        sim.step(&BodyInput::default());
    }
}

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-9, "{actual} vs {expected}");
}

#[test]
fn rejects_invalid_movers_by_name() {
    for invalid in [json!(null), json!({}), json!([42])] {
        let mut v = scene();
        v["movers"] = invalid;
        assert!(Environment::from_json(&v).is_err());
    }
    for field in ["id", "type", "friction", "restitution", "loop", "path", "halfExtents"] {
        let mut v = scene();
        v["movers"][0].as_object_mut().unwrap().remove(field);
        assert!(Environment::from_json(&v).is_err(), "{field}");
    }
    let mut long = vec![point(0, 0., 0., 0.); 1025];
    for (i, p) in long.iter_mut().enumerate() { p["timeMs"] = json!(i); }
    for (field, value) in [
        ("unknown", json!(1)), ("center", json!([1, 2, 3])), ("type", json!("hull")),
        ("loop", json!("yes")), ("loop", json!(true)), ("path", json!([])),
        ("path", json!([point(0, 3., 0., 0.), point(2, 3., 0., 0.), point(1, 3., 0., 0.)])),
        ("path", json!(long)), ("replaces", json!(["missing"])), ("replaces", json!("old")),
        ("friction", json!(-1)), ("restitution", json!(2)), ("halfExtents", json!([1, 0, 1])),
        ("friction", json!(f64::INFINITY)), ("radius", json!(1)),
    ] {
        let mut v = scene();
        v["movers"][0][field] = value;
        let errors = Environment::from_json(&v).unwrap_err();
        assert!(errors.iter().any(|e| e.path.contains("bus")), "{field}: {errors:?}");
    }
    for (index, key, value) in [
        (0, "timeMs", json!(1)), (1, "timeMs", json!(0)), (1, "timeMs", json!(-1)),
        (1, "timeMs", json!(1000.5)), (1, "unknown", json!(0)),
        (1, "positionM", json!([33, 0.01, 1])), (1, "positionM", json!([0, f64::NAN, 1])),
        (1, "yawRad", json!(f64::NEG_INFINITY)),
    ] {
        let mut v = scene();
        v["movers"][0]["path"][index][key] = value;
        assert!(Environment::from_json(&v).unwrap_err()[0].path.contains("bus"));
    }
    let mut v = scene();
    v["movers"][0]["id"] = json!("old");
    assert!(Environment::from_json(&v).unwrap_err()[0].path.contains("old"));
    let mut v = scene();
    v["movers"].as_array_mut().unwrap().push(scene()["movers"][0].clone());
    assert!(Environment::from_json(&v).unwrap_err()[0].path.contains("bus"));
    let mut v = scene();
    v["movers"] = Value::Array((0..65).map(|i| {
        let mut m = scene()["movers"][0].clone();
        m["id"] = json!(format!("bus-{i}"));
        m
    }).collect());
    assert!(Environment::from_json(&v).unwrap_err()[0].path.contains("bus-64"));
    v["movers"].as_array_mut().unwrap().pop();
    assert_eq!(Environment::from_json(&v).unwrap().movers.len(), 64);
}

#[test]
fn knots_wait_hold_wrap_and_short_yaw() {
    let mut v = scene();
    let m = &mut v["movers"][0];
    m["path"] = json!([point(0, 3., 0., 3.), point(100, 6., 0., -3.), point(200, 6., 0., -3.)]);
    let mut sim = start(&v, [0.; 3], 0.).unwrap();
    for (steps, x, yaw, vx) in [(0, 3., 3., 30.), (50, 4.5, std::f64::consts::PI, 30.),
        (50, 6., -3., 0.), (50, 6., -3., 0.), (200, 6., -3., 0.)] {
        advance(&mut sim, steps);
        let state = sim.mover_states().next().unwrap();
        assert_eq!(state.id, "bus");
        assert_eq!(state.position_m, [x, 0., 1.]);
        assert_eq!(state.velocity_mps, [vx, 0., 0.]);
        close(state.yaw_rad, yaw);
        close(state.yaw_rate_radps, if vx > 0. { (std::f64::consts::TAU - 6.) * 10. } else { 0. });
    }
    let m = &mut v["movers"][0];
    m["loop"] = json!(true);
    m["path"].as_array_mut().unwrap().push(point(300, 3., 0., 0.));
    assert!(Environment::from_json(&v).unwrap_err()[0].path.contains("bus"));
    v["movers"][0]["path"][3]["yawRad"] = json!(3.);
    let mut sim = start(&v, [0.; 3], 0.).unwrap();
    advance(&mut sim, 300);
    assert_eq!(sim.mover_states().next().unwrap().position_m, [3., 0., 1.]);
    advance(&mut sim, 50);
    assert_eq!(sim.mover_states().next().unwrap().position_m, [4.5, 0., 1.]);
}

#[test]
fn range_and_scanner_use_acquisition_time() {
    let mut sim = start(&scene(), [0., 0., 1.], 0.).unwrap();
    let mut scanner = Scanner::new(Config { profile: Profile::Scan16 });
    for i in 0..100 {
        let before = sim.state();
        let expected = 2.5 + i as f64 * 0.002;
        close(sim.external_range_m([1., 0., 0.], 20.).unwrap(), expected);
        close(sim.mounted_range_m(Vector::ZERO, Vector::X, 20., 0.9).unwrap(), expected);
        advance(&mut sim, 1);
        if let Some(scan) = scanner.tick(&before, &sim.state(), &sim) {
            assert_eq!(i, 99);
            for col in [0, 1, 5, 355, 359] {
                let x = 2.5 + 2. * scan.column_offset_us[col] as f64 / 1e6;
                let dx = scan.azimuths_rad[col].cos() * scan.elevations_rad[8].cos();
                close(scan.ranges_m[col * 16 + 8].unwrap(), x / dx);
            }
            return;
        }
    }
    panic!("missing scan");
}

#[test]
fn replaced_and_departed_shapes_leave_no_ray_height_or_contact() {
    let mut v = scene();
    v["airflow"] = json!({"profile":"alamein-v1"});
    v["movers"][0]["path"][1] = point(200, 3., 3., 0.);
    assert!(start(&v, [3., 0., 1.], 0.).err().unwrap().contains("bus"));
    assert!(start(&v, [1., 0., 1.], 0.).is_ok());
    let mut sim = start(&v, [0., 0., 1.], 0.).unwrap();
    let clearance = |sim: &Simulation, y| sim.rotor_footprint(Vector::new(3., y, 3.), 0.1).unwrap().hub_m;
    assert_eq!(clearance(&sim, 0.), Some(1.));
    assert_eq!(sim.height_below(3., 0.), None);
    assert_eq!(sim.support_height_below(3., 0., 1.), None);
    assert_eq!(sim.support_height_below(3., 0., 2.), Some(2.));
    close(sim.external_range_m([1., 0., 0.], 10.).unwrap(), 2.5);
    advance(&mut sim, 200);
    assert_eq!(sim.support_height_below(3., 0., 3.), None);
    assert_eq!(sim.support_height_below(3., 3., 3.), Some(2.));
    assert_eq!(clearance(&sim, 0.), None);
    assert_eq!(clearance(&sim, 3.), Some(1.));
    assert_eq!(sim.external_range_m([1., 0., 0.], 10.), None);
    assert_eq!(sim.mounted_range_m(Vector::ZERO, Vector::X, 10., 0.), None);
    let mut scanner = Scanner::new(Config { profile: Profile::Reference36 });
    let before = sim.state();
    advance(&mut sim, 1);
    let scan = scanner.tick(&before, &sim.state(), &sim).unwrap();
    assert_eq!(scan.ranges_m[0], None);
    sim.step(&BodyInput { force_body_n: Vector::X * 5000., ..Default::default() });
    advance(&mut sim, 800);
    assert!(sim.state().position_m[0] > 4.);
    assert!(sim.contacts().0.is_empty());
}

#[test]
fn rotated_footprint_and_range_follow_the_same_body() {
    let mut v = scene();
    let m = &mut v["movers"][0];
    m["halfExtents"] = json!([1, 0.25, 1]);
    m["path"][1] = point(100, 3., 0., std::f64::consts::FRAC_PI_2);
    let mut sim = start(&v, [0., 0., 1.], 0.).unwrap();
    assert_eq!(sim.support_height_below(3., 0.8, 3.), None);
    close(sim.external_range_m([1., 0., 0.], 10.).unwrap(), 2.);
    advance(&mut sim, 100);
    assert_eq!(sim.support_height_below(3., 0.8, 3.), Some(2.));
    close(sim.external_range_m([1., 0., 0.], 10.).unwrap(), 2.75);
}

#[test]
fn bus_pushes_resting_quad_and_replays() {
    let mut v = scene();
    v["ground"] = json!({"friction":0.4, "restitution":0});
    v["movers"][0]["path"] = json!([point(0, -1., 0., 0.), point(500, -1., 0., 0.), point(1500, 1., 0., 0.)]);
    let run = || {
        let mut sim = start(&v, [0., 0., 0.05], STANDARD_GRAVITY).unwrap();
        advance(&mut sim, 500);
        assert!(sim.touching_ground());
        assert!(sim.state().linear_velocity_mps[0].abs() < 0.001);
        let mut hashes = Vec::new();
        for _ in 0..1000 {
            advance(&mut sim, 1);
            hashes.push(sim.state_hash());
        }
        assert!(sim.state().position_m[0] > 1.4);
        let events = sim.contacts().0;
        let hit = events.iter().find(|e| e.with == "obstacle:bus").unwrap();
        assert!(hit.impulse_ns > 0. && hit.normal_speed_mps > 1.9, "{hit:?}");
        assert_eq!(sim.height_below(1., 0.), Some(0.));
        assert_eq!(sim.support_height_below(1., 0., 1.), Some(0.));
        assert_eq!(sim.support_height_below(1., 0., 3.), Some(2.));
        assert_eq!(sim.mover_states().next().unwrap().position_m, [1., 0., 1.]);
        hashes
    };
    assert_eq!(run(), run());
}

#[test]
fn crossing_cylinder_hits_hovering_quad() {
    let mut v = scene();
    v["movers"][0] = json!({"id":"walker", "type":"cylinder", "radius":0.2, "height":1.8,
        "friction":0.4, "restitution":0, "loop":false,
        "path":[point(0, 0., -1., 0.), point(1000, 0., 1., 0.)]});
    let mut sim = start(&v, [0., 0., 1.], STANDARD_GRAVITY).unwrap();
    let hover = BodyInput { force_body_n: Vector::Z * STANDARD_GRAVITY, ..Default::default() };
    for _ in 0..300 { sim.step(&hover); }
    close(sim.state().position_m[2], 1.);
    close(sim.external_range_m([0., -1., 0.], 5.).unwrap(), 0.2);
    for _ in 0..130 { sim.step(&hover); }
    assert!(sim.state().linear_velocity_mps[1] > 1.);
    assert!(sim.contacts().0.iter().any(|e| e.with == "obstacle:walker" && e.impulse_ns > 0.));
    assert!(!sim.touching_ground());
}

#[test]
fn hover_estimator_uses_support_below_the_vehicle() {
    let estimate = |center_z: Option<f64>| {
        let mut v = scene();
        v["obstacles"] = json!([]);
        if let Some(z) = center_z {
            v["movers"][0].as_object_mut().unwrap().remove("replaces");
            v["movers"][0]["path"] = json!([{"timeMs": 0, "positionM": [0, 0, z], "yawRad": 0}]);
        } else {
            v["movers"] = json!([]);
        }
        let mut sim = start(&v, [0., 0., 2.25], 0.).unwrap();
        let (_, mut controller, _) = super::hover_fixture(true, sim.config());
        let initial = controller.hover_thrust_estimate();
        for _ in 0..10 {
            advance(&mut sim, 1);
            controller.hover.after_step(&sim, 0., 0.5, false, &mut controller.position).unwrap();
        }
        (initial, controller.hover_thrust_estimate())
    };
    let clear = estimate(None);
    assert_ne!(clear.0, clear.1);
    assert_eq!(estimate(Some(4.)), clear);
    // A roof 25 cm below the vehicle keeps the one-metre gate closed.
    let low = estimate(Some(1.));
    assert_eq!(low.0, low.1);
}

#[test]
fn support_skips_overhead_movers_but_keeps_the_ground() {
    let mut v = scene();
    v["ground"] = json!({"friction":0.4, "restitution":0});
    let sim = start(&v, [0., 0., 1.], 0.).unwrap();
    assert_eq!(sim.support_height_below(3., 0., 2.5), Some(2.));
    assert_eq!(sim.support_height_below(3., 0., 1.5), Some(0.));
    // A hub pressed under the ground keeps the ground height, as in a scene without movers.
    assert_eq!(sim.support_height_below(0., 0., -0.01), Some(0.));
    assert_eq!(sim.height_below(3., 0.), Some(0.));
}

#[test]
fn moving_roof_cannot_latch_landed() {
    let mut v = scene();
    v["movers"][0]["path"] = json!([point(0, 0., 0., 0.), point(2000, 0.1, 0., 0.)]);
    let mut sim = start(&v, [0., 0., 2.05], STANDARD_GRAVITY).unwrap();
    assert!(!sim.initial_ground_contact());
    let (_, mut controller, _) = super::ground_fixture(1.);
    let idle = super::FlightCommand::Rates { body_radps: [0.; 3], collective: 0. };
    for _ in 0..100 {
        controller.step(&mut sim, idle).unwrap();
        assert!(!sim.touching_ground());
        assert!(!controller.last_step().unwrap().land_state.landed);
    }
    assert!(sim.on_moving_obstacle());
    assert!(!controller.detector.state().landed);
}

#[test]
fn empty_and_absent_movers_have_identical_hashes() {
    let mut v = scene();
    v.as_object_mut().unwrap().remove("movers");
    let mut a = start(&v, [0., 0., 1.], STANDARD_GRAVITY).unwrap();
    v["movers"] = json!([]);
    let mut b = start(&v, [0., 0., 1.], STANDARD_GRAVITY).unwrap();
    for _ in 0..100 {
        advance(&mut a, 1);
        advance(&mut b, 1);
        assert_eq!(a.state_hash(), b.state_hash());
    }
}

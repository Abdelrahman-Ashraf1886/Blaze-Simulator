//! A03.1, T03.1 and T03.3. The YAML reference uses the JSON subset of YAML 1.2.
use engine_core::{
    flight::Flight,
    math::STANDARD_GRAVITY,
    propulsion::Propulsion,
    sim::{SimConfig, Simulation},
    vehicle::{recompute_totals, CollisionShape, PartBody, ShapePose, Vehicle},
};
use rapier3d_f64::math::Vector;
use serde_json::{json, Value};
use std::{f64::consts::TAU, fs, path::Path};

fn read(path: &str) -> Value {
    let file = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path);
    serde_json::from_slice(&fs::read(file).unwrap()).unwrap()
}

fn reference() -> (Vehicle, Propulsion, Value) {
    let spec = read("documentation/alamein/quad_x.yaml");
    let fixture = read("scripts/release/fixtures/self-check.json");
    let load = &fixture["vehicleLoad"];
    assert_eq!(spec["vehicle"], load["vehicle"]);
    assert_eq!(spec["battery"], load["propulsion"]["battery"]);
    let vehicle = Vehicle::from_json(spec["vehicle"].clone()).unwrap();
    let propulsion =
        Propulsion::from_json(load["propulsion"].clone(), &vehicle.definition).unwrap();
    assert_eq!(spec["command"], json!([0, 1]));
    assert_eq!(spec["channels"].as_array().unwrap().len(), 4);
    assert_eq!(vehicle.definition.motors.len(), 4);
    for (i, motor) in vehicle.definition.motors.iter().enumerate() {
        assert_eq!(spec["channels"][i]["channel"], i + 1);
        assert_eq!(spec["channels"][i]["partId"], motor.part_id);
        let mut expected = spec["motor"].clone();
        expected["partId"] = json!(motor.part_id);
        assert_eq!(load["propulsion"]["motors"][i], expected);
    }
    let bound = propulsion.motors[0].kv * propulsion.battery.open_circuit_voltage_v;
    assert_eq!(spec["omegaRadPerS"][0], 0);
    assert_eq!(spec["omegaRadPerS"][1].as_f64(), Some(bound));
    assert_eq!(spec["rpm"][0], 0);
    assert!((spec["rpm"][1].as_f64().unwrap() - bound * 60. / TAU).abs() < 1e-9);
    (vehicle, propulsion, spec["payload"].clone())
}

#[test]
fn mounted_channel_wrenches() {
    let (v, p, _) = reference();
    // Independent FLU roll, pitch, yaw signs from the four workshop stations.
    let signs = [[-1., -1., -1.], [1., 1., -1.], [1., -1., 1.], [-1., 1., 1.]];
    for (i, [roll, pitch, yaw]) in signs.into_iter().enumerate() {
        let mut cmd = [0.; 4];
        cmd[i] = 0.5;
        let mut state = p.rest();
        // Hold the body fixed. Only the coupled motor and pack dynamics advance.
        for _ in 0..1000 {
            p.step(&mut state, &cmd, 0.001);
        }
        let mut flight = Flight::new(&v, p.clone(), None, None).unwrap();
        flight.set_rotor_speeds(&state.omega).unwrap();
        let readings = flight.motors();
        let active = &readings[i];
        assert!(active.rpm > 0. && active.rpm < 1000. * 60. / TAU);
        assert!(readings
            .iter()
            .enumerate()
            .all(|(j, m)| j == i || m.rpm == 0.));
        let loads = flight.rotor_loads(Vector::ZERO);
        let t = active.thrust_n;
        let expected = Vector::new(
            roll * 0.15 * t,
            pitch * 0.15 * t,
            yaw * active.drag_torque_nm,
        );
        assert!(t > 0. && active.drag_torque_nm > 0.);
        assert!((loads.force_body_n - Vector::Z * t).length() < 1e-12);
        assert!((loads.torque_body_nm - expected).length() < 1e-12);
        let [x, y, z] = loads.torque_body_nm.to_array();
        println!(
            "P03_CHANNEL,{},{},{},{},{t},{x},{y},{z}",
            i + 1,
            active.part_id,
            cmd[i],
            active.rpm
        );
    }
}

fn with_payload(v: &Vehicle, payload: &Value) -> Vehicle {
    let mut def = v.definition.clone();
    let mass = payload["massKg"].as_f64().unwrap();
    let com = serde_json::from_value(payload["com"].clone()).unwrap();
    let side = payload["sideM"].as_f64().unwrap();
    let j = mass * side.powi(2) / 6.;
    def.parts.push(PartBody {
        part_id: "payload".into(),
        mass_kg: mass,
        com,
        inertia: [j, j, j, 0., 0., 0.],
        pose: ShapePose {
            position: com,
            quaternion: [0., 0., 0., 1.],
        },
        shape: CollisionShape::Box {
            half_extents: [side / 2.; 3],
        },
    });
    let totals = recompute_totals(&def.parts);
    def.total_mass_kg = totals.mass_kg;
    def.com = totals.com;
    def.inertia = totals.inertia;
    Vehicle::from_definition(def).unwrap()
}

#[test]
fn trimmed_hover_under_gravity() {
    let (base, p, payload) = reference();
    let loaded = with_payload(&base, &payload);
    assert_eq!(loaded.totals.mass_kg, 1.25);
    let m = &p.motors[0];
    let pack = p.battery;
    let mut previous = (0., 0.);
    for v in [&base, &loaded] {
        let mass = v.totals.mass_kg;
        let weight = mass * STANDARD_GRAVITY;
        let omega = (weight / (4. * m.k_thrust)).sqrt();
        // Ideal ESCs. Each winding draws I at Vm. Duty d solves
        // d (Voc - 4 Rpack d I) = Vm. Choose the lower, feasible root.
        let current = m.i0 + m.k_torque * omega.powi(2) / m.kt;
        let vm = omega / m.kv + m.r * current;
        let voc = pack.open_circuit_voltage_v;
        let duty = 2. * vm
            / (voc + (voc * voc - 16. * pack.internal_resistance_ohm * current * vm).sqrt());
        assert!(duty > previous.0 && duty <= 1.);
        let mut flight = Flight::new(v, p.clone(), None, None).unwrap();
        flight.set_rotor_speeds(&[omega; 4]).unwrap();
        let mut sim = Simulation::new(v, SimConfig::default()).unwrap();
        for _ in 0..1000 {
            flight.step(&mut sim, &[duty; 4]);
        }
        let state = sim.state();
        let loads = flight.rotor_loads(Vector::from_array(state.angular_velocity_body_radps));
        let thrust = loads.force_body_n.z;
        let torque = loads.torque_body_nm.length();
        let vz = state.linear_velocity_mps[2];
        let battery = flight.battery();
        assert_eq!(state.steps, 1000);
        assert!((thrust / weight - 1.).abs() < 0.01 && thrust > previous.1);
        assert!(torque < 1e-10 && vz.abs() < 1e-8);
        assert!((battery.current_a - 4. * duty * current).abs() < 1e-8);
        let rpm = flight.motors()[0].rpm;
        println!(
            "P03_HOVER,{},{mass},{duty},{rpm},{weight},{thrust},{torque},{vz},{},{}",
            mass - base.totals.mass_kg,
            battery.voltage_v,
            battery.current_a
        );
        previous = (duty, thrust);
    }
}

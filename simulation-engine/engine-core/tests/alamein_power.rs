//! End-to-end free-air stand. One electrical integration per millisecond.
//! Cut the third ESC and remove its mechanical output together. Unloaded
//! shaft speed can decay, while a disconnected prop delivers zero thrust.
use engine_core::{
    energy::{Battery, BatteryProfile},
    esc::{Esc, EscConfig},
    flight::Flight,
    propulsion::Propulsion,
    propulsion_fault::{stand_loads, Fault, Injection},
    vehicle::Vehicle,
};
use serde_json::Value;
use std::{fs, path::Path};

#[test]
fn coupled_channel_disconnect() {
    let file = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/release/fixtures/self-check.json");
    let input: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    let load = &input["vehicleLoad"];
    let v = Vehicle::from_json(load["vehicle"].clone()).unwrap();
    let p = Propulsion::from_json(load["propulsion"].clone(), &v.definition).unwrap();
    assert_eq!(p.motors.len(), 4);
    for (motor, hub) in p.definition.motors.iter().zip(&v.definition.motors) {
        assert_eq!(motor.part_id, hub.part_id);
    }
    let mut flight = Flight::new(&v, p.clone(), None, None).unwrap();
    let profile = BatteryProfile {
        empty_ocv_v: 7.5,
        cutoff_v: 6.8,
        ambient_c: 25.,
        heat_capacity_j_per_k: 250.,
        cooling_w_per_k: 1.,
    };
    let config = EscConfig {
        delay_ticks: 3,
        idle: 0.06,
        rise_per_s: 20.,
        fall_per_s: 35.,
    };
    let injection = Injection {
        tick: 501,
        fault: Fault::Loss { channel: 2 },
    };
    let mut healthy = Vec::new();
    for case in ["healthy", "disconnect"] {
        let mut esc = vec![Esc::new(config, 0.001).unwrap(); 4];
        let mut pack = Battery::new(p.clone(), profile).unwrap();
        let fault = (case == "disconnect").then_some(&injection);
        for tick in 1..=1000 {
            let cut = fault.is_some() && tick >= injection.tick;
            let mut duty = [0.; 4];
            for (i, control) in esc.iter_mut().enumerate() {
                duty[i] = control.step(0.5, !(cut && i == 2)).unwrap();
            }
            let s = pack.step(&duty, 0.001).unwrap();
            assert_eq!(s.cutoff, None);
            // Compute the force at the measured speed without another Flight::step.
            flight.set_rotor_speeds(&pack.state().omega).unwrap();
            let loads = stand_loads(&v, &flight.motors(), tick, fault).unwrap();
            let thrust = loads.body.force_body_n.z;
            let yaw = loads.body.torque_body_nm.z;
            if case == "healthy" {
                healthy.push((s, thrust));
            } else {
                let (base, force) = healthy[tick as usize - 1];
                if !cut {
                    assert_eq!((s, thrust), (base, force));
                } else {
                    assert_eq!((duty[2], loads.thrust_n[2]), (0., 0.));
                    assert!(yaw < 0. && thrust < force && s.current_a < base.current_a);
                    assert!(s.terminal_v > base.terminal_v && s.charge_c < base.charge_c);
                }
            }
            if matches!(tick, 500 | 501 | 1000) {
                println!(
                    "P03_STAND,{case},{tick},{},{},{},{},{thrust},{yaw}",
                    s.terminal_v, s.current_a, s.charge_c, loads.thrust_n[2]
                );
            }
        }
    }
}

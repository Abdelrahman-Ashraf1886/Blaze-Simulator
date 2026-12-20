//! A03.5 / T03.5. One perturbation per experiment at the same stand speed.
//! All fault magnitudes and the 5 V motor terminal voltage are synthetic.
use engine_core::{
    flight::Flight,
    propulsion::Propulsion,
    propulsion_fault::{stand_loads, Fault, Injection},
    sim::{SimConfig, Simulation},
    vehicle::Vehicle,
};
use rapier3d_f64::math::Vector;
use std::{fs, path::Path};

fn fixture() -> (Vehicle, Flight, f64) {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/release/fixtures/self-check.json");
    let file: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let load = &file["vehicleLoad"];
    let v = Vehicle::from_json(load["vehicle"].clone()).unwrap();
    let p = Propulsion::from_json(load["propulsion"].clone(), &v.definition).unwrap();
    let omega = p.motors[0].steady_omega(5., 0.);
    let mut flight = Flight::new(&v, p, None, None).unwrap();
    flight.set_rotor_speeds(&[omega; 4]).unwrap();
    (v, flight, omega)
}

fn near(a: Vector, b: Vector) {
    assert!((a - b).length() < 1e-11, "{a:?} vs {b:?}");
}

#[test]
fn isolated_faults() {
    let (v, flight, omega) = fixture();
    let readings = flight.motors();
    let healthy = flight.rotor_loads(Vector::ZERO);
    let t = readings[2].thrust_n;
    let q = readings[2].drag_torque_nm;
    assert!(t > 0. && q > 0.);
    let m3 = Vector::new(0.15, 0.15, 0.);
    // Shift a 0.2 kg payload 0.1 m along X within the 1 kg assembly.
    let shift = Vector::X * 0.02;
    let channel = 2;
    for name in ["efficiency", "loss", "imbalance", "blade", "payload"] {
        for tick in [99, 100, 101] {
            let phase = (tick as f64 - 100.) * 0.001 * omega;
            let (fault, ft, fq) = match name {
                "efficiency" => (
                    Fault::Efficiency {
                        channel,
                        retained: 0.6,
                    },
                    0.6,
                    0.6,
                ),
                "loss" => (Fault::Loss { channel }, 0., 0.),
                "imbalance" => (
                    Fault::Imbalance {
                        channel,
                        eccentricity_kg_m: 1e-6,
                        phase_rad: phase,
                    },
                    1.,
                    1.,
                ),
                "blade" => (
                    Fault::BladeDamage {
                        channel,
                        thrust_fraction: 0.7,
                        torque_fraction: 0.9,
                    },
                    0.7,
                    0.9,
                ),
                "payload" => (
                    Fault::PayloadShift {
                        offset_m: shift.to_array(),
                    },
                    1.,
                    1.,
                ),
                _ => unreachable!(),
            };
            let inj = Injection { fault, tick: 100 };
            let result = stand_loads(&v, &readings, tick, Some(&inj)).unwrap();
            let body = result.body;
            for (i, motor) in readings.iter().enumerate() {
                let factor = if i == channel && tick >= 100 { ft } else { 1. };
                assert_eq!(result.thrust_n[i], motor.thrust_n * factor);
            }
            let mut f = healthy.force_body_n;
            let mut moment = healthy.torque_body_nm;
            if tick >= 100 {
                // m3 is CW. Drag reaction is positive Z and phase decreases.
                let mut df = Vector::Z * ((ft - 1.) * t);
                if name == "imbalance" {
                    df += Vector::new(phase.cos(), -phase.sin(), 0.) * (1e-6 * omega.powi(2));
                }
                f += df;
                moment += m3.cross(df) + Vector::Z * ((fq - 1.) * q);
                if name == "payload" {
                    moment -= shift.cross(f);
                }
                assert!((moment - healthy.torque_body_nm).length() > 1e-4);
            }
            near(body.force_body_n, f);
            near(body.torque_body_nm, moment);
            let [fx, fy, fz] = body.force_body_n.to_array();
            let [tx, ty, tz] = body.torque_body_nm.to_array();
            let (id, thrust) = if name == "payload" {
                (0, fz)
            } else {
                (3, result.thrust_n[2])
            };
            println!("P03_FAULT,{name},{tick},{id},{thrust},{fx},{fy},{fz},{tx},{ty},{tz}");
        }
    }
}

#[test]
fn loss_reaches_rigid_body_on_each_channel() {
    let (v, flight, _) = fixture();
    let readings = flight.motors();
    let config = SimConfig {
        gravity_mps2: 0.,
        dt_s: 0.001,
    };
    let nominal = stand_loads(&v, &readings, 0, None).unwrap();
    for channel in 0..4 {
        let injection = Injection {
            tick: 1,
            fault: Fault::Loss { channel },
        };
        let mut sim = Simulation::new(&v, config).unwrap();
        assert_eq!(
            stand_loads(&v, &readings, 0, Some(&injection))
                .unwrap()
                .body,
            nominal.body
        );
        let loads = stand_loads(&v, &readings, 1, Some(&injection)).unwrap();
        sim.step(&loads.body);
        let s = sim.state();
        assert!((s.linear_velocity_mps[2] - 3. * readings[0].thrust_n * config.dt_s).abs() < 1e-10);
        // Missing m1/m2 CCW removes negative reaction, m3/m4 CW the opposite.
        let sign = if channel < 2 { 1. } else { -1. };
        assert!(
            (s.angular_velocity_body_radps[2]
                - sign * readings[0].drag_torque_nm * config.dt_s / 0.02)
                .abs()
                < 1e-9
        );
    }
}

#[test]
fn invalid_faults_and_channels_fail_before_injection() {
    let (vehicle, flight, _) = fixture();
    let mut readings = flight.motors();
    for fault in [
        Fault::Loss { channel: 4 },
        Fault::Efficiency {
            channel: 0,
            retained: 1.1,
        },
        Fault::BladeDamage {
            channel: 1,
            thrust_fraction: 0.5,
            torque_fraction: -1.,
        },
        Fault::Imbalance {
            channel: 1,
            eccentricity_kg_m: 1e-6,
            phase_rad: f64::NAN,
        },
        Fault::PayloadShift {
            offset_m: [f64::INFINITY; 3],
        },
    ] {
        assert!(stand_loads(&vehicle, &readings, 0, Some(&Injection { tick: 1, fault })).is_err());
    }
    readings.swap(0, 1);
    assert!(stand_loads(&vehicle, &readings, 0, None).is_err());
    readings.swap(0, 1);
    readings[0].rpm = f64::NAN;
    assert!(stand_loads(&vehicle, &readings, 0, None).is_err());
}

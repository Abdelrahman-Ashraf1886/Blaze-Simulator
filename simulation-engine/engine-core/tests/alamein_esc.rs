//! P03 synthetic ESC sensitivity for P00's first motor, other three off.
//! Signed pack current follows the existing electrical model during braking.
use engine_core::{
    esc::{reference_omega, Esc, EscConfig},
    propulsion::{Propulsion, PropulsionState},
    vehicle::Vehicle,
};
use std::{f64::consts::TAU, path::Path};

const DT: f64 = 0.001;
const ESC: EscConfig = EscConfig {
    delay_ticks: 3,
    idle: 0.06,
    rise_per_s: 20.,
    fall_per_s: 35.,
};

fn model(voltage: f64) -> Propulsion {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/release/fixtures/self-check.json");
    let fixture: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let def = &fixture["vehicleLoad"];
    let vehicle = Vehicle::from_json(def["vehicle"].clone()).unwrap();
    let mut config = def["propulsion"].clone();
    config["battery"]["openCircuitVoltageV"] = voltage.into();
    Propulsion::from_json(config, &vehicle.definition).unwrap()
}

#[test]
fn delay_slew_bounds_and_disarm() {
    let mut channel = Esc::new(ESC, DT).unwrap();
    for _ in 0..3 {
        assert_eq!(channel.step(2., true), Ok(ESC.idle));
    }
    assert_eq!(channel.step(2., true), Ok(ESC.idle + 0.02));
    assert!(channel.step(f64::NAN, true).is_err());
    for _ in 0..50 {
        channel.step(2., true).unwrap();
    }
    for _ in 0..3 {
        assert_eq!(channel.step(-1., true), Ok(1.));
    }
    assert_eq!(channel.step(-1., true), Ok(1. - 0.035));
    assert!(channel.step(1., true).unwrap() < 1.);
    assert_eq!(channel.step(f64::NAN, false), Ok(0.));
    for _ in 0..6 {
        assert_eq!(channel.step(-1., true), Ok(ESC.idle));
    }
    for invalid in [
        EscConfig {
            delay_ticks: usize::MAX,
            ..ESC
        },
        EscConfig {
            idle: f64::NAN,
            ..ESC
        },
        EscConfig {
            rise_per_s: 0.,
            ..ESC
        },
        EscConfig {
            fall_per_s: -1.,
            ..ESC
        },
    ] {
        assert!(Esc::new(invalid, DT).is_err());
    }
    assert!(Esc::new(ESC, f64::INFINITY).is_err());
    let mut direct = Esc::new(
        EscConfig {
            delay_ticks: 0,
            ..ESC
        },
        DT,
    )
    .unwrap();
    assert!(direct.step(1., true).unwrap() > ESC.idle);
}

#[test]
fn independent_first_order_control() {
    let tau = 0.025;
    let mut w = 0.;
    for _ in 0..25 {
        w = reference_omega(w, 500., tau, DT).unwrap();
    }
    assert!((w - 500. * (1. - (-1_f64).exp())).abs() < 1e-10);
    assert!((reference_omega(w, 0., tau, tau).unwrap() - w * (-1_f64).exp()).abs() < 1e-10);
    assert!(reference_omega(w, 500., 0., DT).is_err());
    assert!(reference_omega(w, -1., tau, DT).is_err());
}

struct Bench<'a> {
    motor: &'a Propulsion,
    channel: Option<Esc>,
    state: PropulsionState,
    applied: f64,
}

impl<'a> Bench<'a> {
    fn new(motor: &'a Propulsion, conditioned: bool) -> Self {
        Self {
            motor,
            channel: conditioned.then(|| Esc::new(ESC, DT).unwrap()),
            state: motor.rest(),
            applied: 0.,
        }
    }

    fn tick(&mut self, cmd: f64) -> f64 {
        self.applied = self
            .channel
            .as_mut()
            .map_or(cmd, |ch| ch.step(cmd, true).unwrap());
        assert!((0.0..=1.0).contains(&self.applied));
        self.motor.step(&mut self.state, &[self.applied], DT);
        let omega = self.state.omega[0];
        let m = &self.motor.motors[0];
        assert!((0.0..=m.kv * self.motor.battery.open_circuit_voltage_v).contains(&omega));
        assert!(self.state.omega[1..].iter().all(|&w| w == 0.));
        omega
    }

    fn equilibrium(&self, command: f64) -> f64 {
        let b = self.motor.battery;
        self.motor.motors[0].steady_omega(
            command * b.open_circuit_voltage_v,
            command.powi(2) * b.internal_resistance_ohm,
        )
    }

    fn emit(&self, tag: &str, command: f64) {
        let m = &self.motor.motors[0];
        let w = self.state.omega[0];
        let rpm = w * 60. / TAU;
        let thrust = m.thrust(w);
        let torque = m.drag_torque(w);
        let current = self.motor.pack_current(&self.state.omega, &[self.applied]);
        let terminal = self.motor.pack_voltage(&self.state.omega, &[self.applied]);
        assert!(thrust.is_finite() && thrust >= 0. && torque.is_finite() && torque >= 0.);
        assert!(current.is_finite() && terminal > 0.);
        if current < 0. {
            assert!(
                w / m.kv > terminal * self.applied,
                "reverse current requires back EMF"
            );
        }
        println!(
            "{tag},{command},{},{rpm},{thrust},{torque},{current}",
            self.applied
        );
    }
}

#[test]
fn settled_sweeps() {
    for v in [8., 10.] {
        let motor = model(v);
        let mut bench = Bench::new(&motor, true);
        let mut ascending = [0.; 11];
        for direction in ["up", "down"] {
            for i in 0..=10 {
                let index = if direction == "up" { i } else { 10 - i };
                let cmd = index as f64 / 10.;
                for _ in 0..550 {
                    bench.tick(cmd);
                }
                let w = bench.state.omega[0];
                assert_eq!(bench.applied, cmd.max(ESC.idle));
                assert!((w - bench.equilibrium(bench.applied)).abs() < 1e-6);
                assert!(motor.pack_current(&bench.state.omega, &[bench.applied]) > 0.);
                if direction == "up" {
                    ascending[index] = w;
                    if index > 0 {
                        assert!(w > ascending[index - 1]);
                    }
                } else {
                    assert!((w - ascending[index]).abs() < 1e-6);
                }
                bench.emit(&format!("P03_SWEEP,{v},{direction}"), cmd);
            }
        }
    }
}

#[test]
fn matched_electrical_steps() {
    for v in [8., 10.] {
        let motor = model(v);
        let mut spans = [0; 2];
        for mode in ["before", "after"] {
            let mut bench = Bench::new(&motor, mode == "after");
            for _ in 0..550 {
                bench.tick(0.2);
            }
            bench.emit(&format!("P03_ESC,{mode},{v},0"), 0.2);
            for (i, (direction, cmd)) in [("up", 0.85), ("down", 0.2)].into_iter().enumerate() {
                let start = bench.state.omega[0];
                let end = bench.equilibrium(cmd);
                let mut fractions = vec![];
                let mut previous = 0.;
                for ms in 1..=200 {
                    let w = bench.tick(cmd);
                    let fraction = (w - start) / (end - start);
                    // The high plateau can keep rising during the delayed
                    // falling edge. Each step must stay inside the interval
                    // between its initial speed and applied equilibrium.
                    let prior = start + previous * (end - start);
                    let target = bench.equilibrium(bench.applied);
                    assert!(w >= prior.min(target) - 1e-9 && w <= prior.max(target) + 1e-9);
                    previous = fraction;
                    fractions.push(fraction);
                    if ms % 5 == 0 {
                        bench.emit(&format!("P03_ESC,{mode},{v},{}", i * 200 + ms), cmd);
                    }
                }
                assert!(previous > 0.999);
                let t = |cut| fractions.iter().position(|&p| p >= cut).unwrap() + 1;
                let (t10, t90) = (t(0.1), t(0.9));
                let span = t90 - t10;
                assert!(span > 0);
                if mode == "before" {
                    spans[i] = span;
                } else {
                    assert!(span > spans[i]);
                }
                println!("P03_RESPONSE,{mode},{v},{direction},{t10},{t90},{span}");
            }
        }
    }
}

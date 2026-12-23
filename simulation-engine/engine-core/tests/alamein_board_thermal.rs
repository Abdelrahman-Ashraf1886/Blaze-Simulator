//! Opt-in copper heating of the flight's board feed (P08 extension).
use engine_core::{
    flight::Flight,
    propulsion::Propulsion,
    sim::{hash_hex, SimConfig, Simulation},
    vehicle::Vehicle,
};
use serde_json::{json, Value};
use std::{fs, path::Path};

fn fixture() -> (Vehicle, Value) {
    let file = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/release/fixtures/self-check.json");
    let input: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    let v = Vehicle::from_json(input["vehicleLoad"]["vehicle"].clone()).unwrap();
    (v, input["vehicleLoad"]["propulsion"].clone())
}

fn ports() -> Value {
    json!([[0.03, 0.02, 0.01, 0.005], [0.02, 0.035, 0.01, 0.005],
           [0.01, 0.01, 0.025, 0.005], [0.005, 0.005, 0.005, 0.02]])
}

/// 2000 free-flight steps with a changing, asymmetric command.
fn fly_hash(feed: &str) -> String {
    let (v, mut p) = fixture();
    match feed {
        "shared" => p["boardResistanceOhm"] = json!(0.05),
        "ports" => p["boardPortsOhm"] = ports(),
        _ => {}
    }
    let p = Propulsion::from_json(p, &v.definition).unwrap();
    let mut flight = Flight::new(&v, p, None, None).unwrap();
    let mut sim = Simulation::new(&v, SimConfig::default()).unwrap();
    for k in 0..2000 {
        let base = if (500..1200).contains(&k) { 0.9 } else { 0.4 };
        flight.step(&mut sim, &[base, base + 0.02, base - 0.02, base]);
    }
    hash_hex(sim.state_hash_with(&flight.hash_words()))
}

/// Recorded at 5bfb5e4, before copper heating existed.
#[test]
fn without_the_option_the_flight_is_bit_identical_to_the_previous_engine() {
    for (feed, golden) in [("none", "41886430da207002"), ("shared", "ea58a4a9cda3c428"), ("ports", "685deb1a4cd5c82f")] {
        assert_eq!(fly_hash(feed), golden, "{feed}");
    }
}

fn thermal(ambient_c: f64, r_th: f64, capacity: f64) -> Value {
    json!({"solvedTempC": 20.0, "ambientC": ambient_c,
           "thermalResistanceKPerW": r_th, "heatCapacityJPerK": capacity})
}

/// Four locked rotors behind 10 MΩ windings on a 25 MV source draw 10 A. The
/// 1 V board drop changes that current by 4e-8, so it is constant for the test.
fn constant_current(r_th: f64) -> Propulsion {
    let (v, mut p) = fixture();
    for m in p["motors"].as_array_mut().unwrap() {
        m["resistanceOhm"] = json!(1e7);
        m["inertiaKgM2"] = json!(1e12);
        m["noLoadCurrentA"] = json!(0.0);
    }
    p["battery"] = json!({"openCircuitVoltageV": 25e6, "internalResistanceOhm": 1e-9, "capacityC": 1e9});
    p["boardResistanceOhm"] = json!(0.1);
    p["boardThermal"] = thermal(25.0, r_th, 2.0);
    Propulsion::from_json(p, &v.definition).unwrap()
}

const ALPHA: f64 = 0.00393; // IEC 60028

/// C θ' = I² R20 (1 + α (25 + θ - 20)) - θ/R_th, θ(0) = 0.
fn closed_form(r_th: f64, t: f64) -> f64 {
    let p0 = 100.0 * 0.1 * (1.0 + ALPHA * 5.0);
    let g = 100.0 * 0.1 * ALPHA * r_th;
    p0 * r_th / (1.0 - g) * -(-t * (1.0 - g) / (r_th * 2.0)).exp_m1()
}

fn run(p: &Propulsion, dt: f64, seconds: f64) -> engine_core::propulsion::BoardHeat {
    let mut state = p.rest();
    for _ in 0..(seconds / dt).round() as usize {
        p.step(&mut state, &[1.0; 4], dt);
    }
    state.board.unwrap()
}

#[test]
fn constant_current_heating_follows_the_closed_form_with_resistance_feedback() {
    let p = constant_current(10.0); // α P20 R_th = 0.393
    for t in [1.0, 10.0, 40.0] {
        let heat = run(&p, 0.001, t);
        let exact = closed_form(10.0, t);
        assert!(((heat.temp_c - 25.0) / exact - 1.0).abs() < 4e-5, "t={t}: {} vs {exact}", heat.temp_c - 25.0);
        assert!(!heat.runaway);
    }
    // Steady state, resistance feedback included: θ = P0 R_th / (1 - α P20 R_th).
    let steady = run(&p, 0.01, 600.0).temp_c - 25.0;
    let exact = 10.0 * (1.0 + ALPHA * 5.0) * 10.0 / (1.0 - 0.393);
    assert!((steady / exact - 1.0).abs() < 4e-5, "{steady} vs {exact}");
    // Holding R over a step is first order in dt.
    let error = |dt| (run(&p, dt, 20.0).temp_c - 25.0 - closed_form(10.0, 20.0)).abs();
    let ratio = error(2.0) / error(1.0);
    assert!((1.8..2.2).contains(&ratio), "{ratio}");
}

#[test]
fn thermal_runaway_is_reported_and_follows_the_growing_solution() {
    let p = constant_current(40.0); // α P20 R_th = 1.572: no equilibrium
    let heat = run(&p, 0.001, 30.0);
    assert!(heat.runaway);
    let exact = closed_form(40.0, 30.0);
    assert!(exact > 0.0 && ((heat.temp_c - 25.0) / exact - 1.0).abs() < 1e-4);
}

#[test]
fn copper_loss_equals_stored_plus_rejected_heat() {
    let p = constant_current(10.0);
    let dt = 0.001;
    let mut state = p.rest();
    let (mut loss, mut rejected) = (0.0, 0.0);
    for _ in 0..20_000 {
        let (charge, before) = (state.charge_used_c, state.board.unwrap().temp_c);
        p.step(&mut state, &[1.0; 4], dt);
        // Independent of the thermal code: I from the charge count, R(T), θ/R_th.
        let current = (state.charge_used_c - charge) / dt;
        loss += current * current * 0.1 * (1.0 + ALPHA * (before - 20.0)) * dt;
        rejected += 0.5 * (before + state.board.unwrap().temp_c - 50.0) / 10.0 * dt;
    }
    let heat = state.board.unwrap();
    let stored = 2.0 * (heat.temp_c - 25.0);
    assert!((heat.loss_j / loss - 1.0).abs() < 1e-7, "{} vs {loss}", heat.loss_j);
    assert!((heat.rejected_j / rejected - 1.0).abs() < 1e-6, "{} vs {rejected}", heat.rejected_j);
    assert!((heat.loss_j - stored - heat.rejected_j).abs() < 1e-9 * heat.loss_j);
}

/// A board held hot must fly exactly like a cold-solved feed with all of R (or
/// the whole port matrix) multiplied by 1 + α ΔT: one matrix feeds the ESCs.
#[test]
fn hot_copper_scales_the_resistance_that_feeds_the_escs() {
    let hot = 1.0 + ALPHA * 100.0;
    for ports_case in [false, true] {
        let (v, base) = fixture();
        let (mut heated, mut scaled) = (base.clone(), base);
        if ports_case {
            heated["boardPortsOhm"] = ports();
            let z: Vec<Vec<f64>> = serde_json::from_value(ports()).unwrap();
            scaled["boardPortsOhm"] = json!(z.iter().map(|r| r.iter().map(|x| x * hot).collect::<Vec<_>>()).collect::<Vec<_>>());
        } else {
            heated["boardResistanceOhm"] = json!(0.05);
            scaled["boardResistanceOhm"] = json!(0.05 * hot);
        }
        heated["boardThermal"] = thermal(120.0, 1.0, 1e18);
        let fly = |p: Value| {
            let mut flight = Flight::new(&v, Propulsion::from_json(p, &v.definition).unwrap(), None, None).unwrap();
            let mut sim = Simulation::new(&v, SimConfig::default()).unwrap();
            for _ in 0..500 {
                flight.step(&mut sim, &[0.8, 0.7, 0.6, 0.9]);
            }
            (flight.battery(), flight.esc_voltages(), flight.motors())
        };
        let (a, b) = (fly(heated), fly(scaled));
        assert!((a.0.board_loss_w.unwrap() / b.0.board_loss_w.unwrap() - 1.0).abs() < 1e-12);
        assert!((a.0.bus_voltage_v.unwrap() - b.0.bus_voltage_v.unwrap()).abs() < 1e-12);
        for (x, y) in a.2.iter().zip(&b.2) {
            assert!((x.rpm - y.rpm).abs() < 1e-8);
        }
        if ports_case {
            for (x, y) in a.1.unwrap().iter().zip(b.1.unwrap()) {
                assert!((x - y).abs() < 1e-12);
            }
        }
    }
}

#[test]
fn board_heating_needs_a_feed_and_positive_values() {
    let (v, base) = fixture();
    let ok = |p: &Value| Propulsion::from_json(p.clone(), &v.definition).is_ok();
    let mut p = base.clone();
    p["boardThermal"] = thermal(25.0, 10.0, 2.0);
    assert!(!ok(&p), "no board feed");
    p["boardResistanceOhm"] = json!(0.05);
    assert!(ok(&p));
    for bad in [thermal(25.0, 0.0, 2.0), thermal(25.0, 10.0, -1.0), thermal(400.0, 10.0, 2.0), Value::Null] {
        p["boardThermal"] = bad;
        assert!(!ok(&p));
    }
}

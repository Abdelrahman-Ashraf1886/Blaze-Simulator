//! Live flight session (4.8 part B) against the real sidecar: the 4.7 test quad
//! (the test motor of engine-core, not a catalogue part), 1 kg on 0.15 m arms.
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

struct Engine {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    next: u64,
}
impl Engine {
    fn start() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_drone-engine"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        Self { input: child.stdin.take().unwrap(), output: BufReader::new(child.stdout.take().unwrap()), child, next: 1 }
    }
    fn call(&mut self, mut request: Value) -> Value {
        request["id"] = json!(self.next);
        self.next += 1;
        writeln!(self.input, "{request}").unwrap();
        self.input.flush().unwrap();
        let mut line = String::new();
        self.output.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }
    fn ok(&mut self, request: Value) -> Value {
        let r = self.call(request);
        assert_eq!(r["ok"], true, "{r}");
        r["result"].clone()
    }
    fn loaded() -> Self {
        let mut e = Engine::start();
        let r = e.call(load());
        assert_eq!(r["result"]["valid"], true, "{r}");
        e
    }
    fn refused(&mut self, request: Value, code: &str, mentions: &str) {
        let r = self.call(request.clone());
        assert_eq!(r["error"]["code"], code, "{request} -> {r}");
        let message = r["error"]["message"].as_str().unwrap();
        assert!(message.contains(mentions), "{message:?} should mention {mentions:?}");
        assert_eq!(self.call(json!({"type": "ping"}))["ok"], true, "the sidecar survives");
    }
}
impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

const A: f64 = 0.15;
const REST_Z: f64 = 0.02; // The body's half height: resting on the ground.

fn load() -> Value {
    let motor = |id: &str, x: f64, y: f64, spin: &str| json!({ "partId": id, "position": [x, y, 0.0], "thrustAxis": [0, 0, 1], "spin": spin });
    let vehicle = json!({
        "version": 1,
        "parts": [{ "partId": "body", "massKg": 1.0, "com": [0.0, 0.0, 0.0], "inertia": [0.01, 0.01, 0.02, 0.0, 0.0, 0.0],
            "pose": { "position": [0.0, 0.0, 0.0], "quaternion": [0.0, 0.0, 0.0, 1.0] }, "shape": { "type": "box", "halfExtents": [0.05, 0.05, 0.02] } }],
        "motors": [motor("m1", A, -A, "ccw"), motor("m2", -A, A, "ccw"), motor("m3", A, A, "cw"), motor("m4", -A, -A, "cw")],
        "totalMassKg": 1.0, "com": [0.0, 0.0, 0.0], "inertia": [0.01, 0.01, 0.02, 0.0, 0.0, 0.0], "missingMass": []
    });
    let m = |id: &str| json!({ "partId": id, "kvRadPerSV": 100.0, "resistanceOhm": 0.1, "noLoadCurrentA": 0.5, "thrustCoefNs2": 2e-5, "torqueCoefNms2": 1e-7, "inertiaKgM2": 2e-5, "referenceDensityKgM3": 1.225 });
    json!({
        "type": "vehicle.load",
        "vehicle": vehicle,
        "propulsion": { "version": 1, "motors": [m("m1"), m("m2"), m("m3"), m("m4")], "battery": { "openCircuitVoltageV": 10.0, "internalResistanceOhm": 0.01, "capacityC": 18720.0 } },
        "aero": { "cdBody": [1.0, 1.0, 1.0], "areaM2": [0.01, 0.01, 0.01] },
    })
}
fn ground() -> Value {
    json!({"ground": {"friction": 0.5, "restitution": 0.0}, "obstacles": []})
}
/// The air density of 2000 m in the standard atmosphere (USSA 1976 Table I), kg/m³: not the data's 1.225.
const RHO_2000_M: f64 = 1.0066;

fn start() -> Value {
    start_at(1.225)
}
fn start_at(rho: f64) -> Value {
    json!({
        "type": "flight.session.start",
        "environment": ground(),
        "startPositionM": [0.0, 0.0, REST_Z],
        "airDensityKgM3": rho,
        "cutoff": {"type": "chargeMah", "value": 1000.0},
    })
}
fn climb(rate: f64) -> Value {
    json!({"climbRateMps": rate})
}
fn step(steps: u64, setpoint: Value) -> Value {
    json!({"type": "flight.session.step", "steps": steps, "setpoint": setpoint})
}
/// The same flight as one `sim.run` in controller mode, from the ground.
fn sim_run(duration_s: f64, rate: f64, rho: f64) -> Value {
    json!({
        "type": "sim.run", "durationS": duration_s, "environment": ground(), "startPositionM": [0.0, 0.0, REST_Z],
        "airDensityKgM3": rho, "controller": climb(rate),
    })
}

#[test]
fn board_omission_preserves_release_hashes_and_sample_layout() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../scripts/release/fixtures/self-check.json"
    )).unwrap();
    for case in ["flight", "stepTest", "scenario"] {
        let mut e = Engine::start();
        assert_eq!(e.ok(fixture["vehicleLoad"].clone())["valid"], true);
        let mut result = Value::Null;
        for request in fixture[case]["requests"].as_array().unwrap() {
            result = e.ok(request.clone());
            if let Some(channels) = result["channels"].as_array() {
                assert!(!channels.iter().any(|c| c.as_str().unwrap().starts_with("board.")));
            }
            if let Some(battery) = result["diagnostic"].get("battery") {
                assert!(battery.get("busVoltageV").is_none());
                assert!(battery.get("boardLossW").is_none());
            }
        }
        assert_eq!(result["stateHash"], fixture[case]["expectedHash"], "{case}");
    }
}

#[test]
fn board_flight_session_reports_bus_voltage_winding_currents_and_signed_power_balance() {
    let mut e = Engine::start();
    let mut request = load();
    request["propulsion"]["boardResistanceOhm"] = json!(0.02);
    assert_eq!(e.ok(request)["valid"], true);
    let mut request = start();
    request["sampleEverySteps"] = json!(1);
    let initial = e.ok(request);
    let columns = initial["channels"].as_array().unwrap();
    let index = |name: &str| columns.iter().position(|c| c == name).unwrap();
    assert_eq!(index("board.busVoltage"), index("pack.chargeUsed") + 1);
    assert_eq!(index("board.loss"), index("board.busVoltage") + 1);
    assert_eq!(initial["diagnostic"]["battery"]["boardLossW"], 0.0);
    let response = e.ok(step(12, climb(0.8)));
    let rows = response["samples"]["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 12);
    for row in rows {
        assert_eq!(row.as_array().unwrap().len(), columns.len());
        let value = |name: &str| row[index(name)].as_f64().unwrap();
        let pack = value("pack.voltage");
        let bus = value("board.busVoltage");
        let current = value("pack.current");
        let loss = value("board.loss");
        assert!((pack - (10.0 - 0.01 * current)).abs() < 1e-12);
        assert!((bus - (pack - 0.02 * current)).abs() < 1e-12);
        assert!((loss - 0.02 * current * current).abs() < 1e-10);
        let mut motor_power = 0.0;
        for i in 0..4 {
            let voltage = value(&format!("motor.{i}.throttle")) * bus;
            let speed = value(&format!("motor.{i}.speed"));
            let winding = value(&format!("motor.{i}.current"));
            assert!((winding - (voltage - speed / 100.0) / 0.1).abs() < 1e-10);
            motor_power += winding * voltage;
        }
        assert!((pack * current - loss - motor_power).abs() < 1e-9);
    }
    let battery = &response["diagnostic"]["battery"];
    assert!(battery["boardLossW"].as_f64().unwrap() > 0.0);
    assert_eq!(battery["busVoltageV"], rows.last().unwrap()[index("board.busVoltage")]);
    assert_eq!(battery["boardLossW"], rows.last().unwrap()[index("board.loss")]);
}

#[test]
fn board_ports_live_motor_order_minimum_voltage_and_heat() {
    let mut e = Engine::start();
    let mut request = load();
    let z: Vec<Vec<f64>> = (0..4).map(|i| (0..4).map(|j|
        if i == j { 0.01 + 0.005 * i as f64 } else { 0.004 }).collect()).collect();
    request["propulsion"]["boardPortsOhm"] = json!(z);
    // A different motor list order must preserve tap identity.
    request["propulsion"]["motors"].as_array_mut().unwrap().reverse();
    assert_eq!(e.ok(request)["valid"], true);
    let mut request = start();
    request["sampleEverySteps"] = json!(1);
    let initial = e.ok(request);
    let columns = initial["channels"].as_array().unwrap();
    let index = |name: &str| columns.iter().position(|c| c == name).unwrap();
    let response = e.ok(step(12, climb(0.8)));
    let rows = response["samples"]["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 12);
    for row in rows {
        let value = |name: &str| row[index(name)].as_f64().unwrap();
        let motor = |i: usize, field: &str| value(&format!("motor.{i}.{field}"));
        let current = (0..4).map(|i| motor(i, "current") * motor(i, "throttle")).collect::<Vec<_>>();
        let total: f64 = current.iter().sum();
        let pack = 10.0 - 0.01 * total;
        let mut minimum = f64::INFINITY;
        let mut loss = 0.;
        for i in 0..4 {
            let drop: f64 = (0..4).map(|j| z[3-i][3-j] * current[j]).sum();
            let voltage = pack - drop;
            minimum = minimum.min(voltage);
            loss += drop * current[i];
            let winding = (voltage * motor(i, "throttle") - motor(i, "speed") / 100.) / 0.1;
            assert!((motor(i, "current") - winding).abs() < 1e-10);
        }
        assert!((value("pack.current") - total).abs() < 1e-10);
        assert!((value("board.busVoltage") - minimum).abs() < 1e-10);
        assert!((value("board.loss") - loss).abs() < 1e-9);
    }
}

#[test]
fn start_step_end() {
    let mut e = Engine::loaded();
    let started = e.ok(start());
    assert_eq!(started["dtS"], 0.001);
    assert_eq!(started["maxStepsPerRequest"], 100);
    let d = &started["diagnostic"];
    assert_eq!(d["state"]["steps"], 0);
    assert_eq!(d["control"], Value::Null, "the controller has not run yet");
    assert_eq!(d["airDensityKgM3"], 1.225);
    assert_eq!(d["motors"].as_array().unwrap().len(), 4);
    assert_eq!(d["battery"]["voltageV"], 10.0);

    let r = e.ok(step(10, climb(0.0)));
    assert_eq!(r["stepsRun"], 10);
    assert_eq!(r["endReason"], Value::Null);
    assert_eq!(r["diagnostic"]["state"]["steps"], 10); // The LAST diagnostic only.
    assert_eq!(r["diagnostic"]["state"]["timeS"].as_f64().unwrap(), 0.01);
    assert_eq!(r["stateHash"].as_str().unwrap().len(), 16);
    assert_eq!(r["contactsDropped"], 0);
    // Resting on the ground: the body touches from time 0.
    assert!(r["contacts"].as_array().unwrap().iter().any(|c| c["partId"] == "body" && c["with"] == "ground" && c["startS"] == 0.0), "{r}");
    assert_eq!(e.ok(step(5, climb(0.0)))["diagnostic"]["state"]["steps"], 15);
    assert_eq!(e.ok(json!({"type": "flight.session.end"}))["ended"], true);
    e.refused(step(1, climb(0.0)), "NO_SESSION", "flight.session.start");
    assert_eq!(e.ok(json!({"type": "flight.session.end"}))["ended"], false);
}

#[test]
fn a_new_start_replaces_the_session() {
    let mut e = Engine::loaded();
    e.ok(start());
    e.ok(step(20, climb(0.0)));
    e.ok(start());
    assert_eq!(e.ok(step(3, climb(0.0)))["diagnostic"]["state"]["steps"], 3);
}

/// Every value the debug panel shows, in camelCase, from the mainline's own quantities.
#[test]
fn the_diagnostic_has_every_debug_panel_value_and_its_torques_add_up() {
    let mut e = Engine::loaded();
    e.ok(start());
    let setpoint = json!({"climbRateMps": 2.0, "yawRateRadps": 0.5});
    e.ok(step(100, setpoint.clone()));
    let r = e.ok(step(100, setpoint));
    let d = &r["diagnostic"];
    for key in ["state", "motors", "battery", "loads", "airDensityKgM3", "control"] {
        assert!(d.get(key).is_some(), "{key} in {d}");
    }
    for key in ["steps", "timeS", "positionM", "quaternion", "comM", "linearVelocityMps", "angularVelocityRadps", "angularVelocityBodyRadps"] {
        assert!(d["state"].get(key).is_some(), "state.{key}");
    }
    let motors = d["motors"].as_array().unwrap();
    assert_eq!(motors.len(), 4);
    for m in motors {
        for key in ["partId", "throttle", "rpm", "thrustN", "dragTorqueNm"] {
            assert!(m.get(key).is_some(), "motor.{key}");
        }
        assert!(m["rpm"].as_f64().unwrap() > 0.0, "the motors spin: {m}");
    }
    for key in ["voltageV", "currentA", "chargeUsedC", "stateOfCharge"] {
        assert!(d["battery"].get(key).is_some(), "battery.{key}");
    }
    assert!(d["battery"]["chargeUsedC"].as_f64().unwrap() > 0.0);
    assert!(d["battery"]["voltageV"].as_f64().unwrap() < 10.0, "the pack sags under load");
    let c = &d["control"];
    for key in ["torqueDemand", "rateIntegral", "collectiveThrust", "saturation"] {
        assert!(c.get(key).is_some(), "control.{key}");
    }
    assert_eq!(c["saturation"]["positive"].as_array().unwrap().len(), 4);
    assert_eq!(c["saturation"]["negative"].as_array().unwrap().len(), 4);
    let l = &d["loads"];
    let v = |key: &str| -> Vec<f64> { l[key].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect() };
    let thrust: f64 = motors.iter().map(|m| m["thrustN"].as_f64().unwrap()).sum();
    assert!((v("thrustBodyN")[2] - thrust).abs() < 0.02 * thrust, "thrust {:?} vs Σ per motor {thrust}", v("thrustBodyN"));
    assert!(thrust > 1.0, "the quad climbs on ≈ its weight and more: {thrust} N");
    for k in 0..3 {
        let sum = v("armTorqueNm")[k] + v("dragReactionTorqueNm")[k] + v("spinUpReactionTorqueNm")[k] + v("rotorGyroTorqueNm")[k];
        assert!((v("totalTorqueNm")[k] - sum).abs() < 1e-9, "axis {k}: total {:?} vs sources {sum}", v("totalTorqueNm"));
    }
    assert!(v("dragBodyN").iter().all(|x| x.is_finite()));
}

#[test]
fn refusals_keep_the_sidecar_alive() {
    let mut e = Engine::start();
    e.refused(step(1, climb(0.0)), "NO_SESSION", "flight.session.start");
    e.refused(start(), "NO_VEHICLE", "vehicle.load");
    // A vehicle without propulsion cannot fly.
    let mut bare = load();
    bare.as_object_mut().unwrap().remove("propulsion");
    bare.as_object_mut().unwrap().remove("aero");
    assert_eq!(e.call(bare)["result"]["valid"], true);
    e.refused(start(), "INVALID_PARAMS", "propulsion");
    assert_eq!(e.call(load())["result"]["valid"], true);

    let mut no_cutoff = start();
    no_cutoff.as_object_mut().unwrap().remove("cutoff");
    e.refused(no_cutoff.clone(), "CUTOFF_REQUIRED", "cutoff");
    no_cutoff["cutoff"] = Value::Null;
    e.refused(no_cutoff, "CUTOFF_REQUIRED", "cutoff");
    for cutoff in [
        json!({"type": "voltageV", "value": 0.0}),
        json!({"type": "chargeMah", "value": -5.0}),
        json!({"type": "capacity", "value": 5.0}),
        json!({"type": "voltageV"}),
        json!({"type": "voltageV", "value": 9.0, "extra": 1}),
    ] {
        let mut r = start();
        r["cutoff"] = cutoff;
        e.refused(r, "INVALID_PARAMS", "");
    }
    // A motor whose propeller data has no reference density cannot be scaled to the flight's air: refused,
    // naming the motor (the density is stated by the data's source or entered by the user, never assumed).
    let mut no_reference = load();
    for m in no_reference["propulsion"]["motors"].as_array_mut().unwrap() {
        m.as_object_mut().unwrap().remove("referenceDensityKgM3");
    }
    assert_eq!(e.call(no_reference.clone())["result"]["valid"], true, "a definition without it still loads");
    e.refused(start(), "INVALID_PARAMS", "reference density");
    e.refused(sim_run(0.1, 0.0, 1.225), "INVALID_PARAMS", "reference density");
    let mut invalid = load();
    invalid["propulsion"]["motors"][0]["referenceDensityKgM3"] = json!(-1.0);
    let r = e.call(invalid);
    assert_eq!(r["result"]["valid"], false);
    assert_eq!(r["result"]["errors"][0]["path"], "propulsion.motors[0].referenceDensityKgM3");
    assert_eq!(e.call(load())["result"]["valid"], true);
    let mut r = start();
    r.as_object_mut().unwrap().remove("airDensityKgM3");
    e.refused(r.clone(), "INVALID_PARAMS", "airDensityKgM3");
    r["airDensityKgM3"] = json!(0.0);
    e.refused(r, "INVALID_PARAMS", "airDensityKgM3");
    let mut r = start();
    r["environment"] = json!({"ground": {"friction": 0.5}, "obstacles": []});
    e.refused(r, "ENVIRONMENT_INCOMPLETE", "restitution");
    let mut r = start();
    r.as_object_mut().unwrap().remove("environment");
    e.refused(r, "ENVIRONMENT_INCOMPLETE", "environment");
    let mut r = start();
    r["startPositionM"] = json!([0.0, 0.0, 0.0]);
    e.refused(r, "INVALID_PARAMS", "inside");
    let mut r = start();
    r["gains"] = json!({"MC_NOPE": 1.0});
    e.refused(r, "INVALID_PARAMS", "unknown PX4 parameter");
    let mut r = start();
    r["durationS"] = json!(1.0); // A session has no duration.
    e.refused(r, "INVALID_PARAMS", "durationS");
    let mut r = start();
    r["gains"] = json!({"MC_ROLL_P": 7.0});
    e.ok(r); // Valid overrides are accepted.

    // A refused start leaves no session behind, even when one was running.
    e.ok(start());
    let mut r = start();
    r["startPositionM"] = json!([0.0, 0.0, 0.0]);
    e.refused(r, "INVALID_PARAMS", "inside");
    e.refused(step(1, climb(0.0)), "NO_SESSION", "flight.session.start");

    e.ok(start());
    for steps in [0, 101, 1_000_000] {
        e.refused(step(steps, climb(0.0)), "INVALID_PARAMS", "steps");
    }
    for (bad, why) in [
        (json!({"attitude": [0.0, 0.0, 0.0, 2.0]}), "unit quaternion"),
        (json!({"yawRateRadps": "x"}), ""),
        (json!({"altitudeM": 0.5, "extra": 1}), ""),
        (json!({"gains": {"MC_ROLL_P": 7.0}}), "gains"),
        (json!("level"), ""),
    ] {
        e.refused(step(1, bad), "INVALID_PARAMS", why);
    }
    let mut fractional = step(1, climb(0.0));
    fractional["steps"] = json!(1.5);
    e.refused(fractional, "INVALID_PARAMS", "");
    // None of the refused steps advanced the session.
    assert_eq!(e.ok(step(1, climb(0.0)))["diagnostic"]["state"]["steps"], 1);
}

#[test]
fn a_cutoff_ends_the_run_and_freezes_it() {
    let mut e = Engine::loaded();
    let mut request = start();
    request["cutoff"] = json!({"type": "chargeMah", "value": 0.001});
    e.ok(request);
    let r = e.ok(step(100, climb(2.0)));
    assert_eq!(r["endReason"], "chargeCutoff");
    let ran = r["stepsRun"].as_u64().unwrap();
    assert!(ran >= 1 && ran < 100, "{r}");
    assert_eq!(r["diagnostic"]["state"]["steps"].as_u64().unwrap(), ran);
    // An ended run stays frozen, whatever the setpoint.
    let again = e.ok(step(100, climb(2.0)));
    assert_eq!(again["stepsRun"], 0);
    assert_eq!(again["endReason"], "chargeCutoff");
    assert_eq!(again["stateHash"], r["stateHash"]);

    // A voltage cut-off: the 10 V pack sags below 9.9 V as the rotors start.
    let mut request = start();
    request["cutoff"] = json!({"type": "voltageV", "value": 9.9});
    e.ok(request);
    assert_eq!(e.ok(step(100, climb(2.0)))["endReason"], "voltageCutoff");
}

/// Merges per-request contact lists the way the renderer does: by part, object and start time.
fn merge(into: &mut BTreeMap<String, Value>, contacts: &Value) {
    for c in contacts.as_array().unwrap() {
        into.insert(format!("{}|{}|{}", c["partId"], c["with"], c["startS"]), c.clone());
    }
}

/// Runs a session in chunks of `k` steps (then the remainder) for `total` steps.
fn chunked(k: u64, total: u64, rate: f64, rho: f64) -> (Value, Vec<Value>, Vec<Value>) {
    let mut e = Engine::loaded();
    e.ok(start_at(rho));
    let (mut merged, mut per_request, mut last) = (BTreeMap::new(), Vec::new(), Value::Null);
    let mut done = 0;
    while done < total {
        let n = k.min(total - done);
        let r = e.ok(step(n, climb(rate)));
        assert_eq!(r["stepsRun"], n);
        merge(&mut merged, &r["contacts"]);
        per_request.push(r["contacts"].clone());
        last = r;
        done += n;
    }
    (last, merged.into_values().collect(), per_request)
}

#[test]
fn chunked_stepping_matches_one_sim_run_in_controller_mode() {
    // A lift-off from the ground at 2 m/s: contact starts at 0 and ends once airborne. Flown at 2000 m
    // (rho != rho_ref), so the scaled coefficients of the session and of sim.run are what is compared.
    const TOTAL: u64 = 700;
    let mut reference_engine = Engine::loaded();
    let reference = reference_engine.ok(sim_run(TOTAL as f64 / 1000.0, 2.0, RHO_2000_M));
    let expected = reference["stateHash"].as_str().unwrap();
    let reference_contacts = reference["contacts"].as_array().unwrap();
    assert!(reference_contacts.iter().any(|c| c["endS"].is_number()), "the quad lifts off: {reference_contacts:?}");
    // The scaling is really applied: at the data's own density the flight is another one.
    let at_reference = reference_engine.ok(sim_run(TOTAL as f64 / 1000.0, 2.0, 1.225));
    assert_ne!(at_reference["stateHash"].as_str().unwrap(), expected, "2000 m is not sea level");
    assert!(
        at_reference["motors"][0]["thrustN"].as_f64().unwrap() != reference["motors"][0]["thrustN"].as_f64().unwrap(),
        "the motors load differently"
    );

    for k in [1, 7, 33, 100] {
        let (last, contacts, _) = chunked(k, TOTAL, 2.0, RHO_2000_M);
        assert_eq!(last["stateHash"], expected, "chunks of {k}");
        assert_eq!(&contacts, reference_contacts, "contacts, chunks of {k}");
        assert_eq!(last["diagnostic"]["state"]["positionM"], reference["state"]["positionM"], "chunks of {k}");
    }
}

/// `sim.run` flies the same physics as a session: with propulsion loaded it needs the air density (no default),
/// and each motor's coefficients are scaled by rho / rho_ref,i in it too.
#[test]
fn sim_run_with_propulsion_needs_the_air_density() {
    let mut e = Engine::loaded();
    let mut r = sim_run(0.1, 0.0, 1.225);
    r.as_object_mut().unwrap().remove("airDensityKgM3");
    e.refused(r, "INVALID_PARAMS", "air density");
    assert_eq!(e.ok(sim_run(0.1, 0.0, 1.225))["steps"], 100);
}

#[test]
fn contacts_start_and_end_appear_in_the_request_that_has_them() {
    let (_, contacts, per_request) = chunked(50, 700, 2.0, 1.225);
    let first_end = contacts.iter().filter_map(|c| c["endS"].as_f64()).fold(f64::INFINITY, f64::min);
    assert!(first_end.is_finite(), "the quad lifts off: {contacts:?}");
    assert!(per_request[0].as_array().unwrap().iter().any(|c| c["startS"] == 0.0 && c["with"] == "ground"));
    let ended_in = per_request.iter().position(|list| list.as_array().unwrap().iter().any(|c| c["endS"].as_f64() == Some(first_end))).unwrap();
    assert!(first_end >= ended_in as f64 * 0.05 && first_end < (ended_in as f64 + 1.0) * 0.05, "ended at {first_end} s in request {ended_in}");
    // A request with no contact event in its window returns none.
    assert!(per_request.iter().any(|list| list.as_array().unwrap().is_empty()));
}

/// The vehicle starts resting on the ground, the controller holds a vertical speed of 0: it takes off
/// at 2 m/s and, released, climbs no further (what the flight test page does with W and release).
#[test]
fn climb_then_release_holds_a_vertical_speed_of_zero() {
    let mut e = Engine::loaded();
    e.ok(start());
    let mut z = 0.0;
    for _ in 0..10 {
        z = e.ok(step(100, climb(2.0)))["diagnostic"]["state"]["comM"][2].as_f64().unwrap();
    }
    assert!(z > 0.5, "after 1 s of W the quad is up: {z} m");
    let mut vz = 9.0;
    for _ in 0..40 {
        vz = e.ok(step(100, climb(0.0)))["diagnostic"]["state"]["linearVelocityMps"][2].as_f64().unwrap();
    }
    assert!(vz.abs() < 0.1, "released after 4 s: {vz} m/s");
}

/// Thrust and torque scale as rho / rho_ref, so the same build must spin faster in thin air. In a hover the
/// thrust per motor is W / 4 whatever the air, so k_T' w^2 = W / 4 gives w ∝ sqrt(rho_ref / rho): flown at
/// 3000 m (ISA, 0.9093 kg/m³, USSA 1976 Table I) against sea level the speed rises by sqrt(1.225 / 0.9093)
/// = 1.1607 and the throttle rises with it, the pack draws more current, and the same density as the data's
/// changes nothing.
#[test]
fn the_same_build_hovers_faster_in_thin_air_as_rho_over_rho_ref_predicts() {
    let hover = |rho: f64| -> (f64, f64, f64) {
        let mut e = Engine::loaded();
        let mut request = start();
        request["airDensityKgM3"] = json!(rho);
        e.ok(request);
        let mut last = Value::Null;
        for _ in 0..150 {
            last = e.ok(step(100, json!({"altitudeM": 1.0})));
        }
        let d = &last["diagnostic"];
        let motors = d["motors"].as_array().unwrap();
        let mean = |key: &str| motors.iter().map(|m| m[key].as_f64().unwrap()).sum::<f64>() / 4.0;
        let z = d["state"]["comM"][2].as_f64().unwrap();
        assert!((z - 1.0).abs() < 0.02, "holds 1 m at {rho} kg/m³: {z}");
        (mean("rpm"), mean("throttle"), d["battery"]["currentA"].as_f64().unwrap())
    };
    let (rpm0, throttle0, amps0) = hover(1.225);
    let (rpm3, throttle3, amps3) = hover(0.9093);
    let predicted = (1.225f64 / 0.9093).sqrt();
    assert!((rpm3 / rpm0 - predicted).abs() < 0.005 * predicted, "speed ratio {} vs predicted {predicted}", rpm3 / rpm0);
    assert!(throttle3 > throttle0, "hover throttle rises: {throttle0} -> {throttle3}");
    assert!(amps3 > amps0, "and so does the current: {amps0} -> {amps3}");
    // Thrust per motor is the same weight share in both.
    let mut e = Engine::loaded();
    e.ok(start());
    let thrust = (0..150).map(|_| e.ok(step(100, json!({"altitudeM": 1.0})))).last().unwrap()["diagnostic"]["motors"][0]["thrustN"].as_f64().unwrap();
    assert!((thrust - 9.80665 / 4.0).abs() < 0.01 * thrust, "{thrust} N per motor");
}

// T01.4. Use the actual host as the source. A simulated display only determines
// request boundaries, never the physics step or the sensor delivery schedule.
#[cfg(feature = "autopilot")]
#[test]
fn alamein_gps_timing_survives_display_rate_changes_and_rejects_old_sessions() {
    use alamein_contract::clock::{Clock, Error, SensorCursor, Stamp, DEFAULT_STEP_NS};

    #[derive(Clone, Copy)]
    struct Fix {
        source: Stamp,
        ready: Stamp,
        z: f64,
    }

    struct Run {
        hash: Value,
        trace: Vec<Value>,
        fixes: Vec<Fix>,
    }

    fn fly(e: &mut Engine, clock: &mut Clock, gps: &mut SensorCursor, fps: u32) -> Run {
        let mut fixes = Vec::<Fix>::new();
        let mut request = start();
        request["includeSensorTiming"] = json!(true);
        request["sampleEverySteps"] = json!(1);
        request["sensors"] = json!({
            "seed": 721, "gyro": null, "accelerometer": null, "barometer": null,
            "gps": { "positionSigmaHorizontalM": 0.1, "positionSigmaVerticalM": 0.2,
                     "velocitySigmaMps": 0.05, "periodSteps": 200, "delaySteps": 70 }
        });
        let initial = e.ok(request);
        let columns = initial["channels"].as_array().unwrap();
        let index = |name: &str| columns.iter().position(|c| c == name).unwrap();
        let acquired = index("sensor.gps.acquiredStep");
        let delivered = index("sensor.gps.deliveredStep");
        let z = index("sensor.gps.position.z");
        let mut trace = Vec::new();
        let mut hash = Value::Null;
        for frame in 1..=fps {
            let deadline = (u64::from(frame) * 1000).div_ceil(u64::from(fps));
            let sent = clock.stamp();
            let response = e.ok(step(deadline - sent.tick, climb(0.8)));
            let samples = response["samples"]["rows"].as_array().unwrap();
            assert_eq!(samples.len() as u64, deadline - sent.tick);
            for row in samples {
                let now = clock.advance().unwrap();
                assert_eq!(row[index("step")].as_f64(), Some(now.tick as f64));
                let due = clock.due(fps, 1).unwrap();
                assert_eq!(due, (now.tick == deadline).then_some(u64::from(frame)));
                if now.tick < 71 {
                    assert!(row[z].is_null() && row[acquired].is_null() && row[delivered].is_null());
                    continue;
                }
                let first = 1 + (now.tick - 71) / 200 * 200;
                assert_eq!(row[acquired].as_f64(), Some(first as f64));
                assert_eq!(row[delivered].as_f64(), Some((first + 70) as f64));
                let (source, ready) = clock.sensor_stamps(
                    sent.session, row[acquired].as_f64().unwrap() as u64,
                    row[delivered].as_f64().unwrap() as u64,
                ).unwrap();
                assert_eq!(ready.time_ns - source.time_ns, 70_000_000);
                assert!(row[z].is_number());
                let height = row[z].as_f64().unwrap();
                let update = gps.accept(clock, sent.session, source.tick, ready.tick).unwrap();
                if now == ready {
                    assert_eq!(update, Some((source, ready)));
                    fixes.push(Fix { source, ready, z: height });
                } else {
                    assert_eq!(update, None);
                    assert_eq!(height, fixes.last().unwrap().z);
                }
                trace.push(row[z].clone());
            }
            hash = response["stateHash"].clone();
        }
        assert!(hash.is_string());
        assert_eq!(e.ok(json!({"type": "flight.session.end"}))["ended"], true);
        assert_eq!(fixes.len(), 5);
        assert_eq!(trace.len() - fixes.len(), 925);
        Run { hash, trace, fixes }
    }

    let mut e = Engine::loaded();
    let mut clock = Clock::new(41, DEFAULT_STEP_NS).unwrap();
    let mut gps = SensorCursor::default();
    let first = fly(&mut e, &mut clock, &mut gps, 30);
    clock.reset(42).unwrap();
    let second = fly(&mut e, &mut clock, &mut gps, 144);
    assert_eq!(first.hash, second.hash);
    assert_eq!(first.trace, second.trace);
    let (old, current) = (first.fixes, second.fixes);

    // A second client drains a delayed queue at tick 1000. Replay actual
    // sidecar fixes with duplicates, reversed pairs and a pre-reset packet.
    let mut delayed = SensorCursor::default();
    let mut latest = None;
    let mut applied = Vec::new();
    let queue = [current[1], current[0], current[1], current[2], old[4],
                 current[4], current[3]];
    for (i, fix) in queue.iter().enumerate() {
        let result = delayed.accept(&clock, fix.source.session, fix.source.tick, fix.ready.tick);
        if fix.source.session != clock.stamp().session {
            assert_eq!(result, Err(Error::WrongSession));
        } else if let Some((source, ready)) = result.unwrap() {
            assert_eq!((source, ready), (fix.source, fix.ready));
            applied.push(source.tick);
            latest = Some((source.tick, fix.z));
        }
        let (tick, height) = latest.unwrap();
        assert_eq!(tick, [201, 201, 201, 401, 401, 801, 801][i]);
        println!("P01_QUEUE,{i},{},{},{},{tick},{height}", fix.source.session, fix.source.tick, fix.z);
    }
    assert_eq!(applied, [201, 401, 801]);
    assert_eq!(latest, Some((801, current[4].z)));
    assert_eq!(clock.sensor_stamps(41, 801, 871), Err(Error::WrongSession));
    for (taken, ready) in [(0, 0), (10, 9), (901, 1001)] {
        assert_eq!(clock.sensor_stamps(42, taken, ready), Err(Error::WrongTick));
    }
}

/// Seeded noisy sensors with different rates and delays, all observed only.
#[cfg(feature = "autopilot")]
fn noisy_start(seed: i64) -> Value {
    let imu = |sigma: f64| json!({"noiseSigma": sigma, "vibrationSigma": 0, "bias": null, "randomWalk": 0, "delaySteps": 2, "range": null});
    let mut accelerometer = imu(0.05);
    accelerometer["mountPositionM"] = json!([0.0, 0.0, 0.0]);
    let mut request = start();
    request["sampleEverySteps"] = json!(1);
    request["sensors"] = json!({
        "seed": seed, "gyro": imu(0.002), "accelerometer": accelerometer,
        "barometer": {"referenceAltitudeM": 0, "referenceTemperatureK": null, "sigmaPa": 0.3, "biasPa": null, "periodSteps": 40, "delaySteps": 16},
        "gps": {"positionSigmaHorizontalM": 0.1, "positionSigmaVerticalM": 0.2, "velocitySigmaMps": 0.05, "periodSteps": 200, "delaySteps": 70},
    });
    request
}

/// Step the live session to `total`, one request per display frame at `fps`
/// (at most 100 steps). The command changes at tick 2,000 whatever the frames.
#[cfg(feature = "autopilot")]
fn fly_frames(e: &mut Engine, session: Option<u64>, seed: i64, fps: u64, total: u64,
              mut row: impl FnMut(&Value)) -> Value {
    let mut request = noisy_start(seed);
    if let Some(id) = session {
        request["sessionId"] = json!(id);
    }
    let initial = e.ok(request);
    assert_eq!(initial["channels"].as_array().unwrap()[..2], [json!("time"), json!("step")]);
    let (mut tick, mut frame, mut hash) = (0, 1, Value::Null);
    while tick < total {
        let deadline = (frame * 1000_u64).div_ceil(fps);
        if deadline <= tick {
            frame += 1;
            continue;
        }
        let command_change = if tick < 2000 { 2000 } else { total };
        let n = (deadline - tick).min(100).min(total - tick).min(command_change - tick);
        let mut request = step(n, climb(if tick < 2000 { 0.8 } else { 0.0 }));
        if let Some(id) = session {
            request["sessionId"] = json!(id);
        }
        let response = e.ok(request);
        assert_eq!(response["stepsRun"], n);
        let rows = response["samples"]["rows"].as_array().unwrap();
        assert_eq!(rows.len() as u64, n);
        rows.iter().for_each(&mut row);
        tick += n;
        hash = response["stateHash"].clone();
    }
    hash
}

// T01.3 on the real engine session: 60 s of physics at 1 kHz with a capture
// schedule on (0, 60]. The integer clock is driven by the engine's own rows and
// checked against deadlines computed here in exact integer arithmetic.
// `--nocapture` prints the data for scripts/alamein/benchmarks/p01_capture.py.
#[cfg(feature = "autopilot")]
#[test]
fn alamein_t01_3_sixty_seconds_of_engine_time_keep_the_capture_grid() {
    use alamein_contract::clock::{Clock, DEFAULT_STEP_NS};

    let mut e = Engine::loaded();
    let mut clock = Clock::new(1, DEFAULT_STEP_NS).unwrap();
    // (rate numerator, rate denominator, expected requests in (0, 60]).
    let rates: [(u32, u32, u64); 2] = [(30, 1, 1800), (30_000, 1001, 1798)];
    let mut counts = [0_u64; 2];
    let mut times = vec![0.0]; // Engine time of each committed step.
    fly_frames(&mut e, None, 721, 30, 60_000, |row| {
        let now = clock.advance().unwrap();
        assert_eq!(row[1].as_f64(), Some(now.tick as f64));
        let time_s = row[0].as_f64().unwrap();
        // The engine's time carries no accumulated sum: it equals tick * 1 ms.
        assert!((time_s - now.tick as f64 / 1000.0).abs() < 1e-9, "{time_s} at {}", now.tick);
        times.push(time_s);
        for (i, &(num, den, _)) in rates.iter().enumerate() {
            if let Some(k) = clock.due(num, den).unwrap() {
                counts[i] += 1;
                assert_eq!(k, counts[i]);
                // First engine step at or after k*den/num seconds.
                let expected = (k * u64::from(den) * 1000).div_ceil(u64::from(num));
                assert_eq!(now.tick, expected, "request {k} at {num}/{den} Hz");
                let late_s = time_s - (k as f64 * f64::from(den) / f64::from(num));
                assert!((-1e-9..0.001).contains(&late_s), "request {k} late by {late_s} s");
            }
        }
    });
    assert_eq!(clock.stamp().tick, 60_000);
    assert_eq!(clock.stamp().time_ns, 60_000_000_000);
    assert_eq!(counts, [rates[0].2, rates[1].2]);
    // For the report. The second schedule is a counterfactual the engine never
    // used: one request every round(1000/30) = 33 steps.
    for k in 1..=1800_u64 {
        let (grid, naive) = ((k * 1000).div_ceil(30), 33 * k);
        println!("P01_CAPTURE,{k},{grid},{},{naive},{}", times[grid as usize], times[naive as usize]);
    }
}

// T01.4. Same seed and commands, different display rates: identical rows and
// final hash. A session identity does not enter the physics.
#[cfg(feature = "autopilot")]
#[test]
fn alamein_t01_4_frame_rate_does_not_change_the_trace_or_hash() {
    let run = |session, seed, fps| {
        let mut e = Engine::loaded();
        let mut rows = Vec::new();
        let hash = fly_frames(&mut e, session, seed, fps, 5000, |row| rows.push(row.clone()));
        assert!(hash.is_string());
        (rows, hash)
    };
    let reference = run(None, 721, 30);
    assert_eq!(reference.0.len(), 5000);
    for (session, fps) in [(None, 144), (None, 7), (Some(9), 60)] {
        let other = run(session, 721, fps);
        assert_eq!(other.1, reference.1, "{fps} fps");
        assert!(other.0 == reference.0, "rows differ at {fps} fps");
    }
    let reseeded = run(None, 722, 30);
    assert!(reseeded.0 != reference.0 && reseeded.1 != reference.1, "the seed must reach the trace");
}

// A01.5. A caller-stepped session is paused while nobody asks: wall-clock time
// between requests changes nothing, and a one-step request advances one tick.
#[test]
fn alamein_pause_is_not_stepping_and_single_step_is_one_tick() {
    let fly = |pause_ms: u64| {
        let mut e = Engine::loaded();
        e.ok(start());
        e.ok(step(50, climb(2.0)));
        let mut seen = Vec::new();
        for tick in 51..=60 {
            std::thread::sleep(std::time::Duration::from_millis(pause_ms));
            let r = e.ok(step(1, climb(2.0)));
            assert_eq!(r["stepsRun"], 1);
            assert_eq!(r["diagnostic"]["state"]["steps"], tick);
            assert!((r["diagnostic"]["state"]["timeS"].as_f64().unwrap() - tick as f64 * 0.001).abs() < 1e-12);
            seen.push((r["stateHash"].clone(), r["diagnostic"]["state"].clone()));
        }
        seen
    };
    assert_eq!(fly(0), fly(150));
}

// T01.4 / A01.5. Requests from a previous session are refused and leave the
// live one untouched.
#[test]
fn alamein_requests_from_a_previous_session_are_refused() {
    let tagged = |mut request: Value, id: u64| {
        request["sessionId"] = json!(id);
        request
    };
    let end = json!({"type": "flight.session.end"});
    let mut control = Engine::loaded();
    control.ok(tagged(start(), 2));
    control.ok(tagged(step(20, climb(2.0)), 2));
    let expected = control.ok(tagged(step(20, climb(2.0)), 2))["stateHash"].clone();

    let mut e = Engine::loaded();
    e.ok(tagged(start(), 1));
    e.ok(tagged(step(20, climb(0.5)), 1));
    e.ok(tagged(start(), 2));
    e.ok(tagged(step(20, climb(2.0)), 2));
    // A step, an untagged step, an end and a replayed start from before.
    e.refused(tagged(step(100, climb(-2.0)), 1), "STALE_SESSION", "sessionId 1");
    e.refused(step(100, climb(-2.0)), "STALE_SESSION", "sessionId none");
    e.refused(tagged(end.clone(), 1), "STALE_SESSION", "sessionId 1");
    e.refused(end.clone(), "STALE_SESSION", "sessionId none");
    e.refused(tagged(start(), 1), "STALE_SESSION", "not newer");
    e.refused(tagged(start(), 2), "STALE_SESSION", "not newer");
    let after = e.ok(tagged(step(20, climb(2.0)), 2));
    assert_eq!(after["diagnostic"]["state"]["steps"], 40);
    assert_eq!(after["stateHash"], expected);
    assert_eq!(e.ok(tagged(end.clone(), 2))["ended"], true);
    // Ending does not free the id.
    e.refused(tagged(start(), 2), "STALE_SESSION", "not newer");
    // Clients that never send an id behave as before, and a tagged request
    // cannot act on their session.
    e.ok(start());
    e.refused(tagged(step(1, climb(0.0)), 2), "STALE_SESSION", "live session is none");
    assert_eq!(e.ok(step(1, climb(0.0)))["stepsRun"], 1);
    assert_eq!(e.ok(end)["ended"], true);
}

/// P03 in flight. The motor model must receive exactly the conditioned command, once.
#[test]
fn esc_conditioning_delays_slews_and_idles_the_live_session_once() {
    let fly = |esc: Option<Value>| {
        let mut e = Engine::loaded();
        let mut request = start();
        if let Some(esc) = esc {
            request["esc"] = esc;
        }
        e.ok(request);
        let mut rows = Vec::new();
        for _ in 0..60 {
            let r = e.ok(step(1, climb(1.0)));
            let motor = &r["diagnostic"]["motors"][0];
            rows.push((motor["throttle"].as_f64().unwrap(), motor["rpm"].as_f64().unwrap()));
        }
        let hash = e.ok(step(1, climb(1.0)))["stateHash"].clone();
        (rows, hash)
    };
    let (plain, plain_hash) = fly(None);
    // No delay, no idle and limits above any step of the command change nothing physical.
    let (open, _) = fly(Some(json!({"delayTicks": 0, "idle": 0.0, "risePerS": 1e6, "fallPerS": 1e6})));
    assert_eq!(plain, open);
    let (slow, hash) = fly(Some(json!({"delayTicks": 3, "idle": 0.06, "risePerS": 20.0, "fallPerS": 35.0})));
    assert_ne!(plain_hash, hash);
    // The queue starts at idle for exactly three ticks, then rises by 0.02 per tick.
    assert_eq!(slow[..3].iter().map(|r| r.0).collect::<Vec<_>>(), [0.06; 3]);
    assert!((slow[3].0 - 0.08).abs() < 1e-12, "{}", slow[3].0);
    assert!(slow.windows(2).all(|w| w[1].0 - w[0].0 <= 0.02 + 1e-12 && w[0].0 - w[1].0 <= 0.035 + 1e-12));
    assert!(slow[20].1 < plain[20].1, "the rotor lags with the command");
    // Repeatable, including the pending commands.
    assert_eq!(hash, fly(Some(json!({"delayTicks": 3, "idle": 0.06, "risePerS": 20.0, "fallPerS": 35.0}))).1);
    let mut e = Engine::loaded();
    for bad in [json!(null), json!({"delayTicks": 3}), json!({"delayTicks": 0, "idle": 1.0, "risePerS": 1.0, "fallPerS": 1.0}),
                json!({"delayTicks": 0, "idle": 0.0, "risePerS": 0.0, "fallPerS": 1.0})] {
        let mut request = start();
        request["esc"] = bad;
        assert_eq!(e.call(request)["error"]["code"], "INVALID_PARAMS");
    }
}

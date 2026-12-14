use super::*;
use crate::environment::Environment;
use crate::flight::Flight;
use crate::math::STANDARD_GRAVITY as G;
use crate::propulsion::{BatteryParams, MotorPropulsion, Propulsion, PropulsionDefinition};
use crate::sim::{SimConfig, Simulation};
use crate::vehicle::fixtures::with_totals;
use crate::vehicle::{CollisionShape, MotorBody, PartBody, ShapePose, Spin, Vehicle};
use serde_json::json;
use std::f64::consts::{FRAC_PI_2, PI, TAU};

fn stated(value: f64, note: &str) -> Sourced {
    Sourced { value, source: ValueSource::Stated, low: None, high: None, note: note.into() }
}

#[test]
fn uniform_cantilever_stiffness_is_3ei_over_l3() {
    let i_m4 = 4.0e-11;
    let modulus = 60.0e9;
    let stations = [0.02, 0.06, 0.10, 0.14]
        .map(|r_m| BladeStation { r_m, area_m2: 3.0e-5, second_moment_m4: i_m4, section_modulus_m3: 1.5e-8 });

    // Within the station span: L = 0.14 - 0.02 = 0.12 m, k = 3 E I / L³.
    let l = 0.14 - 0.02;
    let expected = 3.0 * modulus * i_m4 / (l * l * l);
    let actual = cantilever_stiffness(&stations, 0.14, 0.02, modulus);
    assert!(((actual - expected) / expected).abs() < 1e-9, "got {actual}, expected {expected}");

    // Extending across clamped end regions: root_r = 0.01, r = 0.16 => L = 0.15 m.
    let l_ext = 0.16 - 0.01;
    let expected_ext = 3.0 * modulus * i_m4 / (l_ext * l_ext * l_ext);
    let actual_ext = cantilever_stiffness(&stations, 0.16, 0.01, modulus);
    assert!(((actual_ext - expected_ext) / expected_ext).abs() < 1e-9, "got {actual_ext}, expected {expected_ext}");

    // Two-station truly uniform span (i0 = i1 = i_m4) on [0, L].
    let two_uniform = [0.0, 0.15]
        .map(|r_m| BladeStation { r_m, area_m2: 3.0e-5, second_moment_m4: i_m4, section_modulus_m3: 1.5e-8 });
    let expected_two = 3.0 * modulus * i_m4 / 0.15_f64.powi(3);
    let actual_two = cantilever_stiffness(&two_uniform, 0.15, 0.0, modulus);
    assert!(((actual_two - expected_two) / expected_two).abs() < 1e-9, "got {actual_two}, expected {expected_two}");
}

#[test]
fn linearly_tapered_cantilever_stiffness_matches_closed_form() {
    let modulus = 60.0e9;
    let l = 0.15;
    let i_ref = 2.0e-11;

    // 1. Tapering down toward tip: I(x) = I_ref * (2 - x / L) on [0, L] (|η| = 2/3 > 0.1, log branch).
    // Exact integral: ∫_0^L (L - x)² / (E * I_ref * (2 - x / L)) dx = (L³ / (E * I_ref)) * (ln 2 - 1/2).
    let taper_down = [
        BladeStation { r_m: 0.0, area_m2: 4.0e-5, second_moment_m4: 2.0 * i_ref, section_modulus_m3: 1.5e-8 },
        BladeStation { r_m: l, area_m2: 2.0e-5, second_moment_m4: i_ref, section_modulus_m3: 1.0e-8 },
    ];
    let exact_down = modulus * i_ref / (l.powi(3) * (2.0_f64.ln() - 0.5));
    let got_down = cantilever_stiffness(&taper_down, l, 0.0, modulus);
    assert!(((got_down - exact_down) / exact_down).abs() < 1e-9, "got {got_down}, expected {exact_down}");

    // 2. Tapering up toward tip: I(x) = I_ref * (1 + x / L) on [0, L] (η = 2/3 > 0.1, log branch).
    // Exact integral: ∫_0^L (L - x)² / (E * I_ref * (1 + x / L)) dx = (L³ / (E * I_ref)) * (4 ln 2 - 5/2).
    let taper_up = [
        BladeStation { r_m: 0.0, area_m2: 2.0e-5, second_moment_m4: i_ref, section_modulus_m3: 1.0e-8 },
        BladeStation { r_m: l, area_m2: 4.0e-5, second_moment_m4: 2.0 * i_ref, section_modulus_m3: 1.5e-8 },
    ];
    let exact_up = modulus * i_ref / (l.powi(3) * (4.0 * 2.0_f64.ln() - 2.5));
    let got_up = cantilever_stiffness(&taper_up, l, 0.0, modulus);
    assert!(((got_up - exact_up) / exact_up).abs() < 1e-9, "got {got_up}, expected {exact_up}");

    // 3. Gentle linear taper: I(x) from I_ref * (1 - u) to I_ref * (1 + u) with u = 0.04 (η = 0.08 <= 0.1, Taylor branch).
    // Exact integral: (L³ / (8 u³ E I_ref)) * ((1 + u)² ln((1 + u) / (1 - u)) - 2 u (1 + 2 u)).
    let u = 0.04;
    let gentle_taper = [
        BladeStation { r_m: 0.0, area_m2: 3.0e-5, second_moment_m4: i_ref * (1.0 - u), section_modulus_m3: 1.0e-8 },
        BladeStation { r_m: l, area_m2: 3.0e-5, second_moment_m4: i_ref * (1.0 + u), section_modulus_m3: 1.0e-8 },
    ];
    let gentle_compliance = (l.powi(3) / (8.0 * u.powi(3) * modulus * i_ref))
        * ((1.0 + u).powi(2) * ((1.0 + u) / (1.0 - u)).ln() - 2.0 * u * (1.0 + 2.0 * u));
    let exact_gentle = 1.0 / gentle_compliance;
    let got_gentle = cantilever_stiffness(&gentle_taper, l, 0.0, modulus);
    assert!(((got_gentle - exact_gentle) / exact_gentle).abs() < 1e-9, "got {got_gentle}, expected {exact_gentle}");
}

#[test]
fn impact_force_spring_mass() {
    assert!((impact_force(2.0, 0.01, 1e4) - 20.0).abs() < 1e-12);
    assert_eq!(impact_force(0.0, 0.01, 1e4), 0.0);
    assert_eq!(impact_force(2.0, 0.0, 1e4), 0.0);
    assert_eq!(impact_force(2.0, 0.01, 0.0), 0.0);
}

#[test]
fn blade_passes_counts_crossings() {
    assert_eq!(blade_passes(0.0, 3.0 * PI, FRAC_PI_2, 2), vec![0, 1]);
    assert_eq!(blade_passes(0.0, 0.1, FRAC_PI_2, 2), Vec::<u32>::new());
    assert_eq!(blade_passes(0.0, PI, FRAC_PI_2, 2), vec![0]);
    assert_eq!(blade_passes(PI, TAU, FRAC_PI_2, 2), vec![1]);
    assert_eq!(blade_passes(PI, 3.0 * PI, FRAC_PI_2, 2), vec![1, 0]);
    // A three-blade rotor has distinct blade identities in reverse rotation.
    assert_eq!(blade_passes(0.0, -PI, 0.0, 3), vec![1]);
}

#[test]
fn root_overload_loses_blade() {
    // Two-station blade: r0 = 0.02 m, r1 = 0.12 m (L = 0.10 m), uniform I = 2e-11 m⁴ and Z = 1e-8 m³.
    // Volume = 0.5 * (4e-5 + 2e-5) * 0.10 = 3e-6 m³, mass = 1500 * 3e-6 = 0.0045 kg.
    // m_eff = (33 / 140) * 0.0045 kg, k = 3 * 50e9 * 2e-11 / 0.10³ = 3000 N/m.
    // Root moment capacity = 500e6 * 1e-8 = 5.0 N·m => F_lim = 5.0 / 0.10 = 50 N (v_lim ≈ 28.03 m/s).
    let stations = [
        BladeStation { r_m: 0.02, area_m2: 4.0e-5, second_moment_m4: 2.0e-11, section_modulus_m3: 1.0e-8 },
        BladeStation { r_m: 0.12, area_m2: 2.0e-5, second_moment_m4: 2.0e-11, section_modulus_m3: 1.0e-8 },
    ];
    assert_eq!(blade_failure(&stations, 0.12, 25.0, 1500.0, 50.0e9, 500.0e6), None);

    let fail = blade_failure(&stations, 0.12, 35.0, 1500.0, 50.0e9, 500.0e6).expect("root should fail");
    assert!(!fail.chipped);
    assert!((fail.station_r - 0.02).abs() < 1e-15);
    assert!((fail.lost_mass_kg - 0.0045).abs() < 1e-12);
    // Centroid: ((0.10 / 6) * (4e-5 * 0.16 + 2e-5 * 0.26)) / 3e-6 = 29 / 450 m.
    let expected_centroid = 29.0 / 450.0;
    assert!((fail.lost_centroid_r - expected_centroid).abs() < 1e-12);
}

#[test]
fn outer_overload_chips() {
    // Two-station blade struck near the tip at contact_r = 0.14 m:
    // Root s0 (r = 0.02 m, Z = 2e-8 m³): arm = 0.12 m => F_lim,0 = 10.0 / 0.12 = 83.33 N.
    // Outer s1 (r = 0.10 m, Z = 2e-9 m³): arm = 0.04 m => F_lim,1 = 1.0 / 0.04 = 25.0 N.
    // Mass to 0.14 m: 1500 * (0.5 * (4e-5 + 1e-5) * 0.08 + 1e-5 * 0.04) = 0.0036 kg.
    // k = 3 * 50e9 * 2e-11 / 0.12³ = 1736.11 N/m, √(m_eff * k) ≈ 1.2138 N·s/m => v_lim,1 ≈ 20.60 m/s.
    let stations = [
        BladeStation { r_m: 0.02, area_m2: 4.0e-5, second_moment_m4: 2.0e-11, section_modulus_m3: 2.0e-8 },
        BladeStation { r_m: 0.10, area_m2: 1.0e-5, second_moment_m4: 2.0e-11, section_modulus_m3: 2.0e-9 },
    ];
    assert_eq!(blade_failure(&stations, 0.14, 18.0, 1500.0, 50.0e9, 500.0e6), None);

    let chip = blade_failure(&stations, 0.14, 30.0, 1500.0, 50.0e9, 500.0e6).expect("outer station should chip");
    assert!(chip.chipped);
    assert!((chip.station_r - 0.10).abs() < 1e-15);
    // Lost tip from 0.10 m to 0.14 m at constant A = 1e-5 m²: mass = 1500 * 1e-5 * 0.04 = 0.0006 kg, centroid = 0.12 m.
    assert!((chip.lost_mass_kg - 0.0006).abs() < 1e-12);
    assert!((chip.lost_centroid_r - 0.12).abs() < 1e-12);
}

fn single_prop_vehicle() -> (Vehicle, Propulsion) {
    let (m_body, hx, hy, hz) = (0.98, 0.05, 0.04, 0.02);
    let body = PartBody {
        part_id: "body".into(),
        mass_kg: m_body,
        com: [0.0, 0.0, 0.05],
        inertia: [
            m_body * (4.0 * (hy * hy + hz * hz)) / 12.0,
            m_body * (4.0 * (hx * hx + hz * hz)) / 12.0,
            m_body * (4.0 * (hx * hx + hy * hy)) / 12.0,
            0.0,
            0.0,
            0.0,
        ],
        pose: ShapePose { position: [0.0, 0.0, 0.05], quaternion: [0.0, 0.0, 0.0, 1.0] },
        shape: CollisionShape::Box { half_extents: [hx, hy, hz] },
    };
    let (m_prop, r, hh) = (0.02, 0.15, 0.004);
    let prop = PartBody {
        part_id: "prop-1".into(),
        mass_kg: m_prop,
        com: [0.0, 0.0, 0.0],
        inertia: [
            m_prop * (3.0 * r * r + 4.0 * hh * hh) / 12.0,
            m_prop * (3.0 * r * r + 4.0 * hh * hh) / 12.0,
            0.5 * m_prop * r * r,
            0.0,
            0.0,
            0.0,
        ],
        pose: ShapePose { position: [0.0, 0.0, 0.0], quaternion: [0.0, 0.0, 0.0, 1.0] },
        shape: CollisionShape::Cylinder { radius: r, half_height: hh },
    };
    let mut def = with_totals(vec![body, prop]);
    def.motors = vec![MotorBody {
        part_id: "m1".into(),
        position: [0.0, 0.0, 0.0],
        thrust_axis: [0.0, 0.0, 1.0],
        spin: Spin::Ccw,
    }];
    let vehicle = Vehicle::from_definition(def).unwrap();
    let propulsion = Propulsion::from_definition(
        PropulsionDefinition {
            version: 1,
            motors: vec![MotorPropulsion {
                part_id: "m1".into(),
                kv_rad_per_sv: 100.0,
                resistance_ohm: 0.1,
                no_load_current_a: 0.5,
                thrust_coef_ns2: 2e-5,
                torque_coef_nms2: 1e-7,
                inertia_kg_m2: 2e-5,
                throttle_map: None,
                reference_density_kg_m3: Some(1.225),
            }],
            battery: BatteryParams { open_circuit_voltage_v: 10.0, internal_resistance_ohm: 0.01, capacity_c: 18_720.0 },
        },
        &vehicle.definition,
    )
    .unwrap();
    (vehicle, propulsion)
}

fn weak_prop_damage_config(motor_index: usize) -> DamageConfig {
    DamageConfig {
        propellers: vec![PropellerDamage {
            part_id: "prop-1".into(),
            motor_index,
            blades: 2,
            hub_radius_m: 0.02,
            tip_radius_m: 0.15,
            density_kg_m3: stated(1500.0, "CFRP test density"),
            modulus_pa: stated(50.0e9, "CFRP test modulus"),
            strength_pa: stated(50.0e6, "deliberately fragile test blade"),
            stations: vec![
                BladeStation { r_m: 0.02, area_m2: 4.0e-5, second_moment_m4: 2.0e-11, section_modulus_m3: 1.0e-8 },
                BladeStation { r_m: 0.14, area_m2: 2.0e-5, second_moment_m4: 1.0e-11, section_modulus_m3: 5.0e-9 },
            ],
        }],
        arms: vec![],
        parts: vec![],
        escs: vec![],
    }
}

#[test]
fn exact_tip_strike_counts_passes_and_includes_mass_to_tip() {
    let mut damage = DamageState::new(weak_prop_damage_config(0), &["prop-1".into()], 1).unwrap();
    let prop = &mut damage.propellers[0];
    let contact = StepContact { part_index: 0, object: crate::environment::Object::Ground,
        friction: 0.5, impulse_ns: 0.06, arm_body: Vector::Y * 0.15 };
    let sweep = RotorSweep { angle0: 0.0, angle1: 3.0 * PI, omega0: 450.0, omega1: 450.0,
        axis: Vector::Z, spin: 1.0, hub: Vector::ZERO, com_velocity_body: Vector::ZERO, angular_velocity_body: Vector::ZERO };
    let mut events = Vec::new();
    let (struck, impulse) = prop.strikes(sweep, &[contact], 0.0, &mut events);
    assert!(struck);
    // Both blades strike at π/2 and 3π/2. Blade 0 is already gone at 5π/2.
    assert_eq!(events.iter().map(|e| e.kind).collect::<Vec<_>>(),
        [DamageKind::BladeLost, DamageKind::BladeLost, DamageKind::PropellerDestroyed]);
    assert_eq!(events[0].detail["bladePasses"], 2.0);
    assert_eq!(events[0].detail["bladeIndex"], 0.0);
    assert_eq!(events[1].detail["bladeIndex"], 1.0);
    assert!((events[0].detail["impulsePerPassNs"] - 0.03).abs() < 1e-15);
    // Coulomb torque μ F r, integrated over two 0.03 N·s impulses at the tip.
    assert_eq!(braking_torque(0.5, 10.0, 0.15), 0.75);
    assert!((impulse - 2.0 * 0.5 * 0.03 * 0.15).abs() < 1e-15);
    // Trapezoidal area over 0.02..0.14 m, plus the final centimetre at constant tip section.
    let mass = 1500.0 * (0.12 * 3e-5 + 0.01 * 2e-5);
    assert!((events[0].detail["lostMassKg"] - mass).abs() < 1e-14);
}

#[test]
fn hub_contact_brakes_without_blade_damage() {
    let (vehicle, propulsion) = single_prop_vehicle();
    // Vertical post beneath the hub only: x ∈ [0.006, 0.010] m, y ∈ [-0.002, 0.002] m => r <= 0.0102 m < hub_radius_m (0.02 m).
    let env = Environment::from_json(&json!({
        "ground": null,
        "obstacles": [{
            "id": "hub-post",
            "center": [0.008, 0.0, -0.054],
            "halfExtents": [0.002, 0.002, 0.05],
            "quaternion": [0.0, 0.0, 0.0, 1.0],
            "friction": 0.8,
            "restitution": 0.0
        }]
    }))
    .unwrap();

    let mut sim = Simulation::with_environment(&vehicle, SimConfig::default(), &env, [0.0, 0.0, 0.005]).unwrap();
    let mut flight = Flight::new(&vehicle, propulsion.clone(), None, None).unwrap();
    flight.set_damage(weak_prop_damage_config(0)).unwrap();
    flight.set_rotor_speeds(&[800.0]).unwrap();

    let mut free_sim = Simulation::new(&vehicle, SimConfig::default()).unwrap();
    let mut free_flight = Flight::new(&vehicle, propulsion, None, None).unwrap();
    free_flight.set_rotor_speeds(&[800.0]).unwrap();

    for _ in 0..80 {
        flight.step(&mut sim, &[0.0]);
        free_flight.step(&mut free_sim, &[0.0]);
    }

    let contacts = sim.contacts().0;
    assert!(
        contacts.iter().any(|c| c.part_id == "prop-1" && c.with == "obstacle:hub-post" && c.impulse_ns > 0.0),
        "expected hub contact on prop-1, got {contacts:?}"
    );
    assert!(
        flight.motors()[0].rpm < free_flight.motors()[0].rpm - 10.0,
        "hub friction must brake the rotor: {} rpm vs free {} rpm",
        flight.motors()[0].rpm,
        free_flight.motors()[0].rpm
    );
    assert!(flight.damage_events().is_empty(), "hub contact must not damage blades: {:?}", flight.damage_events());
}

#[test]
fn stopped_rotor_contact_is_not_a_strike() {
    let (vehicle, propulsion) = single_prop_vehicle();
    // Ledge under the outer blade at r ≈ 0.10 m (between hub 0.02 m and tip 0.15 m).
    let env = Environment::from_json(&json!({
        "ground": null,
        "obstacles": [{
            "id": "ledge",
            "center": [0.10, 0.0, -0.054],
            "halfExtents": [0.01, 0.01, 0.05],
            "quaternion": [0.0, 0.0, 0.0, 1.0],
            "friction": 0.8,
            "restitution": 0.0
        }]
    }))
    .unwrap();

    let mut sim_on = Simulation::with_environment(&vehicle, SimConfig::default(), &env, [0.0, 0.0, 0.005]).unwrap();
    let mut flight_on = Flight::new(&vehicle, propulsion.clone(), None, None).unwrap();
    flight_on.set_damage(weak_prop_damage_config(0)).unwrap();

    let mut sim_off = Simulation::with_environment(&vehicle, SimConfig::default(), &env, [0.0, 0.0, 0.005]).unwrap();
    let mut flight_off = Flight::new(&vehicle, propulsion, None, None).unwrap();

    for _ in 0..80 {
        flight_on.step(&mut sim_on, &[0.0]);
        flight_off.step(&mut sim_off, &[0.0]);
    }

    let contacts = sim_on.contacts().0;
    assert!(
        contacts.iter().any(|c| c.part_id == "prop-1" && c.with == "obstacle:ledge" && c.impulse_ns > 0.0),
        "expected blade-region contact on stopped prop-1, got {contacts:?}"
    );
    assert_eq!(flight_on.motors()[0].rpm, 0.0);
    assert!(flight_on.damage_events().is_empty(), "stopped rotor contact is not a strike: {:?}", flight_on.damage_events());
    assert_eq!(sim_on.state(), sim_off.state(), "stopped rotor must receive no strike braking reaction");
    assert_eq!(flight_on.hash_words(), flight_off.hash_words());
}

#[test]
fn damage_on_without_contact_keeps_hash() {
    // 1. Check against the committed pre-E2 hover baseline from environment/tests.rs (`no_contact_output_unchanged`).
    let (m, a, b, c) = (1.0, 0.1, 0.1, 0.04);
    let brick = PartBody {
        part_id: "brick".into(),
        mass_kg: m,
        com: [0.0; 3],
        inertia: [
            m * (b * b + c * c) / 12.0,
            m * (a * a + c * c) / 12.0,
            m * (a * a + b * b) / 12.0,
            0.0,
            0.0,
            0.0,
        ],
        pose: ShapePose { position: [0.0; 3], quaternion: [0.0, 0.0, 0.0, 1.0] },
        shape: CollisionShape::Box { half_extents: [a / 2.0, b / 2.0, c / 2.0] },
    };
    let mut def = with_totals(vec![brick]);
    def.motors = [Spin::Cw, Spin::Ccw]
        .into_iter()
        .enumerate()
        .map(|(i, spin)| MotorBody {
            part_id: format!("m{i}"),
            position: [0.0; 3],
            thrust_axis: [0.0, 0.0, 1.0],
            spin,
        })
        .collect();
    let vehicle = Vehicle::from_definition(def).unwrap();
    let motors = vehicle
        .definition
        .motors
        .iter()
        .map(|m| MotorPropulsion {
            part_id: m.part_id.clone(),
            kv_rad_per_sv: 100.0,
            resistance_ohm: 0.1,
            no_load_current_a: 0.5,
            thrust_coef_ns2: 2e-5,
            torque_coef_nms2: 1e-7,
            inertia_kg_m2: 2e-5,
            throttle_map: None,
            reference_density_kg_m3: None,
        })
        .collect();
    let p = Propulsion::from_definition(
        PropulsionDefinition {
            version: 1,
            motors,
            battery: BatteryParams { open_circuit_voltage_v: 10.0, internal_resistance_ohm: 0.01, capacity_c: 18_720.0 },
        },
        &vehicle.definition,
    )
    .unwrap();
    let throttle = crate::scenario::predicted_hover_throttle(&vehicle, &p, vehicle.totals.mass_kg).unwrap();
    let omega = (vehicle.totals.mass_kg * G / (2.0 * p.motors[0].k_thrust)).sqrt();
    let ground = Environment::from_json(&json!({ "ground": { "friction": 0.5, "restitution": 0.0 }, "obstacles": [] })).unwrap();

    let mut flight = Flight::new(&vehicle, p, None, None).unwrap();
    flight.set_damage(weak_prop_damage_config(0)).unwrap();
    flight.set_rotor_speeds(&[omega; 2]).unwrap();
    let mut sim = Simulation::with_environment(&vehicle, SimConfig::default(), &ground, [0.0, 0.0, 1.0]).unwrap();
    for _ in 0..1000 {
        flight.step(&mut sim, &[throttle; 2]);
    }
    assert!(sim.contacts().0.is_empty());
    assert!(flight.damage_events().is_empty());
    assert_eq!(flight.hash_words(), [0x407ef24851e122f3, 0x407ef24851e122f3, 0x4008dae79208d231]);
    assert_eq!(sim.state_hash_with(&flight.hash_words()), 0x8192b3f93b738014);

    // 2. Also verify a vehicle with an active propeller cylinder collider hovering above ground without contact.
    let (prop_vehicle, prop_p) = single_prop_vehicle();
    let omega_prop = (prop_vehicle.totals.mass_kg * G / prop_p.motors[0].k_thrust).sqrt();
    let throttle_prop = crate::scenario::predicted_hover_throttle(&prop_vehicle, &prop_p, prop_vehicle.totals.mass_kg).unwrap();
    let run_prop_hover = |enable_damage: bool| {
        let mut f = Flight::new(&prop_vehicle, prop_p.clone(), None, None).unwrap();
        if enable_damage {
            f.set_damage(weak_prop_damage_config(0)).unwrap();
        }
        f.set_rotor_speeds(&[omega_prop]).unwrap();
        let mut s = Simulation::with_environment(&prop_vehicle, SimConfig::default(), &ground, [0.0, 0.0, 1.0]).unwrap();
        for _ in 0..500 {
            f.step(&mut s, &[throttle_prop]);
        }
        assert!(s.contacts().0.is_empty());
        (f.hash_words(), s.state_hash_with(&f.hash_words()))
    };
    assert_eq!(run_prop_hover(true), run_prop_hover(false));
}

#[test]
fn propeller_blade_strike_records_event_and_hashes_damage_state() {
    let (vehicle, propulsion) = single_prop_vehicle();
    let env = Environment::from_json(&json!({
        "ground": null,
        "obstacles": [{
            "id": "pole",
            "center": [0.10, 0.0, -0.054],
            "halfExtents": [0.01, 0.01, 0.05],
            "quaternion": [0.0, 0.0, 0.0, 1.0],
            "friction": 0.6,
            "restitution": 0.0
        }]
    }))
    .unwrap();

    // Sub-hover throttle (0.5 => steady ω ≈ 472 rad/s, T ≈ 4.5 N < m g = 9.81 N) so the vehicle
    // descends onto the pole while the rotor remains actively spinning across multiple blade passes.
    let mut sim_on = Simulation::with_environment(&vehicle, SimConfig::default(), &env, [0.0, 0.0, 0.005]).unwrap();
    let mut flight_on = Flight::new(&vehicle, propulsion.clone(), None, None).unwrap();
    flight_on.set_damage(weak_prop_damage_config(0)).unwrap();
    flight_on.set_rotor_speeds(&[500.0]).unwrap();

    let mut sim_off = Simulation::with_environment(&vehicle, SimConfig::default(), &env, [0.0, 0.0, 0.005]).unwrap();
    let mut flight_off = Flight::new(&vehicle, propulsion, None, None).unwrap();
    flight_off.set_rotor_speeds(&[500.0]).unwrap();

    for _ in 0..80 {
        flight_on.step(&mut sim_on, &[0.5]);
        flight_off.step(&mut sim_off, &[0.5]);
    }

    let events = flight_on.damage_events();
    assert!(!events.is_empty(), "spinning blade strike should emit damage events");
    assert_eq!(events[0].part_id, "prop-1");
    assert_eq!(events[0].with, "obstacle:pole");
    assert!(events[0].force_n > events[0].limit_n && events[0].limit_n > 0.0);
    assert!(matches!(events[0].kind, DamageKind::BladeChipped | DamageKind::BladeLost));
    assert!(flight_off.damage_events().is_empty());
    assert_eq!(flight_off.hash_words().len(), 2);
    assert!(flight_on.hash_words().len() > flight_off.hash_words().len());
}

#[test]
fn air_gap_between_blades_does_not_prebrake_rotor_before_blade_strike() {
    let (vehicle, propulsion) = single_prop_vehicle();
    // Symmetric posts support the disc through the crossing at ±π/2. A single off-centre
    // impact pitches this vehicle away from the post before a blade can reach it.
    let post = |id: &str, y: f64| json!({
        "id": id, "center": [0.0, y, -0.054], "halfExtents": [0.01, 0.01, 0.05],
        "quaternion": [0.0, 0.0, 0.0, 1.0], "friction": 1.5, "restitution": 0.0
    });
    let env = Environment::from_json(&json!({
        "ground": null,
        "obstacles": [post("pole", 0.10), post("opposite", -0.10)]
    }))
    .unwrap();

    // Start at rest on the posts. Their tops and the disc underside are both at z = -0.004 m.
    let mut sim = Simulation::with_environment(&vehicle, SimConfig::default(), &env, [0.0; 3]).unwrap();
    let mut control_sim = Simulation::with_environment(&vehicle, SimConfig::default(), &env, [0.0; 3]).unwrap();
    let mut control = Flight::new(&vehicle, propulsion.clone(), None, None).unwrap();
    control.set_rotor_speeds(&[450.0]).unwrap();
    let rotor_inertia = propulsion.motors[0].j;
    let mut flight = Flight::new(&vehicle, propulsion, None, None).unwrap();
    flight.set_damage(weak_prop_damage_config(0)).unwrap();
    flight.set_rotor_speeds(&[450.0]).unwrap();

    // The disc carries load immediately. Continuous-disc friction would slow the rotor here.
    flight.step(&mut sim, &[0.5]);
    control.step(&mut control_sim, &[0.5]);
    assert!(sim.contacts().0.iter().any(|c| c.part_id == "prop-1" && c.with == "obstacle:pole" && c.impulse_ns > 0.0));
    assert!(flight.damage_events().is_empty());
    assert_eq!(flight.motors()[0].rpm, control.motors()[0].rpm);

    // The posts span 1.46..1.69 rad from the initial blades. At 450 rad/s
    // the first crossing is in step four (the first three sweep ~1.35 rad).
    for _ in 1..3 {
        flight.step(&mut sim, &[0.5]);
        control.step(&mut control_sim, &[0.5]);
        assert!(flight.damage_events().is_empty());
        assert_eq!(flight.motors()[0].rpm, control.motors()[0].rpm);
    }
    flight.step(&mut sim, &[0.5]);
    let events = flight.damage_events();
    assert!(events.iter().any(|e| e.part_id == "prop-1" && e.with == "obstacle:pole" && e.detail["bladeIndex"] == 0.0),
        "approaching blade should strike once it reaches the pole: {events:?}");
    control.step(&mut control_sim, &[0.5]);
    let rotor_loss = rotor_inertia * (control.motors()[0].rpm - flight.motors()[0].rpm) * TAU / 60.0;
    assert!(rotor_loss > 0.0);
    let [x, y, z, w] = sim.state().quaternion;
    let axis = rapier3d_f64::math::Rotation::from_xyzw(x, y, z, w) * Vector::Z;
    let body_gain = sim.angular_momentum_world() - control_sim.angular_momentum_world();
    assert!((body_gain - axis * rotor_loss).length() < 1e-12);
}

#[test]
fn damage_config_serde_mirrors_contract_and_denies_unknown_fields() {
    let raw = json!({
        "propellers": [{
            "partId": "prop-1",
            "motorIndex": 0,
            "blades": 2,
            "hubRadiusM": 0.015,
            "tipRadiusM": 0.165,
            "densityKgM3": { "value": 1550.0, "source": "stated", "note": "CFRP laminate datasheet" },
            "modulusPa": { "value": 60.0e9, "source": "stated", "note": "CFRP flexural modulus" },
            "strengthPa": { "value": 600.0e6, "source": "stated", "note": "CFRP flexural strength" },
            "stations": [
                { "rM": 0.02, "areaM2": 4.5e-5, "secondMomentM4": 3.4e-11, "sectionModulusM3": 2.2e-8 },
                { "rM": 0.12, "areaM2": 3.0e-5, "secondMomentM4": 1.0e-11, "sectionModulusM3": 1.0e-8 }
            ]
        }],
        "arms": [{
            "partId": "arm-1",
            "motorIndex": 0,
            "rootM": [0.05, 0.05, 0.0],
            "tipM": [0.2, 0.2, 0.0],
            "secondMomentM4": 8.0e-11,
            "sectionModulusM3": 4.0e-8,
            "massKg": 0.035,
            "modulusPa": { "value": 60.0e9, "source": "stated", "note": "CFRP arm laminate" },
            "strengthPa": { "value": 600.0e6, "source": "stated", "note": "CFRP arm flexural strength" }
        }],
        "parts": [{
            "partId": "battery-1",
            "holdingForceN": { "value": 80.0, "source": "estimate", "low": 50.0, "high": 120.0, "note": "strap estimate" },
            "contactStiffnessNPerM": { "value": 5.0e5, "source": "estimate", "low": 2.0e5, "high": 1.0e6, "note": "pack stiffness" },
            "hazardForceN": { "value": 500.0, "source": "estimate", "low": 300.0, "high": 800.0, "note": "crush hazard" }
        }],
        "escs": [{
            "motorIndex": 0,
            "firmware": "am32",
            "stallSpeedRadPerS": { "value": 15.0, "source": "estimate", "low": 10.0, "high": 30.0, "note": "AM32 stall speed" },
            "stallBoostMax": { "value": 0.25, "source": "estimate", "low": 0.1, "high": 0.5, "note": "AM32 stall boost" },
            "desyncDecelRadPerS2": { "value": 4000.0, "source": "estimate", "low": 2000.0, "high": 8000.0, "note": "desync decel" },
            "desyncThrottleFactor": { "value": 0.5, "source": "estimate", "low": 0.25, "high": 0.75, "note": "desync throttle" }
        }]
    });
    let parsed: DamageConfig = serde_json::from_value(raw.clone()).expect("contract JSON must parse");
    parsed.validate(1).expect("contract JSON must validate");
    assert_eq!(serde_json::to_value(&parsed).unwrap(), raw);

    let mut with_unknown = raw.clone();
    with_unknown.as_object_mut().unwrap().insert("extra".into(), json!(1));
    assert!(serde_json::from_value::<DamageConfig>(with_unknown).is_err());

    let mut bad_estimate = raw;
    bad_estimate["escs"][0]["stallBoostMax"].as_object_mut().unwrap().remove("low");
    let parsed_bad: DamageConfig = serde_json::from_value(bad_estimate).unwrap();
    assert!(parsed_bad.validate(1).unwrap_err().contains("escs[0].stallBoostMax.low"));
}

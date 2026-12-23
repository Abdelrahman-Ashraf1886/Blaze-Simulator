use super::*;
use crate::environment::Environment;
use crate::flight::{Cutoff, Flight};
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
            board_resistance_ohm: None,
            board_ports_ohm: None,
            board_thermal: None,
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
        friction: 0.5, impulse_ns: 0.06, arm_body: Vector::Y * 0.15, surface_velocity_world: Vector::ZERO };
    let sweep = RotorSweep { angle0: 0.0, angle1: 3.0 * PI, omega0: 450.0, omega1: 450.0,
        axis: Vector::Z, spin: 1.0, hub: Vector::ZERO, world_to_body: Rotation::IDENTITY,
        com_velocity_body: Vector::ZERO, angular_velocity_body: Vector::ZERO };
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
            board_resistance_ohm: None,
            board_ports_ohm: None,
            board_thermal: None,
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
fn mover_strike_uses_relative_blade_velocity() {
    let strike = |speed: Option<f64>| {
        let (vehicle, propulsion) = single_prop_vehicle();
        let mut scene = json!({"ground": null, "obstacles": []});
        let mut pole = json!({"id": "pole", "type": "box", "halfExtents": [0.01, 0.05, 0.01],
            "friction": 0.6, "restitution": 0});
        // Roll the vehicle 90 degrees, so the pole approaches along world -Y (body +Z).
        let start = [0.10, 0.054, 0.02];
        if let Some(v) = speed {
            pole["loop"] = json!(false);
            pole["path"] = json!([
                {"timeMs": 0, "positionM": start, "yawRad": 0},
                {"timeMs": 1000, "positionM": [start[0], start[1] - v, start[2]], "yawRad": 0}
            ]);
            scene["movers"] = json!([pole]);
        } else {
            pole["center"] = json!(start);
            pole["quaternion"] = json!([0, 0, 0, 1]);
            scene["obstacles"] = json!([pole]);
        }
        let env = Environment::from_json(&scene).unwrap();
        let config = SimConfig { gravity_mps2: 0., ..SimConfig::default() };
        let mut sim = Simulation::with_environment(&vehicle, config, &env, [0.; 3]).unwrap();
        let body = sim.vehicle_body();
        sim.world_mut().bodies[body].set_rotation(rapier3d_f64::math::Rotation::from_rotation_x(FRAC_PI_2), true);
        let mut flight = Flight::new(&vehicle, propulsion, None, None).unwrap();
        flight.set_damage(weak_prop_damage_config(0)).unwrap();
        flight.set_rotor_speeds(&[500.]).unwrap();
        flight.step(&mut sim, &[0.5]);
        flight.damage_events()[0].clone()
    };
    let fixed = strike(None);
    assert_eq!(strike(Some(0.)), fixed);
    let approaching = strike(Some(3.));
    let tangent = approaching.detail["tipSpeedMps"] * approaching.detail["contactRM"] / 0.15;
    // The pole velocity is perpendicular to the blade tangent.
    let expected = tangent.hypot(3.);
    let measured = approaching.detail["strikeSpeedMps"];
    assert!((measured - expected).abs() < 1e-10, "measured {measured}, expected {expected}");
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
    let prop = &weak_prop_damage_config(0).propellers[0];
    let cuts: Vec<_> = events.iter().filter(|e| matches!(e.kind, DamageKind::BladeChipped | DamageKind::BladeLost))
        .map(|e| (e.detail["bladeIndex"] as u32, e.detail["stationRM"])).collect();
    let share = thrust_fraction(&stations_up_to(&prop.stations, prop.tip_radius_m), &cuts, prop.blades);
    flight_on.set_rotor_speeds(&[500.0]).unwrap();
    // The fixture's loaded coefficients are at 1.225 kg/m³, including after a density change.
    for density in [1.225, 0.9, 1.225] {
        flight_on.scale_to_air_density(density).unwrap();
        let motor = &flight_on.motors()[0];
        let scale = density / 1.225 * share * 500.0_f64.powi(2);
        assert!((motor.thrust_n - 2e-5 * scale).abs() < 1e-12);
        assert!((motor.drag_torque_nm - 1e-7 * scale).abs() < 1e-14);
    }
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

#[test]
fn losing_half_a_blade_reduces_thrust_by_blade_element_share() {
    // Two blades, c(r) = 1 + r over [0,1]. Primitive r³/3 + r⁴/4.
    let stations = [0.0, 1.0].map(|r| BladeStation { r_m: r, area_m2: 1.0 + r, second_moment_m4: 0.5, section_modulus_m3: 1.0 });
    let expected = 0.5 * (1.0 + (0.125 / 3.0 + 0.0625 / 4.0) / (1.0 / 3.0 + 0.25));
    assert!((thrust_fraction(&stations, &[(0, 0.5)], 2) - expected).abs() < 1e-14);
    assert_eq!(thrust_fraction(&stations, &[(0, 0.0), (1, 0.0)], 2), 0.0);
}

#[test]
fn imbalance_force_is_mr_omega_squared() {
    assert_eq!(imbalance_force(0.002, 0.125, 200.0), 10.0);
}

fn test_esc() -> EscDamage {
    EscDamage { motor_index: 0, firmware: EscFirmware::Am32,
        stall_speed_rad_per_s: stated(100.0, "test speed"), stall_boost_max: stated(0.25, "test boost"),
        desync_decel_rad_per_s2: stated(30000.0, "test deceleration"), desync_throttle_factor: stated(0.5, "test factor") }
}

#[test]
fn stall_boost_raises_duty_without_cutting() {
    let esc = test_esc();
    let mut state = EscState::default();
    assert_eq!(state.duty(&esc, 0.0, 0.0), 0.0);
    // At rest the rotor spins up on startup power: no boost until it has run.
    assert_eq!(state.duty(&esc, 0.5, 0.0), 0.5);
    assert_eq!(state.duty(&esc, 0.5, 50.0), 0.5);
    let mut running = EscState::default();
    running.observe(&esc, 0.5, 150.0, 0.0, false);
    assert_eq!(running.duty(&esc, 0.5, 50.0), 0.625);
    assert_eq!(running.duty(&esc, 0.9, 0.0), 1.0);
    // Spin-up from rest and unloaded slowing are not stalls; a loaded running rotor is.
    assert_eq!(state.observe(&esc, 0.5, 50.0, 0.0, true), [None; 2]);
    assert_eq!(state.observe(&esc, 0.5, 150.0, 0.0, false), [None; 2]);
    assert_eq!(state.observe(&esc, 0.5, 50.0, 0.0, false), [None; 2]);
    assert_eq!(state.observe(&esc, 0.5, 150.0, 0.0, false), [None; 2]);
    assert_eq!(state.observe(&esc, 0.5, 50.0, 0.0, true), [Some(DamageKind::MotorStalled), None]);
    assert_eq!(state.observe(&esc, 0.5, 60.0, 0.0, true), [None; 2]);
    assert_eq!(state.observe(&esc, 0.5, 101.0, 0.0, false), [Some(DamageKind::MotorRestarted), None]);
}

#[test]
fn desync_lowers_duty_until_recovered() {
    let esc = test_esc();
    let mut state = EscState::default();
    assert_eq!(state.observe(&esc, 0.5, 150.0, 0.0, false), [None; 2]);
    assert_eq!(state.observe(&esc, 0.5, 80.0, 40000.0, true), [Some(DamageKind::MotorStalled), Some(DamageKind::MotorDesync)]);
    assert_eq!(state.duty(&esc, 0.5, 80.0), 0.55 * 0.5);
    assert_eq!(state.observe(&esc, 0.5, 90.0, 0.0, false), [None; 2]);
    assert_eq!(state.observe(&esc, 0.5, 100.0, 0.0, false), [None; 2]);
    assert_eq!(state.duty(&esc, 0.5, 100.0), 0.25);
    assert_eq!(state.observe(&esc, 0.5, 101.0, 0.0, false), [Some(DamageKind::MotorRestarted), None]);
    assert_eq!(state.duty(&esc, 0.5, 101.0), 0.5);
}

#[test]
fn arm_breaks_above_strength_only() {
    // Unit span, EI = 3, m_eff = 33/140 * (140/33) + 3 = 4. F = 6v, ultimate moment = 10.
    let arm = ArmDamage { part_id: "arm".into(), motor_index: 0, root_m: [0.0; 3], tip_m: [1.0, 0.0, 0.0],
        second_moment_m4: 1.0, section_modulus_m3: 1.0, mass_kg: 140.0 / 33.0,
        modulus_pa: stated(3.0, "hand case"), strength_pa: stated(10.0, "hand case") };
    let hit = |speed| arm_impact(&arm, 3.0, Vector::X, Vector::Z, speed);
    assert!(hit(1.0).is_none());
    assert_eq!(hit(1.5), Some((DamageKind::ArmCracked, 9.0, 6.0)));
    assert_eq!(hit(10.0 / 6.0), Some((DamageKind::ArmCracked, 10.0, 6.0)));
    assert_eq!(hit(2.0), Some((DamageKind::ArmBroken, 12.0, 10.0)));
    assert!(arm_impact(&arm, 3.0, Vector::X, Vector::X, 2.0).is_none());
}

// Radix-2 Cooley–Tukey FFT; each butterfly combines even and odd sample spectra.
fn fft(samples: &[f64]) -> Vec<(f64, f64)> {
    let n = samples.len();
    if n == 1 { return vec![(samples[0], 0.0)]; }
    let even = fft(&samples.iter().step_by(2).copied().collect::<Vec<_>>());
    let odd = fft(&samples.iter().skip(1).step_by(2).copied().collect::<Vec<_>>());
    (0..n).map(|k| {
        let (sin, cos) = (-TAU * k as f64 / n as f64).sin_cos();
        let (a, b) = even[k % (n / 2)];
        let (c, d) = odd[k % (n / 2)];
        (a + cos * c - sin * d, b + sin * c + cos * d)
    }).collect()
}

#[test]
fn imu_sees_imbalance_at_rotor_frequency() {
    use crate::sensors::{ImuConfig, SensorConfig, Sensors};
    let (mut vehicle, propulsion) = single_prop_vehicle();
    // Isolate translation: hub at CoM and zero aerodynamic yaw torque in the analytical hover.
    vehicle.definition.motors[0].position = vehicle.totals.com;
    let mut propulsion = propulsion;
    propulsion.motors[0].k_torque = 0.0;
    let mut config = weak_prop_damage_config(0);
    let prop = &mut config.propellers[0];
    prop.stations[0].section_modulus_m3 = 1.0;
    let mut weak = prop.stations[0];
    weak.r_m = 0.08;
    weak.section_modulus_m3 = 1e-12;
    prop.stations.insert(1, weak);
    let span = stations_up_to(&prop.stations, prop.tip_radius_m);
    let fraction = thrust_fraction(&span, &[(0, 0.08)], 2);
    let omega = (vehicle.totals.mass_kg * G / (propulsion.motors[0].k_thrust * fraction)).sqrt();
    // At steady zero drag, I_m = I0. Solve d(Voc - Rpack*d*I0) = omega/Kv + Rm*I0.
    let m = &propulsion.motors[0];
    let vm = omega / m.kv + m.r * m.i0;
    let voc = propulsion.battery.open_circuit_voltage_v;
    let duty = 2.0 * vm / (voc + (voc * voc - 4.0 * propulsion.battery.internal_resistance_ohm * m.i0 * vm).sqrt());
    let mut flight = Flight::new(&vehicle, propulsion, None, None).unwrap();
    flight.set_damage(config).unwrap();
    flight.set_rotor_speeds(&[omega]).unwrap();
    let env = Environment::from_json(&json!({"ground": null, "obstacles": [{
        "id": "post", "center": [0.0, 0.10, -0.054], "halfExtents": [0.01, 0.01, 0.05],
        "quaternion": [0.0,0.0,0.0,1.0], "friction": 0.0, "restitution": 0.0
    }]})).unwrap();
    let mut strike = Simulation::with_environment(&vehicle, SimConfig::default(), &env, [0.0; 3]).unwrap();
    strike.set_velocity(-Vector::Z, Vector::ZERO);
    for _ in 0..10 {
        flight.step(&mut strike, &[duty]);
        if !flight.damage_events().is_empty() { break; }
    }
    assert_eq!(flight.damage_events().iter().map(|e| e.kind).collect::<Vec<_>>(), [DamageKind::BladeChipped]);
    let event = &flight.damage_events()[0];
    let expected_accel = imbalance_force(event.detail["lostMassKg"], event.detail["lostCentroidRM"], omega) / vehicle.totals.mass_kg;
    let mut sim = Simulation::new(&vehicle, SimConfig::default()).unwrap();
    flight.set_rotor_speeds(&[omega]).unwrap();
    let imu = ImuConfig { noise_sigma: 0.0, vibration_sigma: 0.0, bias: [0.0; 3], random_walk: 0.0, delay_steps: 0, range: None };
    let mut sensors = Sensors::new(0, SensorConfig { accelerometer: Some((imu, vehicle.totals.com)), ..Default::default() }).unwrap();
    sensors.observe(sim.state(), sim.config());
    let samples: Vec<_> = (0..1024).map(|_| {
        flight.step(&mut sim, &[duty]);
        sensors.observe(sim.state(), sim.config());
        sensors.accelerometer().unwrap().value[0]
    }).collect();
    let spectrum = fft(&samples);
    let (bin, amplitude) = spectrum[1..samples.len() / 2].iter().enumerate().map(|(i, (re, im))| (i + 1, re.hypot(*im)))
        .max_by(|a, b| a.1.total_cmp(&b.1)).unwrap();
    let bin_hz = 1.0 / (samples.len() as f64 * sim.config().dt_s);
    assert!((bin as f64 * bin_hz - omega / TAU).abs() <= bin_hz);
    // Rectangular window worst-case half-bin scalloping retains 2/π of the amplitude.
    assert!(2.0 * amplitude / samples.len() as f64 >= 0.63 * expected_accel);
    assert!((sim.state().com_m[2] - vehicle.totals.com[2]).abs() < 1e-8);
}

#[test]
fn attachment_limits_and_battery_hazard_use_incoming_normal_speed() {
    // One kg at 2 m/s into a 100 N/m spring gives 20 N. Exercise thresholds
    // on either side and at equality, and verify persistent contact emits once.
    for (holding, expected) in [(21.0, None), (20.0, None), (12.0, Some(DamageKind::PartLoosened)),
        (10.0, Some(DamageKind::PartLoosened)), (9.0, Some(DamageKind::PartDetached))] {
        let (vehicle, propulsion) = single_prop_vehicle();
        let params = SimConfig { gravity_mps2: 0.0, ..Default::default() };
        let ground = Environment::from_json(&json!({"ground": {"friction": 0.0, "restitution": 0.0}, "obstacles": []})).unwrap();
        let mut sim = Simulation::with_environment(&vehicle, params, &ground, [0.0, 0.0, 0.015]).unwrap();
        sim.set_velocity(-2.0 * Vector::Z, Vector::ZERO);
        let mut flight = Flight::new(&vehicle, propulsion, None, None).unwrap();
        flight.set_damage(DamageConfig { parts: vec![PartDamage { part_id: "prop-1".into(), holding_force_n: stated(holding, "hand case"),
            contact_stiffness_n_per_m: stated(100.0, "hand case"), hazard_force_n: Some(stated(19.0, "hand case")) }], ..Default::default() }).unwrap();
        for _ in 0..60 { flight.step(&mut sim, &[0.0]); }
        let events = flight.damage_events();
        let kinds: Vec<_> = expected.into_iter().chain([DamageKind::BatteryHazard]).collect();
        assert_eq!(events.iter().map(|e| e.kind).collect::<Vec<_>>(), kinds);
        for e in events {
            assert_eq!(e.force_n, 20.0);
            assert_eq!(e.with, "ground");
            let expected_limit = match e.kind { DamageKind::BatteryHazard => 19.0, DamageKind::PartDetached => 2.0 * holding, _ => holding };
            assert_eq!(e.limit_n, expected_limit);
        }
    }
}

#[test]
fn am32_boost_drives_motor_and_pack_after_throttle_mapping() {
    let (vehicle, mut propulsion) = single_prop_vehicle();
    propulsion.motors[0].map = vec![[0.5, 0.3], [1.0, 1.0]];
    let mut expected = propulsion.rest();
    let applied = [0.3]; // mapped duty only: a rotor at rest spins up on startup power, no boost
    let dt = SimConfig::default().dt_s;
    propulsion.step_duties(&mut expected, &applied, dt);
    let voltage = propulsion.pack_voltage_at(&expected.omega, &applied);
    let current = propulsion.pack_current_at(&expected.omega, &applied);
    let mut sim = Simulation::new(&vehicle, SimConfig::default()).unwrap();
    let mut flight = Flight::new(&vehicle, propulsion, None, None).unwrap();
    flight.set_damage(DamageConfig { escs: vec![test_esc()], ..Default::default() }).unwrap();
    flight.step(&mut sim, &[0.5]);
    assert_eq!(flight.battery().voltage_v, voltage);
    assert_eq!(flight.battery().current_a, current);
    assert_eq!(flight.battery().charge_used_c, expected.charge_used_c);
    assert_eq!(flight.motors()[0].rpm, expected.omega[0] * 60.0 / TAU);
    for _ in 0..100 { flight.step(&mut sim, &[0.5]); }
    assert!(flight.motors()[0].rpm * TAU / 60.0 > 100.0, "the rotor passed the stall speed");
    assert!(flight.damage_events().is_empty(), "spin-up from rest is not a stall: {:?}", flight.damage_events());
}

#[test]
fn spin_up_from_rest_draws_no_more_current_with_damage_on_and_never_cuts_off() {
    let run = |damage: bool, cutoff: Option<f64>| {
        let (vehicle, propulsion) = single_prop_vehicle();
        let mut sim = Simulation::new(&vehicle, SimConfig::default()).unwrap();
        let mut flight = Flight::new(&vehicle, propulsion, None, None).unwrap();
        if damage { flight.set_damage(DamageConfig { escs: vec![test_esc()], ..Default::default() }).unwrap(); }
        if let Some(v) = cutoff { flight.set_cutoff(Cutoff::VoltageV(v)).unwrap(); }
        let (mut peak, mut min_v) = (0.0_f64, f64::INFINITY);
        for _ in 0..400 {
            flight.step(&mut sim, &[0.5]);
            peak = peak.max(flight.battery().current_a);
            min_v = min_v.min(flight.battery().voltage_v);
        }
        (peak, min_v, flight.ended())
    };
    let (off_peak, off_min_v, _) = run(false, None);
    let (on_peak, _, ended) = run(true, Some(off_min_v - 1e-9));
    assert!(on_peak <= off_peak, "damage on drew {on_peak} A at spin-up against {off_peak} A with it off");
    assert_eq!(ended, None, "spin-up with damage on must not reach the voltage cut-off");
}

#[test]
fn hover_throttle_steps_raise_no_esc_events() {
    let (vehicle, propulsion) = single_prop_vehicle();
    let mut sim = Simulation::new(&vehicle, SimConfig::default()).unwrap();
    let mut flight = Flight::new(&vehicle, propulsion, None, None).unwrap();
    flight.set_damage(DamageConfig { escs: vec![test_esc()], ..Default::default() }).unwrap();
    for throttle in [0.5, 0.8, 0.3, 0.6, 0.2, 0.7, 0.4] {
        for _ in 0..80 { flight.step(&mut sim, &[throttle]); }
    }
    assert!(flight.damage_events().is_empty(), "throttle changes are not stalls: {:?}", flight.damage_events());
}

#[test]
fn strike_that_stops_the_rotor_stalls_then_restarts_it_once() {
    let (vehicle, propulsion) = single_prop_vehicle();
    // A hub-only post, as in `hub_contact_brakes_without_blade_damage`.
    let post = Environment::from_json(&json!({"ground": null, "obstacles": [{
        "id": "hub-post", "center": [0.008, 0.0, -0.054], "halfExtents": [0.002, 0.002, 0.05],
        "quaternion": [0.0, 0.0, 0.0, 1.0], "friction": 0.8, "restitution": 0.0 }]})).unwrap();
    let mut sim = Simulation::with_environment(&vehicle, SimConfig::default(), &post, [0.0, 0.0, 0.005]).unwrap();
    let mut flight = Flight::new(&vehicle, propulsion, None, None).unwrap();
    let mut config = weak_prop_damage_config(0);
    config.escs.push(test_esc());
    flight.set_damage(config).unwrap();
    flight.set_rotor_speeds(&[800.0]).unwrap();
    let mut slowest = f64::MAX;
    // Hub friction alone brakes the rotor to a stop; full throttle then spins it up through the post.
    for throttle in [0.0, 1.0] {
        for _ in 0..4000 {
            flight.step(&mut sim, &[throttle]);
            slowest = slowest.min(flight.motors()[0].rpm * TAU / 60.0);
        }
    }
    let kinds: Vec<_> = flight.damage_events().iter().map(|e| e.kind).collect();
    assert!(slowest < 100.0, "the strike must stop the rotor below the stall speed, slowest {slowest}");
    assert_eq!(kinds, [DamageKind::MotorStalled, DamageKind::MotorRestarted]);
}

#[test]
#[ignore = "release step-time benchmark"]
fn step_time() {
    use std::time::Instant;
    let (vehicle, propulsion) = single_prop_vehicle();
    let ground = Environment::from_json(&json!({"ground": {"friction": 0.6, "restitution": 0.0}, "obstacles": []})).unwrap();
    // Same fixture and command in all four cases. Start high enough for the
    // airborne case to stay clear throughout each timing window.
    const STEPS: usize = 4096;
    for contact in [false, true] {
        let mut timings = [Vec::new(), Vec::new()];
        for round in 0..7 {
            // Alternate off/on order to share clock and temperature drift.
            for toggle in 0..2 {
                let enabled = (round + toggle) % 2;
                let height = if contact { 0.004 } else { 200.0 };
                let mut sim = Simulation::with_environment(&vehicle, SimConfig::default(), &ground, [0.0, 0.0, height]).unwrap();
                let mut flight = Flight::new(&vehicle, propulsion.clone(), None, None).unwrap();
                if enabled == 1 {
                    let mut config = weak_prop_damage_config(0);
                    config.escs.push(test_esc());
                    flight.set_damage(config).unwrap();
                }
                // Both cases have a turning rotor. At this sub-hover command the
                // grounded disc continuously carries load, even after blade loss.
                flight.set_rotor_speeds(&[200.0]).unwrap();
                for _ in 0..128 { flight.step(&mut sim, &[0.2]); }
                let start = Instant::now();
                for _ in 0..STEPS { flight.step(&mut sim, &[0.2]); }
                timings[enabled].push(start.elapsed().as_secs_f64() * 1e6 / STEPS as f64);
                assert_eq!(sim.touching_ground(), contact);
                assert_eq!(sim.contacts().0.is_empty(), !contact);
                std::hint::black_box(sim.state_hash_with(&flight.hash_words()));
            }
        }
        for (enabled, samples) in timings.iter_mut().enumerate() {
            samples.sort_by(f64::total_cmp);
            println!("contact={contact} damage={} median {:.3} us/step", enabled == 1, samples[samples.len() / 2]);
        }
    }
}

#[test]
fn successive_chips_replace_the_missing_mass_and_follow_motor_spin() {
    let mut config = weak_prop_damage_config(0);
    config.propellers[0].blades = 4;
    let mut state = DamageState::new(config, &["prop-1".into()], 1).unwrap();
    let prop = &mut state.propellers[0];
    // Uniform blade section makes missing mass rho A (tip - cut), centroid (tip + cut)/2.
    for station in &mut prop.config.stations { station.area_m2 = 2e-5; }
    for cut in [0.12, 0.06] {
        prop.blade_outer_r[1] = cut;
        prop.update_effects();
        let tip = prop.config.tip_radius_m;
        let expected = 1500.0 * 2e-5 * (tip - cut) * (tip + cut) / 2.0 * 100.0_f64.powi(2);
        // Blade 1 starts 90° around the rotor. The remaining mass is diametrically opposite.
        for spin in [-1.0, 1.0] {
            assert!((prop.unbalance(Vector::Z, spin, 0.0, 100.0) + Vector::Y * (spin * expected)).length() < 1e-12);
            assert!((prop.unbalance(Vector::Z, spin, FRAC_PI_2, 100.0) - Vector::X * expected).length() < 1e-12);
        }
    }
    prop.blade_outer_r.fill(0.0);
    prop.update_effects();
    assert_eq!(prop.thrust_fraction, 0.0);
    assert_eq!(prop.unbalance(Vector::Z, 1.0, 1.0, 100.0), Vector::ZERO);
}

#[test]
fn tip_load_includes_motor_and_propeller_mass() {
    let mut config = weak_prop_damage_config(0);
    config.arms.push(ArmDamage { part_id: "arm".into(), motor_index: 0, root_m: [0.0; 3], tip_m: [1.0, 0.0, 0.0],
        second_moment_m4: 1.0, section_modulus_m3: 1.0, mass_kg: 140.0 / 33.0,
        modulus_pa: stated(3.0, "hand case"), strength_pa: stated(10.0, "hand case") });
    let ids = ["arm".into(), "motor".into(), "prop-1".into()];
    let mut damage = DamageState::new(config, &ids, 1).unwrap();
    damage.bind_structure(&ids, &[140.0 / 33.0, 2.5, 0.5], &["motor"]);
    let mut hit = ContactEvent { impulse_only: false, part_id: "prop-1".into(), with: "ground".into(), start_s: 0.0, end_s: None,
        normal_speed_mps: 1.5, tangential_speed_mps: 0.0, impulse_ns: 0.0, energy_lost_j: 0.0,
        point_m: [1.0, 0.15, 0.0], normal_world: [0.0, 0.0, 1.0] };
    let mut events = Vec::new();
    for speed in [1.5, 1.5, 2.0, 1.5] {
        hit.normal_speed_mps = speed;
        damage.structural_impact(&hit, vec(hit.point_m), Vector::Z, 5.0, &ids, &mut events);
    }
    assert_eq!(events.iter().map(|e| (e.kind, e.part_id.as_str(), e.force_n, e.limit_n)).collect::<Vec<_>>(),
        [(DamageKind::ArmCracked, "arm", 9.0, 6.0), (DamageKind::ArmBroken, "arm", 12.0, 10.0)]);
}

// Overlapping boxes 0.08 m apart along x, so each part's CoM differs and the colliders touch.
fn row_of_parts(count: usize) -> Vehicle {
    let parts = (0..count)
        .map(|i| {
            let m = 0.10 + 0.01 * i as f64;
            let ixx = m * (0.1_f64.powi(2) + 0.1_f64.powi(2)) / 12.0;
            let mut part = crate::vehicle::fixtures::box_part(&format!("p{i}"), m, [0.08 * i as f64, 0.01 * i as f64, -0.005 * i as f64], [ixx, ixx, ixx, 0.0, 0.0, 0.0]);
            part.shape = CollisionShape::Box { half_extents: [0.05, 0.05, 0.05] };
            part
        })
        .collect();
    Vehicle::from_definition(with_totals(parts)).unwrap()
}

#[test]
fn detach_conserves_momentum() {
    let vehicle = row_of_parts(4);
    let mut sim = Simulation::new(&vehicle, SimConfig::default()).unwrap();
    sim.set_velocity(Vector::new(1.5, -2.0, 0.5), Vector::new(0.3, -0.7, 1.1));
    let (p0, l0) = sim.momentum();
    assert!(p0.length() > 1.0 && l0.length() > 0.01);
    for part in [2, 0] {
        assert!(sim.detach(part).is_some());
        let (p, l) = sim.momentum();
        assert!((p - p0).length() < 1e-9, "linear momentum {p:?} vs {p0:?}");
        assert!((l - l0).length() < 1e-9, "angular momentum {l:?} vs {l0:?}");
    }
    // The detached part moves as a point of the rigid body did: v + ω × (p − c).
    let state = sim.state();
    let body = sim.detached_body(0).unwrap();
    let rb = &sim.world_mut().bodies[body];
    assert!((rb.angvel() - vec(state.angular_velocity_radps)).length() < 1e-12);
    assert_ne!(rb.linvel(), vec(state.linear_velocity_mps));
}

#[test]
fn vehicle_mass_drops_by_part_mass() {
    let vehicle = row_of_parts(4);
    let total = vehicle.totals.mass_kg;
    let mut sim = Simulation::new(&vehicle, SimConfig::default()).unwrap();
    let handle = sim.detach(3).unwrap();
    let part = &vehicle.definition.parts[3];
    assert!((sim.totals().mass_kg - (total - part.mass_kg)).abs() < 1e-12);
    let vehicle_body = sim.vehicle_body();
    let remaining: Vec<_> = vehicle.definition.parts[..3].to_vec();
    let expected = crate::vehicle::recompute_totals(&remaining);
    let world = sim.world_mut();
    assert!((world.bodies[vehicle_body].mass() - expected.mass_kg).abs() < 1e-12);
    assert!((world.bodies[vehicle_body].local_center_of_mass() - vec(expected.com)).length() < 1e-12);
    assert!((world.bodies[handle].mass() - part.mass_kg).abs() < 1e-12);
    assert!((world.bodies[handle].local_center_of_mass() - vec(part.com)).length() < 1e-12);
    assert_eq!(sim.totals(), expected);
    // The same part cannot come off twice, and an unknown part cannot come off.
    assert!(sim.detach(3).is_none() && sim.detach(99).is_none());
    assert_eq!(sim.detach_refused(), 0);
}

#[test]
fn detached_part_falls_and_lands() {
    let vehicle = row_of_parts(3);
    let ground = Environment::from_json(&json!({"ground": {"friction": 0.6, "restitution": 0.0}, "obstacles": []})).unwrap();
    let mut sim = Simulation::with_environment(&vehicle, SimConfig::default(), &ground, [0.0, 0.0, 1.0]).unwrap();
    let part = 2;
    sim.detach(part).unwrap();
    // The rest of the vehicle hovers; the part, which overlaps its neighbour, is not pushed by it.
    let hover = crate::sim::BodyInput { force_body_n: Vector::new(0.0, 0.0, sim.totals().mass_kg * G), torque_body_nm: Vector::ZERO };
    let handle = sim.detached_body(part).unwrap();
    let z = |sim: &mut Simulation| sim.world_mut().bodies[handle].translation().z;
    for _ in 0..100 { sim.step(&hover); }
    // Free fall after 0.1 s: g t² / 2 below the start.
    assert!((1.0 - z(&mut sim) - 0.5 * G * 0.01).abs() < 1e-3, "fell to {}", z(&mut sim));
    for _ in 0..1500 { sim.step(&hover); }
    let rb = &sim.world_mut().bodies[handle];
    // Box half height 0.05 m, resting on the ground within the solver's allowed error.
    assert!((rb.translation().z + vehicle.definition.parts[part].com[2] - 0.05).abs() < 5e-4, "rests at {}", rb.translation().z);
    assert!(rb.linvel().length() < 1e-3, "still moving at {}", rb.linvel().length());
    assert!(sim.state().position_m[2] > 0.9, "the vehicle kept hovering");
    let poses = sim.detached_poses();
    assert_eq!(poses.len(), 1);
    assert_eq!(poses[0].part_id, "p2");
    // Only the vehicle's contacts are logged, never the part's.
    assert!(sim.contacts().0.is_empty());
}

#[test]
fn seventeenth_detach_is_refused_and_counted() {
    let vehicle = row_of_parts(19);
    let mut sim = Simulation::new(&vehicle, SimConfig::default()).unwrap();
    for part in 0..16 { assert!(sim.detach(part).is_some(), "detach {part}"); }
    assert_eq!(sim.detach_refused(), 0);
    assert!(sim.detach(16).is_none());
    assert_eq!(sim.detach_refused(), 1);
    assert_eq!(sim.detached_parts().len(), 16);
    assert_eq!(sim.detached_poses().len(), 16);
    // The refused part stays on the vehicle.
    let remaining: Vec<_> = vehicle.definition.parts[16..].to_vec();
    assert_eq!(sim.totals(), crate::vehicle::recompute_totals(&remaining));
}

#[test]
fn arm_break_and_part_detached_name_what_comes_off() {
    let mut config = weak_prop_damage_config(0);
    config.arms.push(ArmDamage { part_id: "arm".into(), motor_index: 0, root_m: [0.0; 3], tip_m: [1.0, 0.0, 0.0],
        second_moment_m4: 1.0, section_modulus_m3: 1.0, mass_kg: 1.0,
        modulus_pa: stated(3.0, "hand case"), strength_pa: stated(10.0, "hand case") });
    let ids: [String; 4] = ["arm".into(), "motor".into(), "prop-1".into(), "battery".into()];
    let mut damage = DamageState::new(config, &ids, 1).unwrap();
    damage.bind_structure(&ids, &[1.0, 0.1, 0.02, 0.5], &["motor"]);
    let event = |part: &str, kind| DamageEvent { time_s: 0.0, part_id: part.into(), kind, with: "ground".into(), force_n: 0.0, limit_n: 0.0, detail: Default::default() };
    let (mut parts, mut stopped) = (Vec::new(), Vec::new());
    damage.detaches(&event("arm", DamageKind::ArmCracked), &ids, &mut parts, &mut stopped);
    damage.detaches(&event("battery", DamageKind::PartLoosened), &ids, &mut parts, &mut stopped);
    assert!(parts.is_empty() && stopped.is_empty());
    damage.detaches(&event("arm", DamageKind::ArmBroken), &ids, &mut parts, &mut stopped);
    assert_eq!((parts.clone(), stopped.clone()), (vec![1, 2], vec![0]));
    damage.detaches(&event("battery", DamageKind::PartDetached), &ids, &mut parts, &mut stopped);
    assert_eq!((parts, stopped), (vec![1, 2, 3], vec![0]));
}

#[test]
fn detached_propeller_stops_its_rotor_and_the_flight_goes_on() {
    let (vehicle, propulsion) = single_prop_vehicle();
    let mut sim = Simulation::new(&vehicle, SimConfig::default()).unwrap();
    let mut flight = Flight::new(&vehicle, propulsion, None, None).unwrap();
    flight.set_damage(weak_prop_damage_config(0)).unwrap();
    for _ in 0..200 { flight.step(&mut sim, &[0.5]); }
    assert!(flight.motors()[0].thrust_n > 0.1);
    flight.separate(&mut sim, &[1], Vec::new());
    assert_eq!(sim.detached_parts(), [1]);
    assert!((sim.totals().mass_kg - 0.98).abs() < 1e-12);
    // The throttle is still commanded; only physics removes the rotor.
    for _ in 0..50 { flight.step(&mut sim, &[0.5]); }
    let motor = &flight.motors()[0];
    assert_eq!((motor.rpm, motor.thrust_n, motor.throttle), (0.0, 0.0, 0.5));
    assert!(sim.state().linear_velocity_mps[2] < 0.0, "the vehicle falls without thrust");
}

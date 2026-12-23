//! T03.4. All profile values are synthetic simulation inputs.
use engine_core::{
    energy::{Battery, BatteryProfile, Cutoff},
    propulsion::Propulsion,
};
use serde_json::Value;
use std::{fs, path::Path};

const DT: f64 = 0.001;
const PROFILE: BatteryProfile = BatteryProfile {
    empty_ocv_v: 7.5,
    cutoff_v: 6.8,
    ambient_c: 25.,
    heat_capacity_j_per_k: 250.,
    cooling_w_per_k: 1.,
};

fn quad(capacity: f64) -> Propulsion {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/release/fixtures/self-check.json");
    let doc: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let load = &doc["vehicleLoad"];
    let mut p = load["propulsion"].clone();
    p["battery"]["capacityC"] = capacity.into();
    Propulsion::from_json(p, &serde_json::from_value(load["vehicle"].clone()).unwrap()).unwrap()
}

#[test]
fn board_series_drop_changes_draw_but_pack_heat_and_cutoff_use_only_cell_resistance() {
    let direct = quad(100.);
    let mut board = direct.clone();
    board.definition.board_resistance_ohm = Some(0.02);
    let duty = [0.5; 4];
    let speed = [0.0; 4];
    let bus = board.bus_voltage(&speed, &duty);
    let terminal = board.pack_voltage(&speed, &duty);
    let cutoff = (bus + terminal) / 2.;
    assert!(bus < cutoff && cutoff < terminal);
    let profile = BatteryProfile {
        cutoff_v: cutoff,
        cooling_w_per_k: 0.,
        ..PROFILE
    };
    let mut loaded = Battery::new(board.clone(), profile).unwrap();
    let sample = loaded.step(&duty, DT).unwrap();
    assert_eq!(sample.cutoff, None);
    let baseline = Battery::new(direct, PROFILE).unwrap().step(&duty, DT).unwrap();
    assert!(sample.current_a > 0. && sample.current_a < baseline.current_a);
    let r = board.battery.internal_resistance_ohm;
    let heat_j = sample.current_a.powi(2) * r * DT;
    let expected = profile.ambient_c + heat_j / profile.heat_capacity_j_per_k;
    assert!((sample.temperature_c - expected).abs() < 1e-12);
    assert!((sample.terminal_v - sample.ocv_v + sample.current_a * r).abs() < 1e-12);
    let mut low = Battery::new(board, BatteryProfile { cutoff_v: terminal + 0.01, ..profile }).unwrap();
    assert_eq!(low.step(&duty, DT).unwrap().cutoff, Some(Cutoff::UnderVoltage));
}

#[test]
fn known_current_discharge_and_reset() {
    let mut pack = Battery::new(quad(8.), PROFILE).unwrap();
    let mut first_cut = None;
    for tick in 1..=2000 {
        let s = pack.step_load(4., DT).unwrap();
        let expected = tick as f64 * DT * 4.;
        assert!((s.charge_c / expected - 1.).abs() < 1e-10);
        assert!((s.ocv_v - s.terminal_v - 0.04).abs() < 1e-10);
        assert!((s.ocv_v - (10. - 2.5 * (expected - 0.004) / 8.)).abs() < 1e-10);
        let rise = 0.16 * (1. - (-(tick as f64) * DT / 250.).exp());
        assert!((s.temperature_c - 25. - rise).abs() < 1e-10);
        assert_eq!(s.cutoff, (tick == 2000).then_some(Cutoff::Empty));
        if let Some(reason) = s.cutoff {
            first_cut.get_or_insert((tick, s.charge_c, reason));
        }
    }
    let empty = pack.step_load(4., DT).unwrap();
    assert_eq!(empty.cutoff, Some(Cutoff::Empty));
    assert_eq!((empty.charge_c, empty.soc), (8., 0.));
    let blocked = pack.step(&[1.; 4], DT).unwrap();
    assert_eq!(
        (blocked.current_a, blocked.cutoff),
        (0., Some(Cutoff::Empty))
    );
    assert_eq!(pack.state().omega, vec![0.; 4]);
    pack.reset();
    let full = pack.step_load(0., DT).unwrap();
    assert_eq!(full.cutoff, None);
    assert_eq!((full.soc, full.ocv_v, full.temperature_c), (1., 10., 25.));
    let reset_ok = pack.step(&[1.; 4], DT).unwrap().current_a > 0.;
    assert!(reset_ok);
    let (tick, charge, reason) = first_cut.unwrap();
    println!(
        "P03_CUTOFF,constant_load,{tick},{charge},{reason:?},{}",
        u8::from(reset_ok)
    );
}

#[test]
fn capacity_limited_motor_tick() {
    let mut pack = Battery::new(quad(0.001), PROFILE).unwrap();
    let s = pack.step(&[1.; 4], DT).unwrap();
    assert_eq!(s.cutoff, Some(Cutoff::Empty));
    assert_eq!((s.current_a, s.charge_c, s.soc), (1., 0.001, 0.));
    // Each rotor receives 0.00025 C at full duty. Losses can only reduce
    // its speed below the ideal torque impulse divided by rotor inertia.
    assert!(pack
        .state()
        .omega
        .iter()
        .all(|w| *w <= 0.00025 * 0.01 / 2e-5));
    assert_eq!(pack.step(&[1.; 4], DT).unwrap().current_a, 0.);
}

#[test]
fn sag_latches_until_reset_and_rotors_spin_down() {
    let mut pack = Battery::new(
        quad(400.),
        BatteryProfile {
            cutoff_v: 9.,
            ..PROFILE
        },
    )
    .unwrap();
    let low = pack.step(&[0.2; 4], DT).unwrap();
    assert!(low.current_a > 0.);
    let speed = pack.state().omega[0];
    let off = pack.step(&[1.; 4], DT).unwrap();
    assert_eq!(off.cutoff, Some(Cutoff::UnderVoltage));
    assert_eq!(off.charge_c, low.charge_c);
    assert!(pack.state().omega[0] < speed);
    for _ in 0..500 {
        let s = pack.step(&[0.2; 4], DT).unwrap();
        assert_eq!((s.cutoff, s.current_a), (Some(Cutoff::UnderVoltage), 0.));
    }
    assert!(pack.state().omega[0] < 1e-9);
    pack.reset();
    let reset_ok = pack.step(&[0.2; 4], DT).unwrap().current_a == low.current_a;
    assert!(reset_ok);
    println!(
        "P03_CUTOFF,motor_sag,2,{},{:?},{}",
        off.charge_c,
        off.cutoff.unwrap(),
        u8::from(reset_ok)
    );
}

fn total_thrust(pack: &Battery) -> f64 {
    pack.model()
        .motors
        .iter()
        .zip(&pack.state().omega)
        .map(|(m, w)| m.thrust(*w))
        .sum()
}

#[test]
fn full_command_matched_discharge() {
    // Compress the pack to 400 C for BOTH builds. Isolate OCV dependence
    // over 10 s at full command. Retain the same 10 mΩ series resistance.
    let p = quad(400.);
    let mut legacy = p.rest();
    let mut before = Battery::new(
        p.clone(),
        BatteryProfile {
            empty_ocv_v: 10.,
            ..PROFILE
        },
    )
    .unwrap();
    let mut after = Battery::new(p.clone(), PROFILE).unwrap();
    for tick in 1..=10000 {
        p.step(&mut legacy, &[1.; 4], DT);
        for (case, pack) in [("before", &mut before), ("after", &mut after)] {
            let s = pack.step(&[1.; 4], DT).unwrap();
            let force = total_thrust(pack);
            assert_eq!(s.cutoff, None);
            assert!(s.current_a > 0. && force > 0. && s.soc > 0. && s.terminal_v < s.ocv_v);
            if tick % 100 == 0 {
                println!(
                    "P03_ENERGY,{case},{tick},{},{},{},{force},{},{},{},none",
                    s.ocv_v, s.terminal_v, s.current_a, s.charge_c, s.soc, s.temperature_c
                );
            }
        }
        assert_eq!(&legacy, before.state());
        if tick == 1 {
            assert_eq!(before.state(), after.state());
        }
    }
    assert!(total_thrust(&after) < 0.8 * total_thrust(&before));
    assert!(after.state().charge_used_c < before.state().charge_used_c);
}

#[test]
fn invalid_input_preserves_charge() {
    assert!(Battery::new(
        quad(10.),
        BatteryProfile {
            empty_ocv_v: 10.1,
            ..PROFILE
        }
    )
    .is_err());
    assert!(Battery::new(
        quad(10.),
        BatteryProfile {
            heat_capacity_j_per_k: 0.,
            ..PROFILE
        }
    )
    .is_err());
    let mut b = Battery::new(quad(10.), PROFILE).unwrap();
    assert!(b.step_load(-1., DT).is_err());
    assert!(b.step_load(10., 0.).is_err());
    assert!(b.step(&[1.; 3], DT).is_err());
    assert!(b.step(&[f64::NAN; 4], DT).is_err());
    assert_eq!(b.state(), &b.model().rest());
}

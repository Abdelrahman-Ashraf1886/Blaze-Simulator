use super::*;

fn config() -> RotorAero {
    RotorAero {
        radius_m: 0.127, advance_ratio: Some(PropData::ApcSf10x47), rotor_drag_ns_per_m_rad: None,
        blade: Some(Blade { solidity: 0.125, lift_slope_per_rad: 5.73 }),
        dynamic_inflow: false, forward_flight: false, descent: false, coaxial: false, ceiling: false,
        pitch_to_diameter: None, wall: false, interaction: false,
    }
}

#[test]
fn advance_ratio_table_rows_midpoint_and_limits() {
    let data = PropData::ApcSf10x47;
    assert_eq!(data.coefficients(0.231), (0.0908, 0.0452));
    // Halfway between the published rows 0.231 and 0.262.
    let (ct, cp) = data.coefficients(0.2465);
    assert!((ct - 0.0882).abs() < 1e-12 && (cp - 0.0447).abs() < 1e-12);
    assert_eq!(data.coefficients(2.0), (-0.0386, 0.0073));
    let n = 100.0 / (2.0 * PI);
    for (axial, omega) in [(0.0, 100.0), (-3.0, 100.0), (3.0, 0.0), (0.0, 0.0)] {
        assert_eq!(data.ratios(axial, omega), (1.0, 1.0));
    }
    let (thrust, torque) = data.ratios(0.231 * n * 0.254, 100.0);
    assert!((thrust - 0.0908 / 0.122929).abs() < 1e-9 && (torque - 0.0452 / 0.049670).abs() < 1e-9);
    // Monotone decreasing, hence no spurious thrust between rows.
    let mut last = data.coefficients(0.0);
    for i in 1..=800 {
        let now = data.coefficients(i as f64 * 0.001);
        assert!(now.0 <= last.0 && now.1 <= last.1, "J {}", i as f64 * 0.001);
        last = now;
    }
}

#[test]
fn descent_fit_hand_values_and_ends() {
    let h = 4.0;
    assert_eq!(descent_inflow(0.0, h), h);
    // x = −0.5: 1 + 0.5625 − 0.343 + 0.21475 − 0.0409375.
    assert!((descent_inflow(-2.0, h) - 1.393_312_5 * h).abs() < 1e-12);
    // At x = −2 the fit meets the windmill brake momentum result v_i/v_h = 1 within 3 %.
    assert!((descent_inflow(-8.0, h) / h - 1.0).abs() < 0.03);
    assert_eq!(descent_inflow(-20.0, h), descent_inflow(-8.0, h));
    assert_eq!(descent_inflow(-3.0, 0.0), 0.0);
}

#[test]
fn wake_overlap_matches_a_point_count() {
    let c = config();
    let r = c.radius_m;
    assert!((c.wake_coverage(0.0) - 0.5).abs() < 1e-12);
    assert_eq!(c.wake_coverage(r * (1.0 + FRAC_1_SQRT_2)), 0.0);
    let d = 0.8 * r;
    let n = 1500;
    let (mut disc, mut both) = (0u32, 0u32);
    for i in 0..n {
        for j in 0..n {
            let x = (i as f64 + 0.5) / n as f64 * 2.0 * r - r;
            let y = (j as f64 + 0.5) / n as f64 * 2.0 * r - r;
            if x.hypot(y) <= r {
                disc += 1;
                both += u32::from((x - d).hypot(y) <= r * FRAC_1_SQRT_2);
            }
        }
    }
    assert!((c.wake_coverage(d) - f64::from(both) / f64::from(disc)).abs() < 1e-3);
}

#[test]
fn ceiling_ratio_hand_values() {
    let c = config();
    // d = R: γ = ½ + ½√1.125.
    let expected = (0.5 + 0.5 * 1.125_f64.sqrt()).powf(2.0 / 3.0);
    assert!((c.ceiling_ratio(c.radius_m) - expected).abs() < 1e-12);
    assert_eq!(c.ceiling_ratio(0.0), c.ceiling_ratio(0.25 * c.radius_m));
    assert!(c.ceiling_ratio(100.0 * c.radius_m) - 1.0 < 1e-5);
}

#[test]
fn refuses_bad_or_unsupported_settings() {
    assert!(config().validate().is_ok());
    let bad = |f: fn(&mut RotorAero)| {
        let mut c = config();
        f(&mut c);
        c.validate().is_err()
    };
    assert!(bad(|c| c.radius_m = 0.1));
    assert!(bad(|c| { c.advance_ratio = None; c.radius_m = f64::NAN }));
    assert!(bad(|c| c.rotor_drag_ns_per_m_rad = Some(0.0)));
    assert!(bad(|c| { c.blade = None; c.descent = true }));
    assert!(bad(|c| c.blade = Some(Blade { solidity: 0.0, lift_slope_per_rad: 5.7 })));
}

/// The blade element sensitivity behind `descent`, `coaxial` and
/// `dynamic_inflow`, checked where measurements exist: axial flow from ahead.
/// Momentum plus blade element against the published 10x4.7 climb thrust.
#[test]
fn blade_element_sensitivity_against_published_axial_flow() {
    let c = RotorAero { advance_ratio: None, ..config() };
    let (rho, n) = (1.225, 100.0);
    let omega = 2.0 * PI * n;
    let scale = rho * n * n * DIAMETER_M.powi(4);
    let data = PropData::ApcSf10x47;
    let static_n = data.coefficients(0.0).0 * scale;
    let hover = c.hover_inflow(rho, static_n);
    for j in [0.115, 0.231, 0.349, 0.460] {
        let axial = j * n * DIAMETER_M;
        let mut thrust = static_n;
        for _ in 0..200 {
            let h = c.hover_inflow(rho, thrust);
            let induced = -axial / 2.0 + (axial * axial / 4.0 + h * h).sqrt();
            thrust = (thrust + static_n - c.thrust_per_inflow(rho, omega) * (axial + induced - hover)) / 2.0;
        }
        let measured = data.coefficients(j).0 * scale;
        println!("P04_CLIMB,{j},{thrust},{measured}");
        // Good to 25 % only while the axial speed is near the hover inflow. At
        // J = 0.46 (1.6 v_h) linear blade elements lose 43 % too much.
        let error = thrust / measured - 1.0;
        if axial <= 1.3 * hover {
            assert!(error.abs() < 0.25, "J {j}: {thrust} against {measured}");
        } else {
            assert!(error < -0.25, "J {j} limit changed, update rotor_aero.rs: {thrust} against {measured}");
        }
    }
}

#[test]
fn pitch_scaling_moves_the_zero_thrust_advance_ratio() {
    let same = RotorAero { pitch_to_diameter: Some(0.47), ..config() };
    let steep = RotorAero { pitch_to_diameter: Some(0.94), radius_m: 0.0635, ..config() };
    let n = 400.0 / (2.0 * PI);
    // The measured propeller reads its own table.
    assert_eq!(same.advance_ratios(0.349 * n * 0.254, 400.0), config().advance_ratios(0.349 * n * 0.254, 400.0));
    // Twice the pitch ratio: J = 0.698 there equals J = 0.349 here. D = 0.127 m.
    let (thrust, torque) = steep.advance_ratios(0.698 * n * 0.127, 400.0);
    assert!((thrust - 0.0709 / 0.122929).abs() < 1e-9 && (torque - 0.0413 / 0.049670).abs() < 1e-9);
    assert!(RotorAero { radius_m: 0.0635, ..config() }.validate().is_err() && steep.validate().is_ok());
    assert!(RotorAero { pitch_to_diameter: Some(0.0), ..steep }.validate().is_err());
}

/// Ray distances to infinite vertical planes given as (outward direction to wall, distance).
fn planes(walls: &[(f64, f64)]) -> [Option<f64>; WALL_RAYS] {
    std::array::from_fn(|i| walls.iter().filter_map(|&(angle, d)| {
        let c = wall_direction(i).dot(Vector::new(angle.cos(), angle.sin(), 0.0));
        (c > 1e-9).then(|| d / c).filter(|&d| d <= WALL_RANGE_R * 0.127)
    }).reduce(f64::min))
}

#[test]
fn wall_pull_matches_the_measured_coefficient_and_cancels_in_a_corridor() {
    let c = config();
    let (rho, omega) = (1.2, 600.0);
    let unit = rho * (omega / (2.0 * PI)).powi(2) * 0.254_f64.powi(4);
    let near = 1.2 * 0.127;
    let (pull, tip) = c.wall_loads(rho, omega, &planes(&[(0.0, near)]));
    // Rays beyond 4 R are cut, a share below 0.1 %.
    assert!((pull.x / (0.005 * unit) - 1.0).abs() < 1e-3 && pull.y.abs() < 1e-12 && pull.z == 0.0);
    // Tips the top toward +x: positive rotation about +y.
    assert!((tip.y / (0.009 * unit * 0.254) - 1.0).abs() < 1e-3 && tip.x.abs() < 1e-12);
    // Any orientation of the same wall, within the 16-ray sampling error.
    for k in 0..32 {
        let angle = PI * f64::from(k) / 16.0 + 0.05;
        let (f, _) = c.wall_loads(rho, omega, &planes(&[(angle, near)]));
        assert!((f.length() / pull.x - 1.0).abs() < 0.04, "{angle}: {}", f.length() / pull.x);
        assert!(f.normalize().dot(Vector::new(angle.cos(), angle.sin(), 0.0)) > 0.999);
    }
    let (middle, _) = c.wall_loads(rho, omega, &planes(&[(0.0, 0.3), (PI, 0.3)]));
    assert!(middle.length() < 1e-12);
    // Monotone and gone at 4 R.
    let at = |d: f64| c.wall_loads(rho, omega, &planes(&[(0.0, d)])).0.x;
    assert!(at(near) == at(0.1) || at(0.1) >= at(near));
    assert!(at(0.2) < at(near) && at(0.3) < at(0.2) && at(0.52) == 0.0);
    assert!(at(3.6 * 0.127) < 0.06 * at(near));
}

#[test]
fn neighbour_torque_follows_the_overlap_theory_and_the_measured_floor() {
    let c = config();
    let d = 0.254;
    let one = |spacing: f64, axial: f64| c.neighbour_torque(std::iter::once((spacing * d, axial)));
    assert!((one(0.0, 0.0) - 2.0_f64.sqrt()).abs() < 1e-12);
    // Half a diameter apart: overlap (2/π)(acos ½ − ½ √¾) = 0.391002.
    assert!((one(0.5, 0.0) - (1.0 + (2.0_f64.sqrt() - 1.0) * 0.391_002)).abs() < 1e-6);
    assert!((one(1.0, 0.0) - 1.03).abs() < 1e-12 && (one(1.5, 0.0) - 1.015).abs() < 1e-12);
    assert_eq!((one(2.0, 0.0), one(3.0, 0.0), one(1.0, 0.2)), (1.0, 1.0, 1.0));
}

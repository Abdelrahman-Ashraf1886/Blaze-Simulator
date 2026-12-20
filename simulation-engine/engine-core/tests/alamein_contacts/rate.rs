//! Replay the P02 landing fixtures at four physics rates. Time columns are
//! ticks at the reported Hz. The benchmark evaluates accuracy separately so
//! that an out-of-envelope stock landing still appears in the report.
use super::*;

const CLEARANCE: f64 = 0.48;

#[test]
#[ignore = "P02 timestep sensitivity across 16 complete landings"]
fn landing_sweep() {
    for hz in [250, 500, 1000, 2000] {
        for case in ["box", "skid", "pads", "tilt"] {
            measure(case, hz);
        }
    }
}

// Reach 5° with zero pitch rate after 100 ms. At 250 Hz the two equal
// torque pulses span 12 ticks each with one coast tick in the middle.
// Angular displacement = acceleration × pulse width × start separation.
fn pitch(v: &Vehicle, tick: u64, hz: u64) -> BodyInput {
    let duration = hz / 10;
    let width = duration / 2;
    let spacing = duration - width;
    let mut load = BodyInput::default();
    if tick <= width || (tick > spacing && tick <= duration) {
        let seconds = |n: u64| n as f64 / hz as f64;
        let alpha = 5_f64.to_radians() / (seconds(width) * seconds(spacing));
        load.torque_body_nm.y = v.totals.inertia[1] * if tick <= width { alpha } else { -alpha };
    }
    load
}

fn measure(case: &str, hz: u64) {
    let v = match case {
        "box" => vehicle(vec![brick("box", 1., [0.; 3], [0.05, 0.05, 0.02])]),
        "skid" => supported_vehicle(1),
        _ => supported_vehicle(4),
    };
    let env = Environment {
        ground: Some(Surface {
            friction: 0.5,
            restitution: 0.5,
        }),
        ..Default::default()
    };
    let dt = 1. / hz as f64;
    let config = SimConfig {
        dt_s: dt,
        ..Default::default()
    };
    let offset = if case == "box" { 0.02 } else { 0.1 };
    let mut sim =
        Simulation::with_environment(&v, config, &env, [0., 0., offset + CLEARANCE]).unwrap();
    let mut detector = LandDetector::new(LandDetectorParams::default()).unwrap();
    let mass = v.totals.mass_kg;
    let rest = sim.state().com_m[2] - CLEARANCE;
    let mut rows = Vec::new();
    let mut incident = None;
    let mut landed_at = None;
    let mut last_unsettled = 0;
    let (mut moving, mut airborne, mut tail, mut rebounds) = (0, 0, 0, 0);
    let (mut separated, mut rising, mut past_apex) = (false, false, false);
    let (mut peak, mut apex, mut penetration) = (0_f64, 0_f64, 0_f64);
    let (mut peak_tilt, mut tilt) = (0_f64, 0_f64);
    for tick in 1..=5 * hz / 2 {
        let before = sim.state();
        let previous = Vector::from_array(before.linear_velocity_mps);
        let before_energy = sim.kinetic_energy() + mass * G * (before.com_m[2] - rest);
        let hash = sim.state_hash();
        let input = if case == "tilt" {
            pitch(&v, tick, hz)
        } else {
            BodyInput::default()
        };
        sim.step_with_contact_impulses(&input, &mut rows);
        let s = sim.state();
        let velocity = Vector::from_array(s.linear_velocity_mps);
        let spin = Vector::from_array(s.angular_velocity_radps).length();
        let [x, y, z, w] = s.quaternion;
        let up = Rotation::from_xyzw(x, y, z, w).inverse() * Vector::Z;
        tilt = up.z.clamp(-1., 1.).acos().to_degrees();
        peak_tilt = peak_tilt.max(tilt);
        let gap = continuous::support_gap(&v, s.position_m[2], up);
        penetration = penetration.max(-gap);
        let height = s.com_m[2] - rest;
        let energy = sim.kinetic_energy() + mass * G * height;
        let normal = rows.iter().map(|r| r.impulse_ns).sum::<f64>();
        assert!(energy.is_finite() && spin.is_finite() && tilt.is_finite());
        assert!((normal - mass * (velocity.z - previous.z + G * dt)).abs() < 1e-8);
        if tick == hz / 10 {
            let target = if case == "tilt" { 5. } else { 0. };
            assert!(spin < 1e-8 && (tilt - target).abs() < 1e-4);
        }
        if normal > 0. {
            incident.get_or_insert((tick, before_energy, before.com_m, hash));
            separated = false;
        }
        if incident.is_some() {
            peak = peak.max(energy);
            if gap > 0.001 && !separated && normal == 0. {
                rebounds += 1;
                separated = true;
            }
            rising |= velocity.z > 0.;
            if rising && !past_apex {
                apex = apex.max(height);
                past_apex = velocity.z <= 0.;
            }
        }
        let landed = detect_landing(&mut detector, tick, previous, &sim);
        let still = velocity.length() < 1e-3 && spin < 1e-3;
        let supported = gap <= 0.0001 && sim.touching_ground();
        if !still || !supported {
            last_unsettled = tick;
        }
        if landed {
            landed_at.get_or_insert(tick);
            moving += u32::from(!still);
            airborne += u32::from(!supported);
        }
        if tick > 2 * hz && !(still && supported && landed) {
            tail += 1;
        }
    }
    let (hit, energy, origin, hash) = incident.unwrap();
    let [x, y, _] = sim.state().com_m;
    let drift = (x - origin[0]).hypot(y - origin[1]);
    let ratio = peak / energy;
    let landed_tick = landed_at.unwrap_or(0);
    let rest_tick = last_unsettled + 1;
    assert!(energy > 0. && ratio.is_finite() && drift.is_finite());
    assert!(hit > hz / 10 && (hit as f64) * dt < 0.35);
    assert_eq!(sim.contacts().1, 0);
    println!(
        "P02_RATE,{case},{hz},{hit},{apex},{ratio},{penetration},{peak_tilt},{tilt},{landed_tick},{rest_tick},{moving},{airborne},{rebounds},{drift},{tail},{hash}"
    );
}

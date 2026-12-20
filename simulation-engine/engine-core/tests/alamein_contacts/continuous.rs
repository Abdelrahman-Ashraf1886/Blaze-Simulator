//! P02 full trajectories with no pose, velocity or contact history resets.
use super::*;

const CLEARANCE: f64 = 0.48;
const DT: f64 = 0.001;

// Unpowered after 100 ms. Apply equal and opposite torques about a principal
// axis to reach 5 degrees of pitch with zero angular speed before impact.
fn input(case: &str, tick: u64, v: &Vehicle) -> BodyInput {
    let mut load = BodyInput::default();
    match case {
        "slide" if tick <= 100 => load.force_body_n.x = v.totals.mass_kg * 3.0 / 0.1,
        "tilt" if tick <= 100 => {
            let alpha = 5_f64.to_radians() / 0.05_f64.powi(2);
            load.torque_body_nm.y = v.totals.inertia[1] * if tick <= 50 { alpha } else { -alpha };
        }
        _ => {}
    }
    load
}

// Evaluate the committed pose, including any overturned body contact.
// The boxes in these fixtures have their axes aligned with the body.
pub(super) fn support_gap(v: &Vehicle, z: f64, up: Vector) -> f64 {
    let mut gap = f64::INFINITY;
    for part in &v.definition.parts {
        let CollisionShape::Box { half_extents } = part.shape else {
            unreachable!()
        };
        let bottom = z + up.dot(Vector::from_array(part.pose.position))
            - up.abs().dot(Vector::from_array(half_extents));
        assert!(bottom.is_finite());
        gap = gap.min(bottom);
    }
    gap
}

#[test]
fn full_landing_matrix() {
    let trace = std::env::var_os("BLAZE_CONTACT_TRACE").is_some();
    let env = Environment {
        ground: Some(Surface {
            friction: 0.5,
            restitution: 0.5,
        }),
        ..Default::default()
    };
    assert_eq!(SimConfig::default().dt_s, DT);
    for case in ["box", "skid", "pads", "slide", "tilt"] {
        let v = match case {
            "box" => vehicle(vec![brick("box", 1., [0.; 3], [0.05, 0.05, 0.02])]),
            "skid" => supported_vehicle(1),
            _ => supported_vehicle(4),
        };
        let offset = if case == "box" { 0.02 } else { 0.1 };
        let mut sim = Simulation::with_environment(
            &v,
            SimConfig::default(),
            &env,
            [0., 0., offset + CLEARANCE],
        )
        .unwrap();
        let mut detector = LandDetector::new(LandDetectorParams::default()).unwrap();
        let mut rows = Vec::new();
        let mass = v.totals.mass_kg;
        let rest = sim.state().com_m[2] - CLEARANCE;
        let mut incident = None;
        let mut landed_at = None;
        let mut last_unsettled = 0;
        let (mut moving, mut airborne, mut rebounds) = (0, 0, 0);
        let (mut separated, mut rising, mut past_apex) = (false, false, false);
        let (mut peak, mut apex, mut penetration) = (0_f64, 0_f64, 0_f64);
        let (mut peak_tilt, mut tilt) = (0_f64, 0_f64);
        for tick in 1..=2500 {
            let before = sim.state();
            let previous = Vector::from_array(before.linear_velocity_mps);
            let before_energy = sim.kinetic_energy() + mass * G * (before.com_m[2] - rest);
            sim.step_with_contact_impulses(&input(case, tick, &v), &mut rows);
            let s = sim.state();
            let velocity = Vector::from_array(s.linear_velocity_mps);
            let spin = Vector::from_array(s.angular_velocity_radps).length();
            let lateral = velocity.x.hypot(velocity.y);
            let [x, y, z, w] = s.quaternion;
            let up = Rotation::from_xyzw(x, y, z, w).inverse() * Vector::Z;
            tilt = up.z.clamp(-1., 1.).acos().to_degrees();
            peak_tilt = peak_tilt.max(tilt);
            let gap = support_gap(&v, s.position_m[2], up);
            penetration = penetration.max(-gap);
            let height = s.com_m[2] - rest;
            let energy = sim.kinetic_energy() + mass * G * height;
            let normal = rows.iter().map(|r| r.impulse_ns).sum::<f64>();
            assert!(energy.is_finite() && spin.is_finite() && tilt.is_finite());
            assert!((normal - mass * (velocity.z - previous.z + G * DT)).abs() < 1e-8);
            if tick == 100 {
                let target = if case == "slide" { 3.0 } else { 0.0 };
                let angle = if case == "tilt" { 5.0 } else { 0.0 };
                assert!(
                    (lateral - target).abs() < 1e-8 && spin < 1e-8 && (tilt - angle).abs() < 1e-4
                );
            }
            if normal > 0. {
                if incident.is_none() && case == "tilt" {
                    // Positive pitch puts the two +X feet lowest.
                    assert!(rows
                        .iter()
                        .all(|r| matches!(r.part_id.as_str(), "pad0" | "pad2")));
                }
                incident.get_or_insert((tick, before_energy, before.com_m));
                separated = false;
            }
            if incident.is_some() {
                peak = peak.max(energy);
                // Count distinct flights that clear the floor by 1 mm
                // after contact. The first separation may follow multiple impulses.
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
            if trace {
                println!(
                    "P02_MOTION,{case},{tick},{height},{},{lateral},{spin},{tilt},{normal},{},{},{}",
                    velocity.z,
                    u8::from(landed),
                    u8::from(supported),
                    sim.state_hash()
                );
            }
            if tick > 2000 {
                assert!(
                    still && supported && landed,
                    "{case} did not settle at tick {tick}"
                );
            }
        }
        let (hit, energy, origin) = incident.unwrap();
        let [x, y, _] = sim.state().com_m;
        let drift = (x - origin[0]).hypot(y - origin[1]);
        let ratio = peak / energy;
        let landed_tick = landed_at.unwrap();
        let rest_tick = last_unsettled + 1;
        println!(
            "P02_LAND,{case},{hit},{apex},{ratio},{penetration},{peak_tilt},{tilt},{landed_tick},{rest_tick},{moving},{airborne},{rebounds},{drift}"
        );
        // Allow one integration step at impact speed plus 0.1 mm slop.
        let travel = (2. * G * CLEARANCE).sqrt() * DT;
        assert!(penetration < travel + 0.0001 && drift.is_finite());
        assert!(hit > 100 && hit < 350 && past_apex && rebounds > 0);
        assert!(energy > 0. && peak > 0. && peak <= energy + mass * G * travel);
        assert_eq!(airborne, 0);
        if matches!(case, "box" | "skid" | "pads") {
            assert!(apex <= 0.25 * CLEARANCE + travel);
            assert!(moving <= if case == "skid" { 194 } else { 0 });
        }
        assert_eq!(sim.contacts().1, 0);
    }
}

/// An inelastic drop should never use the bouncy solver path. Compare every
/// state with the stock build in landing_study.py, including the settling tail.
#[test]
fn inelastic_control() {
    let trace = std::env::var_os("BLAZE_CONTACT_TRACE").is_some();
    let env = Environment {
        ground: Some(Surface {
            friction: 0.5,
            restitution: 0.,
        }),
        ..Default::default()
    };
    let v = vehicle(vec![brick("box", 1., [0.; 3], [0.05, 0.05, 0.02])]);
    let mut sim =
        Simulation::with_environment(&v, SimConfig::default(), &env, [0., 0., 0.02 + CLEARANCE])
            .unwrap();
    for tick in 1..=1000 {
        sim.step(&BodyInput::default());
        if trace {
            println!("P02_ZERO,{tick},{}", sim.state_hash());
        }
        if tick > 800 {
            let s = sim.state();
            assert!(sim.touching_ground());
            let [x, y, z, w] = s.quaternion;
            let up = Rotation::from_xyzw(x, y, z, w).inverse() * Vector::Z;
            let gap = support_gap(&v, s.position_m[2], up);
            // Air gap and penetration are different one-sided checks.
            assert!(gap <= 0.0001 && -gap < (2. * G * CLEARANCE).sqrt() * DT + 0.0001);
            assert!(up.z > 0.999999);
            assert!(Vector::from_array(s.linear_velocity_mps).length() < 1e-3);
            assert!(Vector::from_array(s.angular_velocity_radps).length() < 1e-3);
        }
    }
}

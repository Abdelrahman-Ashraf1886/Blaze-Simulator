//! Order sensitivity at fixed inertia and identical four-pad geometry.
use super::*;
use engine_core::sim::SimState;
use rapier3d_f64::prelude::{ColliderSet, MassProperties, RigidBodySet};

const CLEARANCE: f64 = 0.48;
const DT: f64 = 0.001;

fn mass_properties(v: &Vehicle) -> MassProperties {
    let mut bodies = RigidBodySet::new();
    let handle = v.build_body(&mut bodies, &mut ColliderSet::new());
    bodies[handle].mass_properties().local_mprops
}

#[test]
#[ignore = "P02 order sensitivity study over 24 full landings"]
fn all_orders() {
    let base = supported_vehicle(4);
    let expected = mass_properties(&base);
    let mut incoming = None;
    let mut count = 0;
    for a in 0..4 {
        for b in 0..4 {
            for c in 0..4 {
                if a == b || b == c || a == c {
                    continue;
                }
                let d = 6 - a - b - c;
                let order = [a, b, c, d];
                let mut def = base.definition.clone();
                // Vehicle::build_body sorts by mass then ID. Renaming pads also
                // changes Rapier's inertia summation. Permute only the four
                // identical collision proxies across fixed mass slots. This is
                // one rigid body throughout, never a detached part simulation.
                for (slot, idx) in order.iter().enumerate() {
                    def.parts[1 + slot].pose = base.definition.parts[1 + idx].pose.clone();
                }
                let v = Vehicle::from_definition(def).unwrap();
                assert_eq!(v.totals, base.totals);
                assert_eq!(mass_properties(&v), expected, "{order:?}");
                drop_on_pads(&v, &format!("{a}{b}{c}{d}"), &mut incoming);
                count += 1;
            }
        }
    }
    assert_eq!(count, 24);
}

fn drop_on_pads(v: &Vehicle, order: &str, incoming: &mut Option<SimState>) {
    let env = Environment {
        ground: Some(Surface {
            friction: 0.5,
            restitution: 0.5,
        }),
        ..Default::default()
    };
    let mut sim =
        Simulation::with_environment(v, SimConfig::default(), &env, [0., 0., 0.1 + CLEARANCE])
            .unwrap();
    assert_eq!(sim.config().dt_s, DT);
    let mut detector = LandDetector::new(LandDetectorParams::default()).unwrap();
    let mut rows = Vec::new();
    let rest = sim.state().com_m[2] - CLEARANCE;
    let weight = v.totals.mass_kg * G;
    let mut incident = None;
    let mut landed_at = None;
    let mut last_unsettled = 0;
    let mut tail_fail_ticks = 0;
    let (mut moving, mut airborne) = (0, 0);
    let mut descending = false;
    let (mut peak, mut apex, mut penetration) = (0_f64, 0_f64, 0_f64);
    let (mut peak_tilt, mut tilt) = (0_f64, 0_f64);
    for tick in 1..=2500 {
        let before = sim.state();
        let previous = Vector::from_array(before.linear_velocity_mps);
        let before_energy = sim.kinetic_energy() + weight * (before.com_m[2] - rest);
        let before_hash = sim.state_hash();
        sim.step_with_contact_impulses(&BodyInput::default(), &mut rows);
        let s = sim.state();
        let velocity = Vector::from_array(s.linear_velocity_mps);
        let spin = Vector::from_array(s.angular_velocity_radps).length();
        let [x, y, z, w] = s.quaternion;
        let up = Rotation::from_xyzw(x, y, z, w).inverse() * Vector::Z;
        let gap = continuous::support_gap(v, s.position_m[2], up);
        penetration = penetration.max(-gap);
        tilt = up.z.clamp(-1., 1.).acos().to_degrees();
        peak_tilt = peak_tilt.max(tilt);
        let height = s.com_m[2] - rest;
        let energy = sim.kinetic_energy() + weight * height;
        assert!(energy.is_finite() && spin.is_finite() && tilt.is_finite());
        if incident.is_none() && !rows.is_empty() {
            assert_eq!(*incoming.get_or_insert(before), before, "{order}");
            assert!(previous.z < -3. && velocity.z > 0., "{order}");
            incident = Some((tick, before_energy, before.com_m, before_hash));
        }
        if incident.is_some() {
            peak = peak.max(energy);
            if !descending {
                apex = apex.max(height);
                descending = velocity.z <= 0.;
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
        // Report the full final-500-ms gate even for failing stock orders.
        // The experiment driver enforces this gate on the candidate.
        if tick > 2000 && !(still && supported && landed) {
            tail_fail_ticks += 1;
        }
    }
    let (hit, energy, origin, hash) = incident.unwrap();
    let [x, y, _] = sim.state().com_m;
    let (dx, dy) = (x - origin[0], y - origin[1]);
    let drift = dx.hypot(dy);
    let ratio = peak / energy;
    let landed_tick = landed_at.unwrap_or(0); // Zero if the detector never declared landing.
    let rest_tick = last_unsettled + 1;
    println!(
        "P02_ORDER,{order},{hit},{apex},{ratio},{penetration},{peak_tilt},{tilt},{landed_tick},{rest_tick},{moving},{airborne},{dx},{dy},{drift},{hash},{tail_fail_ticks}"
    );
    let travel = (2. * G * CLEARANCE).sqrt() * DT;
    assert_eq!(hit, 313);
    assert!(penetration < travel + 0.0001 && drift.is_finite());
    assert!(descending && apex > 0.);
    assert!(energy > 0. && peak > 0. && peak <= energy + weight * travel);
    assert_eq!(sim.contacts().1, 0);
}

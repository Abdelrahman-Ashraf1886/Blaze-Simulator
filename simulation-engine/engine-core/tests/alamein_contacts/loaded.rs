//! P02 loaded gear. The unpowered assembly carries a rigid, offset payload.
//! All dimensions and surface coefficients here are synthetic SI fixtures.
use super::*;
use rapier3d_f64::{
    math::Pose,
    parry::{query, shape::Cuboid},
};

const CLEARANCE: f64 = 0.1;
const DT: f64 = 0.001;

#[test]
fn loaded_landings() {
    let mut parts = supported_vehicle(4).definition.parts;
    // 280 g fixed on top of the 1.12 kg assembly. It shifts the centre of
    // mass 12 mm along X and -6 mm along Y and introduces products of inertia.
    parts.push(brick(
        "payload",
        0.28,
        [0.06, -0.03, 0.05],
        [0.04, 0.03, 0.02],
    ));
    let vehicle = vehicle(parts);
    let [x, y, z] = vehicle.totals.com;
    assert!((vehicle.totals.mass_kg - 1.4).abs() < 1e-12);
    assert!((x - 0.012).abs() < 1e-12 && (y + 0.006).abs() < 1e-12);
    assert!((z - (0.28 * 0.05 - 0.12 * 0.065) / 1.4).abs() < 1e-12);
    let turf = Surface {
        friction: 0.9,
        restitution: 0.,
    };
    for (name, surface, slope) in [
        ("tile", TILE, 0.),
        ("turf", turf, 0.),
        ("ramp", TILE, 5.),
        ("stair", TILE, 0.),
    ] {
        loaded_drop(&vehicle, name, surface, slope);
    }
}

fn loaded_drop(v: &Vehicle, name: &str, surface: Surface, slope: f64) {
    // Same finite surfaces and release clearances as landing_on_campus_surfaces.
    let stair = name == "stair";
    let angle = slope.to_radians();
    let rotation = Rotation::from_rotation_y(angle);
    let half = Vector::new(if stair { 0.15 } else { 1. }, 1., 0.075);
    let top = Vector::new(if stair { 0.06 } else { 0. }, 0., 0.15);
    let deck = Pose::from_parts(top - rotation * (Vector::Z * half.z), rotation);
    let slab = Cuboid::new(half);
    let env = Environment {
        ground: Some(TILE),
        obstacles: vec![Obstacle {
            id: name.into(),
            shape: ObstacleShape::Box {
                half_extents: half.to_array(),
            },
            center: deck.translation.to_array(),
            quaternion: rotation.to_array(),
            surface,
        }],
        ..Default::default()
    };
    let target = format!("obstacle:{name}");
    let start = top.z + 0.1 + CLEARANCE + 0.109 * angle.tan();
    let mut sim =
        Simulation::with_environment(v, SimConfig::default(), &env, [0., 0., start]).unwrap();
    assert_eq!(sim.config().dt_s, DT);
    let mass = v.totals.mass_kg;
    let weight = mass * G;
    let initial = weight * sim.state().com_m[2];
    let mut detector = LandDetector::new(LandDetectorParams::default()).unwrap();
    let mut rows = Vec::new();
    let (mut hit, mut landed_at) = (None, None);
    let (mut moving, mut airborne, mut last_unsettled) = (0, 0, 0);
    let (mut penetration, mut rise, mut peak_tilt, mut tilt) = (0_f64, 0_f64, 0_f64, 0_f64);
    let (mut peak_impulse, mut tail_load) = (0_f64, [0_f64; 4]);
    let mut seen = [false; 4];
    let pads = &v.definition.parts[1..5];

    for tick in 1..=2000 {
        let before = sim.state();
        sim.step_with_contact_impulses(&BodyInput::default(), &mut rows);
        let s = sim.state();
        let [x, y, z, w] = s.quaternion;
        let attitude = Rotation::from_xyzw(x, y, z, w);
        tilt = (attitude * Vector::Z).z.clamp(-1., 1.).acos().to_degrees();
        peak_tilt = peak_tilt.max(tilt);
        let energy = weight * s.com_m[2] + sim.kinetic_energy();
        assert!(energy.is_finite() && tilt.is_finite());
        rise = rise.max(energy - initial);

        let mut impulse = 0.;
        for row in &rows {
            assert_eq!(row.with, target);
            let i = pads
                .iter()
                .position(|pad| pad.part_id == row.part_id)
                .unwrap_or_else(|| panic!("{name} unexpected strike: {row:?}"));
            assert_eq!(row.start_s, before.time_s);
            assert!(row.impulse_ns.is_finite() && row.impulse_ns > 0.);
            assert!(row.point_m.iter().all(|v| v.is_finite()) && row.separation_m.is_finite());
            // The separating axis may follow the moving pad face.
            // Verify a supporting unit normal and project onto the deck normal.
            let normal = Vector::from_array(row.normal_world);
            let alignment = normal.dot(rotation * Vector::Z);
            assert!(
                (normal.length() - 1.).abs() < 1e-9 && alignment > 0.9,
                "{tick} {row:?}"
            );
            hit.get_or_insert(tick);
            impulse += row.impulse_ns;
            if tick > 1500 {
                tail_load[i] += row.impulse_ns * alignment;
            }
            if !seen[i] {
                seen[i] = true;
                let [px, py, pz] = row.point_m;
                let [nx, ny, nz] = row.normal_world;
                println!(
                    "P02_GEAR,{name},{},{target},{tick},{px},{py},{pz},{nx},{ny},{nz},{},{}",
                    row.part_id, row.separation_m, row.impulse_ns
                );
            }
        }
        peak_impulse = peak_impulse.max(impulse);
        // Sample the committed pose, independent of speculative impulses.
        // The finite slab accounts for both the ramp and the overhanging feet.
        let origin = Vector::from_array(s.position_m);
        let mut supports = 0;
        for pad in pads {
            let CollisionShape::Box { half_extents } = pad.shape else {
                unreachable!()
            };
            let shape = Cuboid::new(Vector::from_array(half_extents));
            let centre = origin + attitude * Vector::from_array(pad.pose.position);
            let pose = Pose::from_parts(centre, attitude);
            if let Some(contact) = query::contact(&deck, &slab, &pose, &shape, 0.0005).unwrap() {
                supports += 1;
                assert!(contact.dist.is_finite());
                penetration = penetration.max(-contact.dist);
            }
        }
        let landed = detect_landing(
            &mut detector,
            tick,
            Vector::from_array(before.linear_velocity_mps),
            &sim,
        );
        let still = Vector::from_array(s.linear_velocity_mps).length() < 1e-3
            && Vector::from_array(s.angular_velocity_radps).length() < 1e-3;
        if !still || supports == 0 {
            last_unsettled = tick;
        }
        if landed {
            assert!(impulse > 0., "{name} unloaded landing at tick {tick}");
            landed_at.get_or_insert(tick);
            moving += u32::from(!still);
            airborne += u32::from(supports == 0);
        }
        if tick > 1500 {
            assert!(
                landed && still && supports == 4,
                "{name} tick {tick}, landed={landed}, still={still}, supports={supports}"
            );
        }
    }
    // Each pad carries positive load. The sum over the final half-second
    // balances the component of weight normal to the inclined deck.
    let loaded = tail_load.iter().filter(|&&j| j > 0.).count();
    let ratio = tail_load.iter().sum::<f64>() / (weight * angle.cos() * DT * 500.);
    let [x, y, z] = v.totals.com;
    let (hit, landed_at, rest) = (hit.unwrap(), landed_at.unwrap(), last_unsettled + 1);
    println!("P02_LOADED,{name},{mass},{x},{y},{z},{hit},{landed_at},{rest},{penetration},{peak_tilt},{tilt},{rise},{moving},{airborne},{loaded},{peak_impulse},{ratio}");
    // Plane arrival from rest. The solver can act within one step of impact.
    assert!((hit as f64 * DT - (2. * CLEARANCE / G).sqrt()).abs() <= DT);
    assert!(hit < landed_at && rest <= landed_at);
    assert_eq!((moving, airborne, loaded), (0, 0, 4));
    assert!((ratio - 1.).abs() < 0.01);
    let travel = (2. * G * CLEARANCE).sqrt() * DT;
    assert!(penetration < travel + 0.0001 && rise <= weight * travel);
    assert!((tilt - slope).abs() < 0.1 && peak_tilt < 90.);
    let (events, lost) = sim.contacts();
    assert_eq!(lost, 0);
    assert!(events
        .iter()
        .all(|e| e.with == target && pads.iter().any(|p| p.part_id == e.part_id)));
    assert!(pads.iter().all(|p| events
        .iter()
        .any(|e| e.part_id == p.part_id && e.impulse_ns > 0.)));
}

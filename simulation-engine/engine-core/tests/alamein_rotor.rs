//! T02.5: an unpowered rigid quad with four separate swept disks and feet.
//! Synthetic dimensions and coefficients isolate geometry and contact timing.
use engine_core::{
    environment::{Environment, Obstacle, ObstacleShape, Placed, Surface},
    rotor_contact::{ContactKind, ContactRoles},
    sim::{BodyInput, SimConfig, Simulation},
    vehicle::{recompute_totals, CollisionShape, PartBody, ShapePose, Vehicle, VehicleDefinition},
};
use rapier3d_f64::prelude::{PhysicsWorld, Pose, Rotation, Vector};

const ROTORS: [&str; 4] = ["r0", "r1", "r2", "r3"];
const GEAR: [&str; 4] = ["g0", "g1", "g2", "g3"];
const Q: [f64; 4] = [0., 0., 0., 1.];
const SURFACE: Surface = Surface {
    friction: 0.5,
    restitution: 0.,
};
const STEP: f64 = 0.001;

fn part(id: &str, mass: f64, com: [f64; 3], shape: CollisionShape) -> PartBody {
    let [ix, iy, iz] = match shape {
        CollisionShape::Box {
            half_extents: [a, b, c],
        } => [b * b + c * c, a * a + c * c, a * a + b * b].map(|n| mass * n / 3.),
        CollisionShape::Cylinder {
            radius: r,
            half_height: h,
        } => {
            let transverse = mass * (3. * r * r + 4. * h * h) / 12.;
            [transverse, transverse, mass * r * r / 2.]
        }
        _ => unreachable!(),
    };
    PartBody {
        part_id: id.into(),
        mass_kg: mass,
        com,
        inertia: [ix, iy, iz, 0., 0., 0.],
        pose: ShapePose {
            position: com,
            quaternion: Q,
        },
        shape,
    }
}

fn quad() -> Vehicle {
    let mut parts = vec![part(
        "frame",
        0.88,
        [0.; 3],
        CollisionShape::Box {
            half_extents: [0.075, 0.059, 0.03],
        },
    )];
    for (i, (x, y)) in [(1., 1.), (1., -1.), (-1., 1.), (-1., -1.)]
        .into_iter()
        .enumerate()
    {
        parts.push(part(
            ROTORS[i],
            0.01,
            [x * 0.105, y * 0.12, 0.04],
            CollisionShape::Cylinder {
                radius: 0.085,
                half_height: 0.002,
            },
        ));
        parts.push(part(
            GEAR[i],
            0.02,
            [x * 0.048, y * 0.045, -0.043],
            CollisionShape::Box {
                half_extents: [0.01, 0.01, 0.013],
            },
        ));
    }
    let totals = recompute_totals(&parts);
    Vehicle::from_definition(VehicleDefinition {
        version: 1,
        parts,
        motors: vec![],
        total_mass_kg: totals.mass_kg,
        com: totals.com,
        inertia: totals.inertia,
        missing_mass: vec![],
    })
    .unwrap()
}

fn slab(id: &str, center: [f64; 3], half_extents: [f64; 3]) -> Obstacle {
    Obstacle {
        id: id.into(),
        center,
        quaternion: Q,
        shape: ObstacleShape::Box { half_extents },
        surface: SURFACE,
    }
}

fn scene(case: &str) -> Environment {
    let mut env = Environment::default();
    match case {
        "clear" | "rotor" => {
            env.obstacles = vec![
                slab("left", [0.4, 0.6, 1.], [0.001, 0.3, 0.25]),
                slab("right", [0.4, -0.6, 1.], [0.001, 0.3, 0.25]),
            ]
        }
        "wall" => env.obstacles = vec![slab("wall", [0.4, 0., 1.], [0.001, 0.6, 0.25])],
        "body" => env.obstacles = vec![slab("bar", [0.4, 0., 1.], [0.001, 0.6, 0.01])],
        "gear" => env.ground = Some(SURFACE),
        // Two narrow ledges clear the frame and feet, but meet all four disks.
        "sweep" => {
            env.obstacles = vec![
                slab("front", [0.105, 0., 0.8035], [0.015, 0.22, 0.001]),
                slab("rear", [-0.105, 0., 0.8035], [0.015, 0.22, 0.001]),
            ]
        }
        _ => unreachable!(),
    }
    env
}

#[test]
fn explicit_roles() {
    let v = quad();
    let roles = ContactRoles::new(&v, &ROTORS, &GEAR).unwrap();
    assert!(ContactRoles::new(&v, &ROTORS, &["r0"]).is_err());
    assert!(ContactRoles::new(&v, &["unknown"], &GEAR).is_err());
    assert_eq!(roles.classify("unknown", "ground"), None);
    assert_eq!(
        roles.classify("g1", "obstacle:wall"),
        Some(ContactKind::GearObstacle)
    );
}

fn run(case: &str, speed: f64) {
    let v = quad();
    let roles = ContactRoles::new(&v, &ROTORS, &GEAR).unwrap();
    let env = scene(case);
    let vertical = matches!(case, "gear" | "sweep");
    // 410 mm rotor span through a 600 mm opening. A 140 mm offset
    // overlaps the left jamb by 45 mm while the fuselage clears by 101 mm.
    let origin = [
        0.,
        if case == "rotor" { 0.14 } else { 0. },
        if case == "gear" { 0.36 } else { 1. },
    ];
    let config = SimConfig {
        dt_s: STEP,
        gravity_mps2: 0.,
    };
    let mut sim = Simulation::with_environment(&v, config, &env, origin).unwrap();
    sim.enable_ccd();
    // Reuse the engine's geometric overlap query on a second set of shapes.
    // Sample committed poses separately from speculative pre-step distances.
    let mut geometry = PhysicsWorld::new();
    let handle = v.build_body(&mut geometry.bodies, &mut geometry.colliders);
    let placed = Placed::insert(
        &env,
        &mut geometry,
        handle,
        v.definition
            .parts
            .iter()
            .map(|p| p.part_id.clone())
            .collect(),
    );
    let direction = if vertical { -Vector::Z } else { Vector::X };
    let push = BodyInput {
        force_body_n: direction * (v.totals.mass_kg * speed / 0.01),
        ..Default::default()
    };
    for _ in 0..10 {
        sim.step(&push);
    }
    assert!(
        (Vector::from_array(sim.state().linear_velocity_mps) - direction * speed).length() < 1e-9
    );
    let mut rows = Vec::new();
    let mut hits = Vec::new();
    let mut peak = 0_f64;
    for _ in 0..(700. / speed) as u64 {
        sim.step_with_contact_impulses(&BodyInput::default(), &mut rows);
        let s = sim.state();
        let [x, y, z, w] = s.quaternion;
        geometry.bodies[handle].set_position(
            Pose::from_parts(
                Vector::from_array(s.position_m),
                Rotation::from_xyzw(x, y, z, w),
            ),
            true,
        );
        geometry
            .bodies
            .propagate_modified_body_positions_to_colliders(&mut geometry.colliders);
        for (_, _, depth) in placed.initial_penetrations(&geometry, handle, None, 0.) {
            peak = peak.max(depth);
        }
        hits.extend(rows.drain(..).map(|r| (s.steps, r)));
        if !sim.contacts().0.is_empty() && !hits.is_empty() {
            break;
        }
    }
    let (events, lost) = sim.contacts();
    let [x, _, z] = sim.state().position_m;
    assert_eq!(lost, 0);
    let first = hits.first().map_or(0, |(tick, _)| *tick);
    println!(
        "P02_ROTOR,{case},{speed},{first},{},{},{peak},{x},{z}",
        events.len(),
        hits.len()
    );
    if case == "clear" {
        assert!(events.is_empty() && hits.is_empty() && peak == 0. && x > 0.65);
        return;
    }
    let (kind, object) = match case {
        "wall" => (ContactKind::RotorEnvelope, "obstacle:wall"),
        "body" => (ContactKind::Airframe, "obstacle:bar"),
        "rotor" => (ContactKind::RotorEnvelope, "obstacle:left"),
        "gear" => (ContactKind::GearGround, "ground"),
        "sweep" => (ContactKind::RotorEnvelope, "obstacle:front"),
        _ => unreachable!(),
    };
    assert!(!events.is_empty() && !hits.is_empty(), "{case} at {speed}");
    assert!(peak < speed * STEP + 0.0001);
    match case {
        "gear" => assert!(z > 0.),
        "sweep" => assert!(z + 0.04 > 0.8035),
        _ => assert!(x < 0.4),
    }
    let expected = |part: &str| {
        if case == "sweep" && matches!(part, "r2" | "r3") {
            "obstacle:rear"
        } else {
            object
        }
    };
    for event in &events {
        assert_eq!(event.with, expected(&event.part_id));
        assert!(hits
            .iter()
            .any(|(_, r)| r.part_id == event.part_id && r.with == event.with));
        assert_eq!(roles.classify(&event.part_id, &event.with), Some(kind));
    }
    for (tick, r) in hits {
        assert_eq!(r.with, expected(&r.part_id));
        assert_eq!(roles.classify(&r.part_id, &r.with), Some(kind));
        if case == "rotor" {
            assert_eq!(r.part_id, "r0");
        }
        let [px, py, pz] = r.point_m;
        let [nx, ny, nz] = r.normal_world;
        let depth = (-r.separation_m).max(0.);
        assert!(r.impulse_ns > 0. && r.impulse_ns.is_finite() && r.separation_m.is_finite());
        assert!(r.point_m.iter().all(|p| p.is_finite()));
        let normal = Vector::from_array(r.normal_world);
        assert!((normal.length() - 1.).abs() < 1e-9 && normal.dot(direction) < 0.);
        assert!((r.start_s - (tick - 1) as f64 * STEP).abs() < 1e-12);
        // Estimate the static witness from the solver midpoint. On the curved
        // disk/jamb edge, frozen anchors can shift along the tangent. Check
        // that corner to half a wall thickness and flat faces to solver slop.
        let witness = Vector::from_array(r.point_m) - 0.5 * r.separation_m * normal;
        let error = match case {
            "gear" => witness.z.abs(),
            "sweep" => (witness.z - 0.8045).abs(),
            "rotor" => (witness.x - 0.399).abs().max((witness.y - 0.3).abs()),
            _ => (witness.x - 0.399).abs(),
        };
        let tolerance = if case == "rotor" {
            0.001
        } else {
            engine_core::sim::ALLOWED_LINEAR_ERROR_M
        };
        assert!(error <= tolerance, "{case} witness {witness:?}");
        println!("P02_HIT,{case},{speed},{tick},{kind:?},{},{},{px},{py},{pz},{nx},{ny},{nz},{},{},{depth}",r.part_id,r.with,r.impulse_ns,r.separation_m);
    }
}

#[test]
fn rotor_clearance() {
    for speed in [1., 5., 10.] {
        for case in ["clear", "wall", "body", "rotor", "gear"] {
            run(case, speed);
        }
    }
    run("sweep", 10.);
}

// Step across a 30 mm initial air gap, a 2 mm ledge and a 4 mm disk in
// 4 ms. The gap exceeds Rapier's predictive margin. Disable the *global*
// CCD switch for the discrete control, including automatic static CCD.
#[test]
fn ccd_thin_ledge() {
    let vehicle = quad();
    for substeps in [0, 1] {
        let mut world = PhysicsWorld::new();
        world.gravity = Vector::ZERO;
        world.integration_parameters.dt = 0.004;
        world.integration_parameters.normalized_allowed_linear_error =
            engine_core::sim::ALLOWED_LINEAR_ERROR_M;
        world.integration_parameters.contact_recycling = false;
        world.integration_parameters.max_ccd_substeps = substeps;
        assert!(world.integration_parameters.prediction_distance() < 0.03);
        let handle = vehicle.build_body(&mut world.bodies, &mut world.colliders);
        let body = &mut world.bodies[handle];
        body.enable_ccd(true);
        body.set_translation(Vector::Z * 0.7965, true);
        body.set_linvel(-Vector::Z * 10., true);
        let _placed = Placed::insert(
            &scene("sweep"),
            &mut world,
            handle,
            vehicle
                .definition
                .parts
                .iter()
                .map(|p| p.part_id.clone())
                .collect(),
        );
        world.step();
        let z = world.bodies[handle].translation().z;
        world.step();
        let vz = world.bodies[handle].linvel().z;
        println!("P02_CCD,{substeps},{z},{vz}");
        if substeps == 0 {
            assert!((z - 0.7565).abs() < 1e-10 && (vz + 10.).abs() < 1e-10);
        } else {
            assert!((z - 0.7665).abs() <= 0.0001 && vz > -9.);
        }
    }
}

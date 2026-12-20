//! Isolate the effect of a bouncing neighbour in Rapier's four-wide solver.
//! Insertion slots are not necessarily SIMD lane numbers. The isolated
//! dependency study separately checks actual mixed-batch execution.
use engine_core::sim::ALLOWED_LINEAR_ERROR_M;
use rapier3d_f64::prelude::*;

const BOXES: usize = 4;
const TICKS: usize = 20;
const HALF_HEIGHT: f64 = 0.02;

#[derive(Copy, Clone)]
struct Sample {
    position: Vector,
    rotation: Rotation,
    velocity: Vector,
    spin: Vector,
}

fn run(slot: usize, restitution: f64, fresh: bool) -> Vec<[Sample; BOXES]> {
    let mut world = PhysicsWorld::new();
    world.gravity = -Vector::Z * super::G;
    world.integration_parameters.dt = 0.001;
    world.integration_parameters.normalized_allowed_linear_error = ALLOWED_LINEAR_ERROR_M;
    world.integration_parameters.contact_recycling = false;
    let (_, floor) = world.insert(
        RigidBodyBuilder::fixed().translation(-Vector::Z * 0.1),
        ColliderBuilder::cuboid(2., 2., 0.1).friction(0.5),
    );
    let boxes: [_; BOXES] = std::array::from_fn(|i| {
        let z = if fresh {
            HALF_HEIGHT + 0.0001
        } else if i == slot {
            0.1
        } else {
            HALF_HEIGHT
        };
        world.insert(
            RigidBodyBuilder::dynamic()
                .can_sleep(false)
                .translation(Vector::new(i as f64 * 0.5 - 0.75, 0., z)),
            ColliderBuilder::cuboid(0.05, 0.05, HALF_HEIGHT)
                .mass(1.)
                .friction(0.5)
                .restitution(if i == slot { restitution } else { 0. })
                .restitution_combine_rule(CoefficientCombineRule::Max),
        )
    });
    let slider = boxes[(slot + 1) % BOXES].0;
    if fresh {
        // Four new manifolds together. Inelastic neighbours have a range
        // of slip speeds, including one above the nominal mu * 3 m/s.
        for (offset, vx) in [0., 3., 1.5, 0.25].into_iter().enumerate() {
            let body = boxes[(slot + offset) % BOXES].0;
            world.bodies[body].set_linvel(Vector::new(vx, 0., -3.), true);
        }
    } else {
        for _ in 0..16 {
            world.step();
        }
        for (i, &(body, collider)) in boxes.iter().enumerate() {
            if i != slot {
                assert!(
                    world
                        .contact_pair(floor, collider)
                        .unwrap()
                        .total_impulse_magnitude()
                        > 0.
                );
                assert!(world.bodies[body].linvel().length() < 1e-3);
            }
        }

        // A new contact is necessary to trigger restitution. The other three
        // keep their histories, including one sliding and two resting bodies.
        let subject = &mut world.bodies[boxes[slot].0];
        let mut position = subject.translation();
        position.z = HALF_HEIGHT + 0.0001;
        subject.set_translation(position, true);
        subject.set_linvel(-Vector::Z * 3., true);
        world.bodies[slider].set_linvel(Vector::X * 0.25, true);
    }

    let mut samples = Vec::with_capacity(TICKS);
    for tick in 0..TICKS {
        world.step();
        if tick == 0 {
            // Confirm four simultaneous loaded manifolds of equal size.
            for (_, collider) in boxes {
                let pair = world.contact_pair(floor, collider).unwrap();
                assert!(pair.total_impulse_magnitude() > 0.);
                let patches = pair.solver_manifolds();
                assert_eq!(patches.len(), 1);
                assert_eq!(patches[0].data.num_active_contacts(), 4);
            }
            assert!(world.bodies[slider].linvel().x > 0.2);
        }
        samples.push(boxes.map(|(body, _)| {
            let b = &world.bodies[body];
            Sample {
                position: b.translation(),
                rotation: *b.rotation(),
                velocity: b.linvel(),
                spin: b.angvel(),
            }
        }));
    }
    samples
}

#[test]
fn mixed_batches() {
    for (scenario, fresh) in [("settled", false), ("fresh", true)] {
        for slot in 0..BOXES {
            let control = run(slot, 0., fresh);
            let bounce = run(slot, 0.5, fresh);
            let inelastic_vz = control[0][slot].velocity.z;
            let bounce_vz = bounce[0][slot].velocity.z;
            assert!(inelastic_vz.abs() < 0.1 && bounce_vz > 0.5);
            let (mut distance, mut speed, mut spin) = (0_f64, 0_f64, 0_f64);
            let mut count = 0;
            for (before, after) in control.iter().zip(&bounce) {
                for i in 0..BOXES {
                    if i == slot {
                        continue;
                    }
                    let (a, b) = (before[i], after[i]);
                    assert_eq!(a.position, b.position);
                    assert_eq!(a.rotation, b.rotation);
                    assert_eq!(a.velocity, b.velocity);
                    assert_eq!(a.spin, b.spin);
                    distance = distance.max((a.position - b.position).length());
                    speed = speed.max((a.velocity - b.velocity).length());
                    spin = spin.max((a.spin - b.spin).length());
                    count += 1;
                }
            }
            println!("P02_MIXED,{scenario},{slot},{count},{distance},{speed},{spin},{inelastic_vz},{bounce_vz}");
            assert_eq!(count, TICKS * (BOXES - 1));
            assert_eq!((distance, speed, spin), (0., 0., 0.));
        }
    }
}

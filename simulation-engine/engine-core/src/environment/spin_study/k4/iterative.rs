//! Test-only first-impact study for the symmetric K4 box. No engine settings
//! or dependency sources are modified. See documentation/alamein/k4-sweep.md.
use super::*;

const PASSES: [usize; 6] = [1, 2, 4, 8, 16, 32];

#[derive(Clone, Copy)]
struct Solution {
    velocity: Vector,
    spin: Vector,
    impulses: [f64; 4],
}

// Repeat the normal restitution rows with an optional patch friction update.
// Use the incoming target throughout,
// not a new bounce target on each pass. The final substep accumulator (not the
// total normal impulse across substeps) is what Rapier projects onto [0,+∞).
fn solve(hit: &Impact, inertia: Vector, e: f64, passes: usize, coupled: bool) -> Solution {
    assert_eq!(hit.points.len(), 4);
    assert!((1..=32).contains(&passes));
    let mut s = Solution {
        velocity: hit.outgoing,
        spin: hit.outgoing_spin,
        impulses: std::array::from_fn(|i| hit.points[i].last_impulse),
    };
    if e == 0.0 {
        return s;
    }
    for _ in 0..passes {
        for (row, lambda) in hit.points.iter().zip(&mut s.impulses) {
            let t = row.torque;
            let target = -e * (hit.incoming.z + t.dot(hit.incoming_spin));
            if !row.new || row.impulse <= 0.0 || target <= 0.0 {
                continue;
            }
            let response = t / inertia;
            let error = s.velocity.z + t.dot(s.spin) - target;
            let next = (*lambda - error / (1.0 / MASS + t.dot(response))).max(0.0);
            let delta = next - *lambda;
            s.velocity.z += delta / MASS;
            s.spin += response * delta;
            *lambda = next;
        }
        if coupled {
            correct_slip(hit, inertia, &mut s);
        }
    }
    s
}

// Experimental aggregate friction row, restricted to this level square
// footprint. The four contact midpoints share a height and Ix == Iy, so
// the centre of the patch has a scalar tangent inverse effective mass.
// No horizontal external loads act here. Thus the tangential momentum
// change measures the total friction impulse already applied to the body.
fn correct_slip(hit: &Impact, inertia: Vector, s: &mut Solution) {
    let arm = -Vector::Z * (HALF.z + 0.5 * hit.points[0].dist);
    let slip = (s.velocity + s.spin.cross(arm)).with_z(0.0);
    let previous = MASS * (s.velocity - hit.incoming).with_z(0.0);
    let inverse_mass = 1.0 / MASS + arm.z * arm.z / inertia.x;
    let normal: f64 = hit
        .points
        .iter()
        .zip(s.impulses)
        .map(|(row, lambda)| row.impulse - row.last_impulse + lambda)
        .sum();
    let next = (previous - slip / inverse_mass).clamp_length_max(FRICTION * normal);
    let change = next - previous;
    s.velocity += change / MASS;
    s.spin += arm.cross(change) / inertia;
}

fn max_error(hit: &Impact, e: f64, vz: f64, spin: Vector) -> f64 {
    hit.points
        .iter()
        .map(|p| {
            let target = -e * (hit.incoming.z + p.torque.dot(hit.incoming_spin));
            (vz + p.torque.dot(spin) - target).abs()
        })
        .fold(0.0, f64::max)
}

struct Rise {
    apex: f64,
    tilt: f64,
    kinetic_ratio: f64,
    peak_mechanical_ratio: f64,
    lateral_speed: f64,
}

// Only replace the outgoing velocities at the first impact. Leave the
// integrated pose, contact cache and subsequent Rapier steps intact.
fn rise(
    h: f64,
    e: f64,
    params: IntegrationParameters,
    actual: &Impact,
    candidate: Option<Solution>,
) -> Rise {
    let (mut world, body) = world(4, h, e, 0.0, params);
    for _ in 1..actual.step {
        world.step();
    }
    let rb = &world.bodies[body];
    let incoming = rb.kinetic_energy();
    let incident = incoming + MASS * G * (rb.translation().z - HALF.z);
    world.step();
    let rb = &mut world.bodies[body];
    assert_eq!(rb.linvel(), actual.outgoing);
    assert_eq!(rb.angvel(), actual.outgoing_spin);
    assert_eq!(rb.translation().z, actual.z);
    if let Some(s) = candidate {
        rb.set_linvel(s.velocity, false);
        rb.set_angvel(s.spin, false);
    }
    assert!(rb.linvel().z > 0.0);
    assert_eq!(actual.incoming_spin, Vector::ZERO);
    let kinetic_ratio = rb.kinetic_energy() / incoming;
    let lateral_speed = rb.linvel().x.hypot(rb.linvel().y);
    let mut peak = 0.0_f64;
    let mut apex = f64::NEG_INFINITY;
    let mut tilt = 0.0;
    for _ in 0..=(2.0 * (2.0 * h / G).sqrt() / params.dt).ceil() as usize {
        let rb = &world.bodies[body];
        let height = rb.translation().z - HALF.z;
        // Match the existing K4 reference potential. This truncated peak
        // through the first turning step is a lower bound for a full drop.
        let energy = rb.kinetic_energy() + MASS * G * height;
        assert!(energy.is_finite());
        peak = peak.max(energy);
        if height > apex {
            apex = height;
            tilt = (*rb.rotation() * Vector::Z)
                .z
                .clamp(-1.0, 1.0)
                .acos()
                .to_degrees();
        }
        if rb.linvel().z <= 0.0 {
            return Rise {
                apex,
                tilt,
                kinetic_ratio,
                peak_mechanical_ratio: peak / incident,
                lateral_speed,
            };
        }
        world.step();
    }
    panic!("no first apex for h={h}, e={e}");
}

fn cost(hit: &Impact, inertia: Vector, e: f64, passes: usize, coupled: bool) {
    use std::{hint::black_box, time::Instant};
    const REPEATS: usize = 5000;
    let mut times = [0_u128; 7];
    for sample in &mut times {
        let start = Instant::now();
        for _ in 0..REPEATS {
            black_box(solve(
                black_box(hit),
                inertia,
                e,
                black_box(passes),
                coupled,
            ));
        }
        *sample = start.elapsed().as_nanos();
    }
    times.sort_unstable();
    println!(
        "P02_COST,{coupled},{passes},{:.2}",
        times[3] as f64 / REPEATS as f64
    );
}

#[test]
fn k4_iterative_matrix() {
    // Pick the reference from the build recipe, never from the outcome.
    let coupled_build = match option_env!("BLAZE_K4_COUPLED_PASSES") {
        None => false,
        Some("32") => true,
        Some(passes) => panic!("unqualified K4 sweep count: {passes}"),
    };
    let params = engine_parameters();
    let inertia = principal_inertia();
    for h in [0.120, 0.480, 1.920] {
        let (base, _) = measure(4, h, 0.0, 0.0, params);
        let unchanged = solve(&base, inertia, 0.0, 32, true);
        assert_eq!(unchanged.velocity, base.outgoing);
        assert_eq!(unchanged.spin, base.outgoing_spin);
        assert_eq!(base.incoming.with_z(0.0), Vector::ZERO);
        assert_eq!(inertia.x, inertia.y);
        assert!(base.points.iter().all(|p| p.dist == base.points[0].dist));
        for e in [0.2, 0.5, 0.8] {
            let (hit, reference_height) = measure(4, h, e, 0.0, params);
            assert_eq!(hit.step, base.step);
            assert_eq!(hit.z, base.z);
            assert_eq!(hit.incoming, base.incoming);
            assert_eq!(hit.incoming_spin, base.incoming_spin);
            assert_eq!(hit.points.len(), 4);
            if !coupled_build {
                assert_eq!(hit.outgoing.x, base.outgoing.x);
                assert_eq!(hit.outgoing.y, base.outgoing.y);
            }
            let sweeps = if coupled_build { 32 } else { 1 };
            let reference = solve(&base, inertia, e, sweeps, coupled_build);
            assert!(
                (reference.velocity - hit.outgoing).length() < 1e-9,
                "h={h} e={e} velocity {:?} vs {:?}",
                reference.velocity,
                hit.outgoing
            );
            assert!(
                (reference.spin - hit.outgoing_spin).length() < 1e-9,
                "h={h} e={e} spin {:?} vs {:?}",
                reference.spin,
                hit.outgoing_spin
            );
            for ((a, b), lambda) in base.points.iter().zip(&hit.points).zip(reference.impulses) {
                assert_eq!(a.torque, b.torque);
                assert!(((b.impulse - a.impulse) - (lambda - a.last_impulse)).abs() < 1e-9);
            }
            let ideal = h * e * e;
            let mut single_pass_height = None;
            for (coupled, passes) in PASSES.map(|n| (false, n)).into_iter().chain([(true, 32)]) {
                let s = solve(&base, inertia, e, passes, coupled);
                assert!(s.impulses.iter().all(|j| j.is_finite() && *j >= 0.0));
                // Preserve the one-pass row as the comparison even when
                // the live solver is the coupled 32-pass configuration.
                let live = passes == sweeps && coupled == coupled_build;
                let candidate = (!live).then_some(s);
                let Rise {
                    apex,
                    tilt,
                    kinetic_ratio,
                    peak_mechanical_ratio,
                    lateral_speed,
                } = rise(h, e, params, &hit, candidate);
                if passes == 1 {
                    single_pass_height = Some(apex);
                }
                let (vz, spin) = if live {
                    assert_eq!(apex, reference_height);
                    (hit.outgoing.z, hit.outgoing_spin)
                } else {
                    (s.velocity.z, s.spin)
                };
                let error = max_error(&base, e, vz, spin);
                let tag = if coupled { "P02_COUPLED" } else { "P02_K4" };
                println!(
                    "{tag},{h},{e},{passes},{},{apex},{ideal},{error},{kinetic_ratio},{tilt},{},{peak_mechanical_ratio},{lateral_speed}",
                    hit.step,
                    spin.length()
                );
                assert!((0.0..1.0).contains(&kinetic_ratio));
                assert!((0.0..1.0).contains(&peak_mechanical_ratio));
                assert!(apex.is_finite() && tilt.is_finite());
                if passes == 32 {
                    assert!(error < 1e-6 && spin.length() < 1e-5);
                    assert!((apex - ideal).abs() < (single_pass_height.unwrap() - ideal).abs());
                    assert!((apex / ideal - 1.0).abs() < 0.02);
                    assert!(tilt < 1.0);
                }
                if coupled {
                    let limit = e * e + (2. * G * h).sqrt() * params.dt / h;
                    assert!(
                        peak_mechanical_ratio <= limit,
                        "{peak_mechanical_ratio} > {limit}"
                    );
                    assert!(lateral_speed < 1e-6);
                    let net = MASS * (s.velocity - base.incoming + Vector::Z * (G * params.dt));
                    let normal: f64 = base
                        .points
                        .iter()
                        .zip(s.impulses)
                        .map(|(row, lambda)| row.impulse - row.last_impulse + lambda)
                        .sum();
                    assert!((net.z - normal).abs() < 1e-9);
                    assert!(net.x.hypot(net.y) <= FRICTION * normal);
                    assert!((kinetic_ratio - e * e).abs() < 1e-8);
                }
                if h == 0.480 && e == 0.5 && std::env::var_os("BLAZE_K4_BENCH").is_some() {
                    cost(&base, inertia, e, passes, coupled);
                }
            }
        }
    }
}

// Algebraic unit check, separate from the vertical drop matrix. Superimpose
// tangential motion on a measured normal load and check the aggregate disk.
#[test]
fn k4_slip_projection_sticks_or_saturates() {
    let (mut hit, _) = measure(4, 0.48, 0.0, 0.0, engine_parameters());
    let inertia = principal_inertia();
    let arm = -Vector::Z * (HALF.z + 0.5 * hit.points[0].dist);
    let limit = FRICTION * hit.points.iter().map(|p| p.impulse).sum::<f64>();
    let direction = Vector::new(0.6, -0.8, 0.);
    for speed in [0.1, 10.0] {
        hit.incoming = direction * speed;
        let mut s = Solution {
            velocity: hit.incoming,
            spin: Vector::ZERO,
            impulses: std::array::from_fn(|i| hit.points[i].last_impulse),
        };
        correct_slip(&hit, inertia, &mut s);
        let impulse = MASS * (s.velocity - hit.incoming);
        let remaining = s.velocity + s.spin.cross(arm);
        assert!(impulse.dot(direction) < 0.);
        assert!(remaining.length() < speed);
        assert!((inertia * s.spin - arm.cross(impulse)).length() < 1e-12);
        if speed < 1.0 {
            assert!(impulse.length() < limit && remaining.length() < 1e-12);
        } else {
            assert!((impulse + direction * limit).length() < 1e-12);
            assert!(remaining.dot(direction) > 0.);
        }
    }
}

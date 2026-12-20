//! Alamein P02 analytical baseline. Run this target with --nocapture to collect
//! separate CSV tables prefixed P02_CSV, and P02_SPIN,.
//! Wall time is diagnostic, sensitive to build profile and host contention.
use engine_core::{
    math::STANDARD_GRAVITY,
    sim::{BodyInput, SimConfig, Simulation},
    vehicle::{CollisionShape, PartBody, ShapePose, Vehicle, VehicleDefinition},
};
use rapier3d_f64::math::Vector;
use std::time::Instant;

const RATES: [u32; 4] = [250, 500, 1000, 2000];
const MASS: f64 = 2.0;

// Uniform 40 × 30 × 20 cm block, Ixx = m (y² + z²) / 12, etc.
// Independent of the simulator's own inertia reconstruction.
const INERTIA: [f64; 6] = [13.0 / 600.0, 20.0 / 600.0, 25.0 / 600.0, 0.0, 0.0, 0.0];

fn block() -> Vehicle {
    let part = PartBody {
        part_id: "block".into(),
        mass_kg: MASS,
        com: [0.0; 3],
        inertia: INERTIA,
        pose: ShapePose {
            position: [0.0; 3],
            quaternion: [0.0, 0.0, 0.0, 1.0],
        },
        shape: CollisionShape::Box {
            half_extents: [0.2, 0.15, 0.1],
        },
    };
    Vehicle::from_definition(VehicleDefinition {
        version: 1,
        parts: vec![part],
        motors: vec![],
        total_mass_kg: MASS,
        com: [0.0; 3],
        inertia: INERTIA,
        missing_mass: vec![],
    })
    .unwrap()
}

fn simulation(vehicle: &Vehicle, hz: u32, gravity_mps2: f64) -> Simulation {
    Simulation::new(
        vehicle,
        SimConfig {
            dt_s: 1.0 / f64::from(hz),
            gravity_mps2,
        },
    )
    .unwrap()
}

// T02.1 and T02.3. Check 3D error at t = 1 s for both zero and nonzero loads.
// An off-axis load also exposes sign, coordinate and mass scaling mistakes.
#[test]
fn alamein_linear_convergence() {
    let vehicle = block();
    println!("\nP02_CSV,case,hz,position_error_m,velocity_error_mps,elapsed_us");
    for (name, force, gravity) in [
        ("free_fall", Vector::ZERO, STANDARD_GRAVITY),
        ("force_xyz", Vector::new(4.0, -6.0, 2.0), 0.0),
    ] {
        let input = BodyInput {
            force_body_n: force,
            ..BodyInput::default()
        };
        let a = force / MASS - Vector::Z * gravity;
        let mut previous = f64::INFINITY;
        for hz in RATES {
            let mut sim = simulation(&vehicle, hz, gravity);
            let started = Instant::now();
            for _ in 0..hz {
                sim.step(&input);
            }
            let elapsed = started.elapsed().as_micros();
            let s = sim.state();
            let dx = (Vector::from_array(s.com_m) - a * 0.5).length();
            let dv = (Vector::from_array(s.linear_velocity_mps) - a).length();
            println!("P02_CSV,{name},{hz},{dx:.12e},{dv:.12e},{elapsed}");
            assert!((s.time_s - 1.0).abs() < 1e-12);
            // First-order convergence or better, allowing roundoff at the floor.
            assert!(
                dx <= previous * 0.51 + 1e-11,
                "{name} {hz} Hz: {dx} vs {previous}"
            );
            assert!(dv < 1e-9, "{name} {hz} Hz: velocity error {dv}");
            if hz >= 1000 {
                assert!(dx < 0.01, "{name} {hz} Hz: position error {dx}");
            }
            previous = dx;
        }
    }
}

// T02.2. Exercise all principal moments, then release the applied torque.
// A second run gives genuine non-principal-axis tumbling so the conservation
// check cannot pass merely because the body rotates about a principal axis.
#[test]
fn alamein_spin_and_coast() {
    let vehicle = block();
    let hz = 1000;
    println!("\nP02_SPIN,case,hz,metric,relative_error");
    for (i, axis) in [Vector::X, Vector::Y, Vector::Z].into_iter().enumerate() {
        let mut sim = simulation(&vehicle, hz, 0.0);
        let tau = 0.032;
        let input = BodyInput {
            torque_body_nm: axis * tau,
            ..BodyInput::default()
        };
        for _ in 0..hz {
            sim.step(&input);
        }
        let reference = tau / INERTIA[i]; // applied for 1 s
        let omega = Vector::from_array(sim.state().angular_velocity_body_radps);
        let error = (omega - axis * reference).length() / reference;
        println!("P02_SPIN,axis_{i},{hz},relative_omega_error,{error:.12e}");
        assert!(error < 0.01, "principal axis {i}: {error}");
        sim.step(&BodyInput::default());
        let coast = Vector::from_array(sim.state().angular_velocity_body_radps);
        assert!(
            (coast - omega).length() < 1e-9,
            "torque retained on axis {i}"
        );
    }

    let mut sim = simulation(&vehicle, hz, 0.0);
    let spin_up = BodyInput {
        torque_body_nm: Vector::new(0.06, -0.04, 0.08),
        ..BodyInput::default()
    };
    for _ in 0..hz {
        sim.step(&spin_up);
    }
    let initial = sim.angular_momentum_world();
    assert!(initial.length() > 0.01);
    let mut peak = 0.0_f64;
    for _ in 0..10 * hz {
        sim.step(&BodyInput::default());
        let drift = (sim.angular_momentum_world() - initial).length() / initial.length();
        assert!(drift.is_finite());
        peak = peak.max(drift);
    }
    println!("P02_SPIN,tumble_10s,{hz},max_relative_momentum_drift,{peak:.12e}");
    assert!(peak < 0.01, "peak angular momentum drift {peak}");
}

// A02.2. Two parallel 1 N loads at +20 cm and -10 cm produce 2 N and
// +0.1 Nm about Z. The second step must clear *both* accumulated loads.
#[test]
fn offset_forces_are_reduced_once_and_cleared() {
    let v = block();
    let mut sim = simulation(&v, 1000, 0.);
    let mut input = BodyInput::default();
    input.add_force_at_offset(Vector::Y, Vector::X * 0.2);
    input.add_force_at_offset(Vector::Y, -Vector::X * 0.1);
    assert_eq!(input.force_body_n, Vector::Y * 2.);
    assert_eq!(input.torque_body_nm, Vector::Z * 0.1);
    sim.step(&input);
    let state = sim.state();
    let linear = Vector::from_array(state.linear_velocity_mps);
    let angular = Vector::from_array(state.angular_velocity_radps);
    let dv = (linear - Vector::Y * (2. * 0.001 / MASS)).length();
    let dw = (angular - Vector::Z * (0.1 * 0.001 / INERTIA[2])).length();
    assert!(dv < 1e-12 && dw < 1e-12);
    sim.step(&BodyInput::default());
    let coast = sim.state();
    let residual_v = (Vector::from_array(coast.linear_velocity_mps) - linear).length();
    let residual_w = (Vector::from_array(coast.angular_velocity_radps) - angular).length();
    assert!(residual_v < 1e-12 && residual_w < 1e-12);
    println!("P02_OFFSET,{dv},{dw},{residual_v},{residual_w}");
}

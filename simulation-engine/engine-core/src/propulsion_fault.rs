//! Deterministic, single-fault tests on a fixed, free-air propulsion stand.
//!
//! These are mechanical output perturbations at prescribed rotor speeds.
//! There is no feedback into electrical current, contact damage or the
//! autopilot. The stand has zero body rate and excludes spin-up reaction.

use crate::flight::MotorReading;
use crate::sim::BodyInput;
use crate::vehicle::{vec, Spin, Vehicle};
use rapier3d_f64::math::Vector;
use std::f64::consts::TAU;

#[derive(Debug, Clone, Copy)]
pub struct Injection {
    /// First affected sample, inclusive. Subsequent samples remain affected.
    pub tick: u64,
    pub fault: Fault,
}

/// Channel indices follow vehicle motor order, starting at zero.
#[derive(Debug, Clone, Copy)]
pub enum Fault {
    /// Fraction of effective thrust and reaction torque retained.
    Efficiency { channel: usize, retained: f64 },
    /// Immediate loss of both thrust and reaction torque.
    Loss { channel: usize },
    BladeDamage {
        channel: usize,
        thrust_fraction: f64,
        torque_fraction: f64,
    },
    /// Unbalanced mass times radius. Supply the instantaneous shaft phase
    /// in the direction of rotation, integrated by the caller at each tick.
    Imbalance {
        channel: usize,
        eccentricity_kg_m: f64,
        phase_rad: f64,
    },
    /// Re-express moments about a shifted mass centre (body axes).
    /// For an on-board payload moved by d, use d * payload_mass / total_mass.
    PayloadShift { offset_m: [f64; 3] },
}

#[derive(Debug)]
pub struct StandLoads {
    pub body: BodyInput,
    /// Thrust along each rotor axis, excluding radial imbalance.
    pub thrust_n: Vec<f64>,
}

impl Fault {
    fn valid(self, channels: usize) -> bool {
        let fraction = |x: f64| (0.0..=1.0).contains(&x);
        match self {
            Self::Efficiency { channel, retained } => channel < channels && fraction(retained),
            Self::Loss { channel } => channel < channels,
            Self::BladeDamage {
                channel,
                thrust_fraction,
                torque_fraction,
            } => channel < channels && fraction(thrust_fraction) && fraction(torque_fraction),
            Self::Imbalance {
                channel,
                eccentricity_kg_m,
                phase_rad,
            } => {
                channel < channels
                    && eccentricity_kg_m.is_finite()
                    && eccentricity_kg_m > 0.0
                    && phase_rad.is_finite()
            }
            Self::PayloadShift { offset_m } => vec(offset_m).is_finite(),
        }
    }
}

/// Evaluate one sample from Flight::motors. The returned wrench is the
/// complete static load at this tick. Apply it once in a stand experiment.
pub fn stand_loads(
    vehicle: &Vehicle,
    motors: &[MotorReading],
    tick: u64,
    injection: Option<&Injection>,
) -> Result<StandLoads, String> {
    let hubs = &vehicle.definition.motors;
    if motors.is_empty() || motors.len() != hubs.len() {
        return Err("expected one reading per motor".into());
    }
    if injection.is_some_and(|x| !x.fault.valid(hubs.len())) {
        return Err("invalid fault channel or parameters".into());
    }
    let active = injection.filter(|x| tick >= x.tick).map(|x| x.fault);
    let mut com = vec(vehicle.totals.com);
    if let Some(Fault::PayloadShift { offset_m }) = active {
        com += vec(offset_m);
    }

    let mut body = BodyInput::default();
    let mut thrust_n = Vec::with_capacity(hubs.len());
    for (i, (hub, reading)) in hubs.iter().zip(motors).enumerate() {
        if hub.part_id != reading.part_id
            || [reading.rpm, reading.thrust_n, reading.drag_torque_nm]
                .iter()
                .any(|v| !v.is_finite() || *v < 0.)
        {
            return Err(format!(
                "invalid or out-of-order reading for {}",
                hub.part_id
            ));
        }
        let axis = vec(hub.thrust_axis);
        let sign = match hub.spin {
            Spin::Ccw => 1.,
            Spin::Cw => -1.,
        };
        let mut radial = Vector::ZERO;
        let (t, q) = match active {
            Some(Fault::Efficiency { channel, retained }) if i == channel => (retained, retained),
            Some(Fault::Loss { channel }) if i == channel => (0., 0.),
            Some(Fault::BladeDamage {
                channel,
                thrust_fraction,
                torque_fraction,
            }) if i == channel => (thrust_fraction, torque_fraction),
            Some(Fault::Imbalance {
                channel,
                eccentricity_kg_m,
                phase_rad,
            }) if i == channel => {
                // Phase zero is projected body X, or Y for a near-axial hub.
                let seed = if axis.x.abs() < 0.9 {
                    Vector::X
                } else {
                    Vector::Y
                };
                let v = axis.cross(seed).normalize();
                let u = v.cross(axis);
                let (sin, cos) = (sign * phase_rad).sin_cos();
                let omega = reading.rpm * (TAU / 60.);
                radial = (u * cos + v * sin) * (eccentricity_kg_m * omega * omega);
                (1., 1.)
            }
            _ => (1., 1.),
        };
        let thrust = reading.thrust_n * t;
        thrust_n.push(thrust);
        body.add_force_at_offset(axis * thrust + radial, vec(hub.position) - com);
        body.torque_body_nm -= axis * (sign * reading.drag_torque_nm * q);
    }
    if !body.force_body_n.is_finite() || !body.torque_body_nm.is_finite() {
        return Err("nonfinite stand load".into());
    }
    Ok(StandLoads { body, thrust_n })
}

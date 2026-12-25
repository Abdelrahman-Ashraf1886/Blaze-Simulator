//! Opt-in aggregate FLU body-Z loads for the NeuroBEM research airframe.
//!
//! This includes the airframe's axial aerodynamic load. Do not add it to
//! propeller thrust or axial drag. The data do not uniquely identify the
//! vehicle mass, torques or ESCs. See documentation/alamein/rotor-calibration.md.

use crate::aero::rotate_inverse;
use crate::math::Vec3;
use crate::sim::{BodyInput, Simulation};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Coefficients {
    rotor_square: f64,
    rotor_cubic: f64,
    axial_rotor: f64,
    forward_square: f64,
    lateral_square: f64,
    axial_square: f64,
    axial_speed: f64,
    forward_rotor: f64,
    lateral_rotor: f64,
    axial_inflow: f64,
    axial_cubic: f64,
    forward_axial: f64,
    lateral_axial: f64,
    side_axial: f64,
    rotor_variance: f64,
    roll_square: f64,
    pitch_square: f64,
    yaw_square: f64,
    rotor_slew: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    coefficients: Coefficients,
    lower: [f64; 8],
    upper: [f64; 8],
    history: Option<[f64; 14]>,
}

#[derive(Clone, Copy)]
struct State {
    mean: f64,
    fast: [f64; 4],
    slow: [f64; 5],
}

impl State {
    fn update(&mut self, current: State, dt: f64) {
        // Match the training gains exactly at 400 Hz and preserve time constants
        // if invoked at another simulation rate (unvalidated).
        let gain = |span: f64| {
            let alpha = 2.0 / (span + 1.0);
            if dt == 0.0025 {
                alpha
            } else {
                1.0 - (1.0 - alpha).powf(400.0 * dt)
            }
        };
        self.mean = current.mean;
        let (fast, slow) = (gain(4.), gain(60.));
        for (old, new) in self.fast.iter_mut().zip(current.fast) {
            *old += fast * (new - *old);
        }
        for (old, new) in self.slow.iter_mut().zip(current.slow) {
            *old += slow * (new - *old);
        }
    }
}

/// One instance per continuous flight or recorded segment.
pub struct RotorModel<const HISTORY: bool> {
    profile: Profile,
    state: Option<State>,
}

/// 19 features including the mean shaft-speed backward difference.
pub type NeuroBem = RotorModel<false>;
/// 33 features with causal exponential averages.
pub type RotorHistory = RotorModel<true>;

impl<const HISTORY: bool> RotorModel<HISTORY> {
    pub fn calibrated() -> Self {
        let source = if HISTORY {
            include_str!("../profiles/p08/neurobem-history.json")
        } else {
            include_str!("../profiles/p08/neurobem.json")
        };
        let profile: Profile = serde_json::from_str(source).expect("embedded NeuroBEM profile");
        assert_eq!(profile.history.is_some(), HISTORY);
        Self {
            profile,
            state: None,
        }
    }

    pub fn reset(&mut self) {
        self.state = None;
    }

    fn predict(
        &self,
        shaft_rad_s: [f64; 4],
        velocity: [f64; 3],
        rates: [f64; 3],
        dt: f64,
    ) -> Result<(f64, bool, State), &'static str> {
        if !dt.is_finite()
            || dt <= 0.
            || shaft_rad_s.iter().any(|w| !w.is_finite() || *w < 0.)
            || velocity.iter().chain(&rates).any(|v| !v.is_finite())
        {
            return Err("Invalid rotor input");
        }
        let [x, y, z] = velocity;
        let [p, q, r] = rates;
        let shafts = shaft_rad_s.map(|w| w / 1000.);
        let mean = shafts.iter().sum::<f64>() / 4.;
        let square = shafts.iter().map(|w| w * w).sum::<f64>() / 4.;
        let horizontal = x.hypot(y);
        let speed = horizontal.hypot(z);
        let scale = (speed * speed + 36. * square).sqrt();
        if scale <= 0. || !scale.is_finite() {
            return Err("Undefined inflow");
        }
        let [br, fr, bl, fl] = shafts;
        let roll = bl + fl - br - fr;
        let pitch = br + bl - fr - fl;
        let current = State {
            mean,
            fast: [mean, roll, p, q],
            slow: [mean, square, roll, pitch, q],
        };
        let mut prior = self.state.unwrap_or(current);
        let slew = (mean - prior.mean) / dt;
        let in_range =
            |i: usize, value: f64| self.profile.lower[i] <= value && value <= self.profile.upper[i];
        let inside = shaft_rad_s.iter().all(|w| in_range(0, *w))
            && [x, y, z, p, q, r, slew]
                .into_iter()
                .enumerate()
                .all(|(i, v)| in_range(i + 1, v));
        let c = &self.profile.coefficients;
        let mut load = c.rotor_square * square
            + c.rotor_cubic * square * mean
            + c.axial_rotor * z * mean
            + c.forward_square * x * x
            + c.lateral_square * y * y
            + c.axial_square * z * z
            + c.axial_speed * z * speed
            + (c.forward_rotor * x * x * mean
                + c.lateral_rotor * y * y * mean
                + c.axial_inflow * z * z * mean
                + c.axial_cubic * z * z * z
                + c.forward_axial * x * x * z
                + c.lateral_axial * y * y * z)
                / scale
            + c.side_axial * y * z
            + c.rotor_variance * (square - mean * mean)
            + c.roll_square * p * p
            + c.pitch_square * q * q
            + c.yaw_square * r * r
            + c.rotor_slew * slew;
        if let Some(coefs) = self.profile.history {
            // Same order as HISTORY in neurobem_force.py. Only prior samples
            // enter the exponential averages used to predict this row.
            let [fast_mean, fast_roll, fast_p, fast_q] = prior.fast;
            let [slow_mean, slow_square, slow_roll, slow_pitch, slow_q] = prior.slow;
            let terms = [
                mean - fast_mean,
                roll * y,
                (mean - slow_mean) * horizontal,
                (roll - slow_roll) * p,
                q - slow_q,
                pitch - slow_pitch,
                (square - slow_square) * z,
                pitch * y,
                (square - slow_square) * horizontal,
                p - fast_p,
                roll * roll,
                roll * mean,
                roll - fast_roll,
                (q - fast_q) * y,
            ];
            load += coefs
                .into_iter()
                .zip(terms)
                .map(|(a, b)| a * b)
                .sum::<f64>();
        }
        if !load.is_finite() {
            return Err("Invalid specific force");
        }
        prior.update(current, dt);
        Ok((load, inside, prior))
    }

    /// Score one consecutive 400 Hz measurement, retaining extrapolations for the audit.
    /// Returns FLU +Z specific force (m/s²) and membership in the marginal training ranges.
    /// Use apply_body_z for simulation, which rejects extrapolations.
    pub fn replay_400hz(
        &mut self,
        shaft_rad_s: [f64; 4],
        velocity_flu_mps: [f64; 3],
        rates_flu_rad_s: [f64; 3],
    ) -> Result<(f64, bool), &'static str> {
        let (load, inside, next) =
            self.predict(shaft_rad_s, velocity_flu_mps, rates_flu_rad_s, 0.0025)?;
        self.state = Some(next);
        Ok((load, inside))
    }

    /// Replace total body-Z force at the CoM once before each free-flight step.
    /// Shaft order is back-right, front-right, back-left, front-left.
    /// On error neither the loads nor the model change. Fall back to the physical
    /// model, and reset before resuming after a discontinuity.
    pub fn apply_body_z(
        &mut self,
        sim: &Simulation,
        shaft_rad_s: [f64; 4],
        wind_world_mps: Vec3,
        loads: &mut BodyInput,
    ) -> Result<(), &'static str> {
        let state = sim.state();
        let [vx, vy, vz] = state.linear_velocity_mps;
        let v = rotate_inverse(state.quaternion, Vec3::new(vx, vy, vz) - wind_world_mps);
        let (load, inside, next) = self.predict(
            shaft_rad_s,
            [v.x, v.y, v.z],
            state.angular_velocity_body_radps,
            sim.config().dt_s,
        )?;
        let force = sim.totals().mass_kg * load;
        if !inside || !force.is_finite() || sim.detached_count() != 0 {
            return Err("Outside NeuroBEM flight profile");
        }
        loads.force_body_n.z = force;
        self.state = Some(next);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sim::SimConfig;
    use crate::vehicle::{
        fixtures::{box_part, with_totals},
        Vehicle,
    };

    fn fixture() -> Simulation {
        let vehicle = Vehicle::from_definition(with_totals(vec![box_part(
            "body",
            1.5,
            [0.; 3],
            [0.01, 0.02, 0.025, 0., 0., 0.],
        )]))
        .unwrap();
        Simulation::new(
            &vehicle,
            SimConfig {
                dt_s: 0.0025,
                ..SimConfig::default()
            },
        )
        .unwrap()
    }

    #[test]
    fn hover_has_expected_static_terms() {
        let mut model = NeuroBem::calibrated();
        let (y, inside) = model.replay_400hz([1000.; 4], [0.; 3], [0.; 3]).unwrap();
        let c = &model.profile.coefficients;
        assert!(inside);
        assert!((y - c.rotor_square - c.rotor_cubic).abs() < 1e-12);
    }

    #[test]
    fn history_is_local_to_the_segment() {
        let mut model = RotorHistory::calibrated();
        let sample = |m: &mut RotorHistory, w| m.replay_400hz([w; 4], [0.; 3], [0.; 3]).unwrap().0;
        let initial = sample(&mut model, 1100.);
        sample(&mut model, 1110.);
        assert!((sample(&mut model, 1100.) - initial).abs() > 1e-3);
        model.reset();
        assert_eq!(sample(&mut model, 1100.), initial);
    }

    #[test]
    fn extrapolation_is_scored_offline_but_rejected_atomically_in_flight() {
        let mut model = RotorHistory::calibrated();
        assert!(!model.replay_400hz([3000.; 4], [0.; 3], [0.; 3]).unwrap().1);
        model.reset();
        let sim = fixture();
        let mut input = BodyInput::default();
        input.force_body_n.z = 1.;
        for bad in [0., -1., 3000., f64::NAN] {
            assert!(model
                .apply_body_z(&sim, [bad; 4], Vec3::ZERO, &mut input)
                .is_err());
            assert_eq!(input.force_body_n.z, 1.);
            assert!(model.state.is_none());
        }
        model
            .apply_body_z(&sim, [1100.; 4], Vec3::ZERO, &mut input)
            .unwrap();
        let before = input;
        assert!(model
            .apply_body_z(&sim, [1500.; 4], Vec3::ZERO, &mut input)
            .is_err());
        assert_eq!(before, input);
        model
            .apply_body_z(&sim, [1100.; 4], Vec3::ZERO, &mut input)
            .unwrap();
        assert_eq!(before, input);
    }

    #[test]
    fn sim_mass_and_wind_map_to_axial_load_only() {
        let mut sim = fixture();
        let mut input = BodyInput::default();
        input.force_body_n.x = 0.2;
        input.torque_body_nm.z = 0.01;
        let wind = Vec3::new(1., -2., 0.5);
        let (specific, _) = RotorHistory::calibrated()
            .replay_400hz([1200.; 4], [-1., 2., -0.5], [0.; 3])
            .unwrap();
        RotorHistory::calibrated()
            .apply_body_z(&sim, [1200.; 4], wind, &mut input)
            .unwrap();
        assert_eq!(input.force_body_n.x, 0.2);
        assert_eq!(input.torque_body_nm.z, 0.01);
        assert!((input.force_body_n.z - 1.5 * specific).abs() < 1e-10);
        sim.step(&input);
        assert!(
            (sim.state().linear_velocity_mps[2] - (specific - sim.config().gravity_mps2) * 0.0025)
                .abs()
                < 1e-6
        );
    }
}

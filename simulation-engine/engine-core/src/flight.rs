//! Flight dynamics (Phase 4.6): the motors, battery and body drag acting on the
//! rigid body of `sim.rs`.
//!
//! Every fixed step `dt`, with the motor throttles `d_i ∈ [0, 1]` held over the
//! step (zero-order hold, like `BodyInput`):
//!
//! 1. Rotor loads from the rotor speeds ω_i at the start of the step. Motor i
//!    has its thrust point p_i and unit thrust axis a_i in body axes (true pose,
//!    tilt included) and a spin sign s_i = +1 for CCW, −1 for CW seen from above
//!    the rotor, so its angular momentum is h_i = s_i J_i ω_i a_i.
//!    - Thrust: F_i = k_T,i ω_i² a_i, through p_i. Force on the body Σ F_i, and
//!      torque about the CoM c: Σ (p_i − c) × F_i.
//!    - Drag-torque reaction: the motor holds the rotor against the air's drag
//!      torque Q_i = k_Q,i ω_i², so the body receives −s_i Q_i a_i (a CW rotor
//!      pushes the body CCW: +a_i).
//!    - Gyroscopic coupling of the spinning rotors: −ω_b × Σ h_i (ω_b the body
//!      rate in body axes). The body's own gyroscopic term is rapier's (sim.rs).
//! 2. The rotors and the battery advance by dt (`Propulsion::step`, RK4): pack
//!    sag V = V_oc − R_int·I and charge used ∫ I dt. Spinning a rotor up takes
//!    shaft torque J_i dω_i/dt, whose reaction on the body over the step is
//!    exactly −s_i J_i (ω_i(t+dt) − ω_i(t))/dt · a_i.
//! 3. Body drag (`aero.rs`), F = −½ ρ C_d A v|v| per body axis through the
//!    CoM, from the air-relative velocity at the start of the step. ρ is the caller's (ISA at
//!    the user's altitude, `src/domain/atmosphere.ts`); there is no default.
//! 4. The body steps (rapier, gravity included).
//!
//! Throttles are given in the order of `VehicleDefinition.motors`.
//! With optional wind, sample mean, gust and turbulence at the CoM's height above
//! ground or terrain. Where there is no ground below the sample, use world z.
//! The opt-in spatial field scales local wind and adds a smooth gust train.
//! Only rotor gain uses the fixed obstacle surfaces, never wind shear AGL.
//! Use the start-of-step gust distance for all samples, then advance it with
//! the CoM speed relative to the mean air (`wind.rs:252-265`).
//!
//! With optional ground effect, scale each rotor's thrust by the single-rotor
//! model in `ground_effect.rs` (phase-6-flight-environment.md:66-68,191-200).
//! Use the vertical hub clearance and the horizontal airspeed at the moving
//! hub. Skip rotors with no ground below them or whose world thrust axis points
//! down. Shaft power and drag torque are unchanged. Rotor interactions, rotor
//! inflow, forward-flight prop drag, blade flapping and thermal limits are
//! outside this model. Battery cut-off is opt-in (`set_cutoff`).

use crate::aero::{rotate_inverse, BodyDrag};
use crate::esc::{Esc, EscConfig};
use crate::damage::{esc_event, DamageConfig, DamageEvent, DamageState, RotorSweep};
use crate::operating_range::{Effect, Excursion, OperatingRanges, RangeCount, StepRanges};
use crate::ground_effect::{self, InvalidInput, RotorInput};
use crate::rotor_aero::RotorAero;
use crate::math::Vec3 as MVec3;
use crate::propulsion::{Propulsion, PropulsionState};
use crate::sim::{BodyInput, SimState, Simulation};
use crate::vehicle::{vec, Spin, Vehicle};
use crate::turbulence::{DrydenState, Parameters};
use crate::wind::{GustState, MAX_SHEAR_HEIGHT_M, Wind, WindError};
use rapier3d_f64::math::{Rotation, Vector};
use serde::Serialize;

/// One motor as the flight step uses it.
#[derive(Debug, Clone, PartialEq)]
struct FlightMotor {
    part_id: String,
    /// Index into `Propulsion::motors` (matched by part id).
    model: usize,
    /// Thrust point relative to the CoM, body axes.
    arm: Vector,
    axis: Vector,
    /// +1 CCW, −1 CW (seen from above the rotor).
    spin: f64,
    /// The motor or its propeller came off (`Simulation::detach`): no thrust, torque or current.
    detached: bool,
}

/// Per-motor values at the end of a run (or step).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MotorReading {
    pub part_id: String,
    pub throttle: f64,
    pub rpm: f64,
    /// Free-air thrust at the end-of-step speed. Applied thrust is in `StepLoads`.
    pub thrust_n: f64,
    pub drag_torque_nm: f64,
}

/// Battery values: pack terminal voltage and current for the held throttles.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryReading {
    pub voltage_v: f64,
    pub current_a: f64,
    pub charge_used_c: f64,
    /// 1 − charge used / capacity.
    pub state_of_charge: f64,
    /// Lowest ESC input voltage downstream of the optional distribution board.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bus_voltage_v: Option<f64>,
    /// Instantaneous heat dissipated in the loop, including during braking.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub board_loss_w: Option<f64>,
    /// With `boardThermal`: copper temperature, cumulative copper loss and heat
    /// given to the surroundings, and whether the last step met the runaway condition.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub board_temp_c: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub board_loss_j: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub board_rejected_j: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub board_thermal_runaway: Option<bool>,
}

/// Loads on the body for one step, body axes (for tests and the debug panel).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Loads {
    pub force_body_n: Vector,
    pub torque_body_nm: Vector,
}

/// What `rotorAero` does to one step.
#[derive(Debug)]
struct AeroStep {
    /// (applied thrust, torque scale) in vehicle motor order.
    rotors: Vec<(f64, f64)>,
    added_thrust_n: f64,
    drag_force: Vector,
    drag_torque: Vector,
}

#[derive(Debug, Clone, Copy)]
struct RotorForces {
    thrust: Vector,
    arm: Vector,
    reaction: Vector,
    torque: Vector,
    momentum: Vector,
}

impl RotorForces {
    fn loads(self, omega_body: Vector) -> Loads {
        Loads { force_body_n: self.thrust, torque_body_nm: self.torque - omega_body.cross(self.momentum) }
    }
}

/// A battery cut-off the user chose; the run ends when it is reached (4.8).
/// There is no default: no source states one for a given pack.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Cutoff {
    /// The pack terminal voltage under load falls to this, V.
    VoltageV(f64),
    /// The charge drawn reaches this, mAh.
    ChargeMah(f64),
}

/// Why a run ended before its duration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EndReason {
    VoltageCutoff,
    ChargeCutoff,
}

/// What acted on the body over the last step, body axes, by source (the debug
/// panel, 4.8). Forces in N, torques about the CoM in N·m. The rotor speeds
/// are those at the start of the step (the loads of step 1 of the module
/// header); `total_torque_nm` is the sum actually applied.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepLoads {
    /// Σ F_i of the rotors.
    pub thrust_body_n: [f64; 3],
    /// Body drag, through the CoM.
    pub drag_body_n: [f64; 3],
    /// Σ (p_i − c) × F_i: the thrust forces at their arms.
    pub arm_torque_nm: [f64; 3],
    /// The rotors' drag torque held by the motors, −s_i Q_i a_i.
    pub drag_reaction_torque_nm: [f64; 3],
    /// Spinning the rotors up or down, −s_i J_i dω_i/dt a_i.
    pub spin_up_reaction_torque_nm: [f64; 3],
    /// −ω_b × Σ h_i.
    pub rotor_gyro_torque_nm: [f64; 3],
    pub total_torque_nm: [f64; 3],
    /// World wind at the CoM at the start of the step, m/s.
    #[serde(skip)]
    pub wind_com_world_mps: [f64; 3],
    /// Dryden readout when the step sampled turbulence.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turbulence: Option<TurbulenceLoads>,
    /// Sum of scalar thrust increases in N, before projection onto the rotor axes.
    #[serde(skip)]
    pub ground_effect_added_thrust_n: f64,
    /// Per-rotor status in vehicle motor order. Empty when ground effect is disabled.
    #[serde(skip)]
    pub ground_effect_status: Vec<RotorGroundEffect>,
    /// `rotorAero`: sum over rotors of thrust after those effects minus static, N.
    #[serde(skip)]
    pub rotor_aero_added_thrust_n: f64,
    /// `rotorAero`: sum of the in-plane rotor drag and wall pull, body axes, N.
    #[serde(skip)]
    pub rotor_drag_body_n: [f64; 3],
    /// The CoM or a sampled hub was above the 1000 ft shear limit.
    #[serde(skip)]
    pub wind_above_range: bool,
    /// A wind sample or time update failed. A failed CoM sample uses calm air
    /// for drag, and a failed hub sample skips ground effect.
    #[serde(skip)]
    pub wind_invalid: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurbulenceLoads {
    /// Turbulent velocity at the CoM, in world m/s.
    pub velocity_world_mps: [f64; 3],
    /// The CoM or a sampled hub was below 10 ft AGL.
    pub below_range: bool,
    /// The CoM or a sampled hub was above 1000 ft AGL.
    pub above_range: bool,
}

// Keep the reason, since the rejected numeric payload may itself be non-finite.
#[derive(Serialize)]
#[serde(remote = "InvalidInput", tag = "reason", rename_all = "camelCase")]
enum GroundEffectInvalidInput {
    HubHeight(#[serde(skip_serializing)] f64),
    Radius(#[serde(skip_serializing)] f64),
    Airspeed(#[serde(skip_serializing)] f64),
    Thrust(#[serde(skip_serializing)] f64),
    AirDensity(#[serde(skip_serializing)] f64),
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RotorGroundEffect {
    Inactive,
    Applied { below_tested_range: bool },
    /// Use free-air thrust and retain the reason. With radii and density checked
    /// at setup, only a non-finite hub height, airspeed or free-air thrust can
    /// be rejected by the model during a step.
    InvalidInput(#[serde(with = "GroundEffectInvalidInput")] InvalidInput),
    InvalidWind,
    /// A non-finite result from scaling. Use free-air thrust.
    NonFiniteThrust,
}

#[derive(Default)]
struct WindFlags {
    above_range: bool,
    invalid: bool,
    turbulence_below_range: bool,
    turbulence_above_range: bool,
}

impl WindFlags {
    fn sample(&mut self, ranges: &mut StepRanges, wind: &Wind, height: f64, gust_distance: Option<f64>) -> Option<Vector> {
        if wind.uses_shear() {
            ranges.observe(Effect::WindShear, height, crate::wind::MIN_SHEAR_HEIGHT_M, MAX_SHEAR_HEIGHT_M, "m AGL");
        }
        let at = |height| match gust_distance {
            Some(distance) => wind.velocity(height, distance),
            None => wind.mean_velocity(height),
        };
        let mut sample = at(height);
        if matches!(sample, Err(WindError::ShearHeightAboveLimit(_))) {
            // Reviewer's decision: hold at the top of the shear profile (wind.rs:16,21,187-199).
            self.above_range = true;
            sample = at(MAX_SHEAR_HEIGHT_M);
        }
        self.invalid |= sample.is_err();
        sample.ok()
    }

    fn campus(ranges: &mut StepRanges, sim: &Simulation, point: Vector, height: f64, time: f64, direction: Vector) -> (f64, f64) {
        sim.airflow().map_or((1.0, 1.0), |field| {
            let (min, max) = crate::airflow::Airflow::height_range();
            ranges.observe(Effect::CampusWind, height, min, max, "m AGL");
            field.factors(point, height, time, direction)
        })
    }

    fn sample_with_turbulence(
        &mut self, ranges: &mut StepRanges, wind: &Wind, height: f64, gust_distance: Option<f64>,
        turbulence: Option<(DrydenState, Parameters)>, factors: (f64, f64),
    ) -> Option<(Vector, Option<Vector>)> {
        let base = self.sample(ranges, wind, height, gust_distance)? * factors.1;
        if !base.is_finite() {
            self.invalid = true;
            return None;
        }
        let Some((state, parameters)) = turbulence else { return Some((base, None)) };
        ranges.observe(Effect::Dryden, height, crate::turbulence::MIN_HEIGHT_M, crate::turbulence::MAX_HEIGHT_M, "m AGL");
        self.turbulence_below_range |= parameters.below_range;
        self.turbulence_above_range |= parameters.above_range;
        let turbulent_velocity = wind.turbulence_velocity(state, parameters) * factors.0;
        let total = base + turbulent_velocity;
        if !total.is_finite() {
            self.invalid = true;
            return None;
        }
        Some((total, Some(turbulent_velocity)))
    }
}

fn arr(v: Vector) -> [f64; 3] {
    [v.x, v.y, v.z]
}

/// Why `Flight::scale_to_air_density` refused. Nothing changed when it does.
#[derive(Debug, Clone, PartialEq)]
pub enum ScaleToAirDensityError {
    /// A motor's propulsion data has no reference density, and none is assumed.
    MissingReferenceDensity { part_id: String },
    /// The air density is not a positive finite number, kg/m³.
    InvalidDensity(f64),
}

impl std::fmt::Display for ScaleToAirDensityError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::MissingReferenceDensity { part_id } => write!(
                f,
                "motor \"{part_id}\" has no reference density (referenceDensityKgM3): the air density its thrust and torque data was measured or computed at"
            ),
            Self::InvalidDensity(air) => write!(f, "the air density must be a positive number (got {air})"),
        }
    }
}

impl std::error::Error for ScaleToAirDensityError {}

/// Callers that return `String` (the scenario builders) keep their `?`; the text is the same.
impl From<ScaleToAirDensityError> for String {
    fn from(e: ScaleToAirDensityError) -> String {
        e.to_string()
    }
}

#[derive(Debug)]
pub struct Flight {
    motors: Vec<FlightMotor>,
    propulsion: Propulsion,
    state: PropulsionState,
    drag: Option<(BodyDrag, f64)>,
    rotor_air_density: Option<f64>,
    wind: Option<Wind>,
    turbulence: Option<DrydenState>,
    gust: Option<GustState>,
    rotor_radii: Vec<f64>,
    last_ground_effect_rotors: Option<RotorForces>,
    /// Dynamic-inflow states, m/s; empty until a step uses them.
    inflow: Vec<f64>,
    ranges: OperatingRanges,
    tick_ranges: StepRanges,
    last_rotor_sample: RotorSample,
    spare_aero_rotors: Vec<(f64, f64)>,
    duties: Vec<f64>,
    throttle: Vec<f64>,
    /// Opt-in ESC input conditioning, one per motor in vehicle motor order.
    escs: Vec<Esc>,
    /// `set_esc` was called and no step has run since.
    esc_new: bool,
    cutoff: Option<Cutoff>,
    ended: Option<EndReason>,
    loads: StepLoads,
    /// (k_T, k_Q) of each propulsion motor as loaded, the data's own coefficients;
    /// `scale_to_air_density` always scales from these, never from a scaled value.
    base_coefficients: Vec<(f64, f64)>,
    part_ids: Vec<String>,
    part_masses: Vec<f64>,
    vehicle_mass: f64,
    /// CoM the motor arms are measured from, body axes; moves when parts come off.
    com_body: Vector,
    coefficient_density: Option<f64>,
    damage: Option<DamageState>,
}

/// Rotor loads sampled before propulsion integration (or at measured speeds).
#[derive(Clone, Copy, Debug, Default, serde::Serialize)]
pub struct RotorOutput {
    pub force_body_n: [f64; 3],
    pub specific_force_z_m_s2: f64,
    pub min_axial_thrust_n: f64,
    pub min_shaft_power_w: f64,
    pub shaft_power_w: f64,
    pub outside_range: bool,
}

// Inputs sampled before integration, including the buffers used by the step.
#[derive(Debug, Default)]
struct RotorSample {
    sampled: bool,
    force: Vector,
    mass: f64,
    min_axial_thrust_n: f64,
    outside_range: bool,
    omega: Vec<f64>,
    torque_coefficients: Vec<f64>,
    aero: Option<AeroStep>,
}

struct SampledRotors {
    rotors: RotorForces,
    aero: Option<AeroStep>,
    ground_status: Vec<RotorGroundEffect>,
    added_thrust: f64,
    wind_flags: WindFlags,
    wind_com: Vector,
    turbulence_com: Option<Vector>,
    min_axial_thrust_n: f64,
    outside_range: bool,
}

impl Flight {
    /// `drag` needs the air density ρ (kg/m³, finite and positive).
    pub fn new(vehicle: &Vehicle, propulsion: Propulsion, drag: Option<BodyDrag>, air_density: Option<f64>) -> Result<Flight, String> {
        let c = vec(vehicle.totals.com);
        let mut motors = Vec::new();
        for m in &vehicle.definition.motors {
            let model = propulsion
                .definition
                .motors
                .iter()
                .position(|p| p.part_id == m.part_id)
                .ok_or_else(|| format!("no propulsion data for motor \"{}\"", m.part_id))?;
            motors.push(FlightMotor {
                part_id: m.part_id.clone(),
                model,
                arm: vec(m.position) - c,
                axis: vec(m.thrust_axis),
                spin: match m.spin {
                    Spin::Ccw => 1.0,
                    Spin::Cw => -1.0,
                },
                detached: false,
            });
        }
        let drag = match (drag, air_density) {
            (None, _) => None,
            (Some(d), Some(rho)) if rho.is_finite() && rho > 0.0 => Some((d, rho)),
            (Some(_), Some(rho)) => return Err(format!("airDensityKgM3 must be a positive number (got {rho})")),
            (Some(_), None) => return Err("the vehicle has body drag: give the air density (airDensityKgM3)".into()),
        };
        let state = propulsion.rest();
        let n = motors.len();
        let duties = vec![0.0; propulsion.motors.len()];
        let base_coefficients = propulsion.motors.iter().map(|m| (m.k_thrust, m.k_torque)).collect();
        let part_ids = vehicle.definition.parts.iter().map(|p| p.part_id.clone()).collect();
        Ok(Flight {
            motors, propulsion, state, drag, throttle: vec![0.0; n], escs: Vec::new(), esc_new: false, cutoff: None,
            ended: None, loads: StepLoads::default(), base_coefficients,
            part_ids, part_masses: vehicle.definition.parts.iter().map(|p| p.mass_kg).collect(), vehicle_mass: vehicle.totals.mass_kg, com_body: c,
            damage: None, coefficient_density: None,
            rotor_air_density: air_density.filter(|rho| rho.is_finite() && *rho > 0.0),
            wind: None, gust: None, turbulence: None, rotor_radii: Vec::new(), last_ground_effect_rotors: None,
            inflow: Vec::new(), ranges: OperatingRanges::default(), tick_ranges: StepRanges::default(), last_rotor_sample: RotorSample::default(),
            spare_aero_rotors: Vec::new(), duties,
        })
    }

    /// Install wind. Configure before the first step to measure gust start time
    /// from simulation time zero. Replacing wind resets gust and Dryden state.
    pub fn set_wind(&mut self, wind: Wind) {
        self.gust = wind.gust_state();
        self.turbulence = wind.turbulence_state();
        self.wind = Some(wind);
    }

    pub(crate) fn gust_distance_m(&self) -> Option<f64> {
        self.gust.as_ref().map(GustState::distance_m)
    }

    /// Enable the single-rotor model with one finite, positive radius in metres
    /// per vehicle motor. Hub positions are the vehicle's motor positions.
    /// Supply the actual air density to `new` or `scale_to_air_density` first.
    /// Call `scale_to_air_density` when the loaded coefficients need conversion
    /// from their reference densities. Invalid settings leave the flight unchanged.
    pub fn set_ground_effect(&mut self, radii_m: &[f64]) -> Result<(), String> {
        if self.rotor_air_density.is_none() {
            return Err("ground effect requires a finite, positive air density".into());
        }
        if radii_m.len() != self.motors.len() || !radii_m.iter().all(|r| r.is_finite() && *r > 0.0) {
            return Err(format!("give {} propeller radii in metres, each finite and positive", self.motors.len()));
        }
        self.rotor_radii = radii_m.to_vec();
        self.loads.ground_effect_status.resize(radii_m.len(), RotorGroundEffect::Inactive);
        self.last_ground_effect_rotors = None;
        Ok(())
    }

    /// Command delay, slew limits and armed idle between the controller and the
    /// motor model. The session counts as armed from its first step. The bench
    /// throttle map and rotor inertia still act once, in the propulsion model.
    pub fn set_esc(&mut self, config: EscConfig, dt_s: f64) -> Result<(), &'static str> {
        self.escs = vec![Esc::new(config, dt_s)?; self.motors.len()];
        self.esc_new = true;
        Ok(())
    }

    /// Ends the run when the battery reaches `cutoff` (checked after each step,
    /// so a run overshoots it by at most one step). Must be finite and positive.
    pub fn set_cutoff(&mut self, cutoff: Cutoff) -> Result<(), String> {
        let (Cutoff::VoltageV(x) | Cutoff::ChargeMah(x)) = cutoff;
        if !(x.is_finite() && x > 0.0) {
            return Err(format!("the cut-off must be a positive number (got {x})"));
        }
        self.cutoff = Some(cutoff);
        Ok(())
    }

    /// Enables rotor angle integration, propeller strike braking and blade failure events.
    pub fn set_damage(&mut self, config: DamageConfig) -> Result<(), String> {
        let mut damage = DamageState::new(config, &self.part_ids, self.motors.len())?;
        let motor_ids: Vec<_> = self.motors.iter().map(|m| m.part_id.as_str()).collect();
        damage.bind_structure(&self.part_ids, &self.part_masses, &motor_ids);
        self.damage = Some(damage);
        self.refresh_coefficients();
        Ok(())
    }

    pub fn has_damage(&self) -> bool {
        self.damage.is_some()
    }

    pub fn damage_events(&self) -> &[DamageEvent] {
        self.damage.as_ref().map_or(&[], |d| &d.events)
    }

    pub fn damage_dropped(&self) -> u64 {
        self.damage.as_ref().map_or(0, |d| d.dropped)
    }

    /// Scales each motor's thrust and torque coefficients from the air density its data was
    /// fitted at (`MotorPropulsion::reference_density_kg_m3`: stated by the data's source, or
    /// the user's entry for it, per motor) to the density of this flight (`air_kg_m3`):
    /// T = k_T ω² and Q = k_Q ω² both scale as ρ/ρ_ref,i (4.8). The motor model then gives
    /// ω, current and battery use at the new loading. Every density must be positive, and
    /// every motor must have its reference density: none is assumed. Scaling is from the
    /// loaded coefficients, so calling it again replaces the scaling (k = k_base · ρ/ρ_ref)
    /// instead of compounding it. Nothing changes if it fails.
    pub fn scale_to_air_density(&mut self, air_kg_m3: f64) -> Result<(), ScaleToAirDensityError> {
        if !(air_kg_m3.is_finite() && air_kg_m3 > 0.0) {
            return Err(ScaleToAirDensityError::InvalidDensity(air_kg_m3));
        }
        for (m, def) in self.propulsion.motors.iter().zip(&self.propulsion.definition.motors) {
            if !m.reference_density.is_some_and(|rho| rho.is_finite() && rho > 0.0) {
                return Err(ScaleToAirDensityError::MissingReferenceDensity { part_id: def.part_id.clone() });
            }
        }
        self.coefficient_density = Some(air_kg_m3);
        self.refresh_coefficients();
        self.rotor_air_density = Some(air_kg_m3);
        Ok(())
    }

    fn refresh_coefficients(&mut self) {
        for (model, &(kt, kq)) in self.propulsion.motors.iter_mut().zip(&self.base_coefficients) {
            let ratio = self.coefficient_density.zip(model.reference_density).map_or(1.0, |(rho, reference)| rho / reference);
            model.k_thrust = kt * ratio;
            model.k_torque = kq * ratio;
        }
        if let Some(damage) = &self.damage {
            for prop in &damage.propellers {
                let model = &mut self.propulsion.motors[self.motors[prop.config.motor_index].model];
                model.k_thrust *= prop.thrust_fraction;
                model.k_torque *= prop.thrust_fraction;
            }
        }
    }

    /// Why the run ended, once the cut-off was reached. An ended flight no longer steps.
    pub fn ended(&self) -> Option<EndReason> {
        self.ended
    }

    /// Stop at the first tick outside a documented bound. Read the refusal
    /// with `try_step` or `range_error`. An ended run cannot be restarted.
    pub fn set_strict_ranges(&mut self, strict: bool) {
        self.ranges.strict = strict;
    }

    pub fn range_error(&self) -> Option<Excursion> {
        self.ranges.stopped
    }

    pub fn range_counts(&self) -> impl Iterator<Item = &RangeCount> {
        self.ranges.counts()
    }

    /// What acted on the body over the last step, by source.
    pub fn loads(&self) -> &StepLoads {
        &self.loads
    }

    /// Starts the rotors at these speeds (rad/s, vehicle motor order), e.g. a
    /// hover trim. Negative or non-finite speeds are refused.
    pub fn set_rotor_speeds(&mut self, omega: &[f64]) -> Result<(), String> {
        if omega.len() != self.motors.len() || !omega.iter().all(|w| w.is_finite() && *w >= 0.0) {
            return Err(format!("give {} rotor speeds, each finite and ≥ 0", self.motors.len()));
        }
        for (m, w) in self.motors.iter().zip(omega) {
            self.state.omega[m.model] = *w;
        }
        Ok(())
    }

    pub fn motor_count(&self) -> usize {
        self.motors.len()
    }

    /// Rotor loads for body rate `omega_body`. With ground effect enabled,
    /// use the last step's rotor sample so it agrees with the applied thrust
    /// and arm torque. Before that sample, use current speeds and free-air thrust.
    pub fn rotor_loads(&self, omega_body: Vector) -> Loads {
        self.last_ground_effect_rotors
            .unwrap_or_else(|| Self::rotor_forces(&self.motors, &self.propulsion, &self.state.omega, |_, _, thrust| (thrust, 1.0)))
            .loads(omega_body)
    }

    /// `adjust` maps a rotor's static thrust to (applied thrust, torque scale).
    fn rotor_forces(
        motors: &[FlightMotor], propulsion: &Propulsion, omega: &[f64],
        mut adjust: impl FnMut(usize, &FlightMotor, f64) -> (f64, f64),
    ) -> RotorForces {
        let mut result = RotorForces {
            thrust: Vector::ZERO, arm: Vector::ZERO, reaction: Vector::ZERO,
            torque: Vector::ZERO, momentum: Vector::ZERO,
        };
        for (i, m) in motors.iter().enumerate() {
            let model = &propulsion.motors[m.model];
            let w = omega[m.model];
            let (thrust, torque_scale) = adjust(i, m, model.thrust(w));
            let thrust = m.axis * thrust;
            let arm = m.arm.cross(thrust);
            let drag = m.axis * (m.spin * model.drag_torque(w) * torque_scale);
            result.thrust += thrust;
            result.arm += arm;
            result.reaction -= drag;
            // Preserve the original sum order for the applied torque and state hash.
            result.torque += arm - drag;
            result.momentum += m.axis * (m.spin * model.j * w);
        }
        result
    }

    /// Per-rotor `rotorAero` effects from the state at the start of the step.
    fn aero_step(
        &mut self, sim: &Simulation, s: &SimState, config: RotorAero, gust_distance: Option<f64>,
        turbulence_start: Option<DrydenState>, flags: &mut WindFlags,
    ) -> AeroStep {
        let [x, y, z, w] = s.quaternion;
        let attitude = Rotation::from_xyzw(x, y, z, w);
        let omega_body = vec(s.angular_velocity_body_radps);
        let rho = self.rotor_air_density;
        let mut out = AeroStep {
            rotors: std::mem::take(&mut self.spare_aero_rotors), added_thrust_n: 0.0,
            drag_force: Vector::ZERO, drag_torque: Vector::ZERO,
        };
        out.rotors.clear();
        out.rotors.reserve(self.motors.len());
        let first = config.dynamic_inflow && self.inflow.is_empty();
        if first {
            self.inflow = vec![0.0; self.motors.len()];
        }
        for (i, motor) in self.motors.iter().enumerate() {
            let model = &self.propulsion.motors[motor.model];
            let omega = self.state.omega[motor.model];
            let static_n = model.thrust(omega);
            let hub = vec(s.com_m) + attitude * motor.arm;
            let mut air = vec(s.linear_velocity_mps) + attitude * omega_body.cross(motor.arm);
            if let Some(wind) = &self.wind {
                let height = hub.z - sim.height_below(hub.x, hub.y).unwrap_or(0.0);
                let turbulence = turbulence_start.zip(wind.turbulence_parameters(height));
                let factors = WindFlags::campus(&mut self.tick_ranges, sim, hub, height, s.time_s, wind.direction());
                match flags.sample_with_turbulence(&mut self.tick_ranges, wind, height, gust_distance, turbulence, factors) {
                    Some((sample, _)) => air -= sample,
                    None => {
                        out.rotors.push((static_n, 1.0));
                        continue;
                    }
                }
            }
            let axis = attitude * motor.axis;
            let axial = air.dot(axis);
            if let Some(c) = config.rotor_drag_ns_per_m_rad.filter(|_| !motor.detached) {
                let force = attitude.inverse() * ((air - axis * axial) * (-c * omega));
                // In the rotor plane of the body, at the hub: r × F once.
                out.drag_force += force;
                out.drag_torque += motor.arm.cross(force);
            }
            if let Some((j, min, max)) = config.advance_sample(axial, omega)
                .filter(|_| !(axial < 0.0 && config.descent && config.blade.is_some() && rho.is_some()))
            {
                self.tick_ranges.observe(Effect::AdvanceRatio, j, min, max, "J");
            }
            let (thrust_ratio, mut torque_scale) = config.advance_ratios(axial, omega);
            let mut thrust = static_n * thrust_ratio;
            if config.interaction && !motor.detached {
                torque_scale *= config.neighbour_torque(self.motors.iter().enumerate()
                    .filter(|(j, other)| *j != i && !other.detached && self.state.omega[other.model] > 0.0
                        && other.axis.dot(motor.axis) > 0.99)
                    .map(|(_, other)| {
                        let apart = other.arm - motor.arm;
                        let above = apart.dot(motor.axis);
                        let lateral = (apart - motor.axis * above).length();
                        let r = config.radius_m;
                        if lateral < 2.0 * r * crate::rotor_aero::NEIGHBOUR_REACH_DIAMETERS {
                            self.tick_ranges.observe(Effect::NeighbourHeight, above.abs() / r, 0.0,
                                crate::rotor_aero::NEIGHBOUR_HEIGHT_R, "radii");
                        }
                        (lateral, above)
                    }));
            }
            if let Some(rho) = rho.filter(|_| config.wall && !motor.detached && omega > 0.0) {
                if let Some(distance) = sim.rotor_walls(hub, crate::rotor_aero::WALL_RANGE_R * config.radius_m) {
                    for &d in distance.iter().flatten() {
                        self.tick_ranges.observe(Effect::Wall, d / config.radius_m,
                            crate::rotor_aero::WALL_NEAREST_R, f64::INFINITY, "radii");
                    }
                    let (pull, tip) = config.wall_loads(rho, omega, &distance);
                    let pull = attitude.inverse() * pull;
                    out.drag_force += pull;
                    out.drag_torque += motor.arm.cross(pull) + attitude.inverse() * tip;
                }
            }
            if let Some(rho) = rho.filter(|_| config.blade.is_some() && !motor.detached) {
                let mut wake = 0.0;
                if config.coaxial {
                    for (j, upper) in self.motors.iter().enumerate() {
                        let apart = upper.arm - motor.arm;
                        let above = apart.dot(motor.axis);
                        // Same-direction discs at least a radius apart.
                        if j == i || upper.detached || above < 0.0 || upper.axis.dot(motor.axis) < 0.99 {
                            continue;
                        }
                        let lateral = (apart - motor.axis * above).length();
                        if config.wake_coverage(lateral) > 0.0
                            && omega > 0.0 && self.state.omega[upper.model] > 0.0
                        {
                            self.tick_ranges.observe(Effect::Coaxial, above / config.radius_m,
                                crate::rotor_aero::COAXIAL_MIN_HEIGHT_R, f64::INFINITY, "radii");
                        }
                        if above < config.radius_m {
                            continue;
                        }
                        let source = &self.propulsion.motors[upper.model];
                        let inflow = config.hover_inflow(rho, source.thrust(self.state.omega[upper.model]));
                        wake += 2.0 * inflow * config.wake_coverage(lateral);
                    }
                }
                let hover = config.hover_inflow(rho, static_n);
                if hover > 0.0 {
                    if config.descent && axial < 0.0 {
                        self.tick_ranges.observe(Effect::Descent, axial / hover,
                            crate::rotor_aero::MIN_DESCENT_RATIO, 0.0, "axial/hover inflow");
                    }
                    if config.dynamic_inflow {
                        let min = if config.descent { crate::rotor_aero::MIN_DESCENT_RATIO } else { 0.0 };
                        self.tick_ranges.observe(Effect::DynamicInflow, axial / hover, min,
                            crate::rotor_aero::MAX_BLADE_CLIMB_RATIO, "axial/hover inflow");
                    }
                }
                let (mut quasi, mut inflow) = config.quasi_steady(rho, omega, static_n * thrust_ratio, hover, axial, wake);
                let edgewise = if config.forward_flight { (air - axis * axial).length() } else { 0.0 };
                if config.forward_flight && omega > 0.0 {
                    self.tick_ranges.observe(Effect::ForwardFlight, edgewise / (omega * config.radius_m), 0.0,
                        crate::rotor_aero::MAX_EDGEWISE_RATIO, "edgewise/tip speed");
                    let drop = config.edgewise_inflow_drop(rho, omega, static_n * thrust_ratio, axial, edgewise);
                    quasi += config.thrust_per_inflow(rho, omega) * drop;
                    inflow -= drop;
                    if edgewise > 0.0 {
                        let ahead = attitude.inverse() * ((air - axis * axial) / edgewise);
                        let mut downwash = 0.0;
                        for (j, front) in self.motors.iter().enumerate() {
                            let apart = motor.arm - front.arm;
                            let above = apart.dot(motor.axis);
                            let downstream = -apart.dot(ahead);
                            if j == i || front.detached || downstream <= 0.0 || front.axis.dot(motor.axis) < 0.99 {
                                continue;
                            }
                            let lateral = (apart - motor.axis * above + ahead * downstream).length();
                            if lateral >= 2.0 * config.radius_m {
                                continue;
                            }
                            let source = &self.propulsion.motors[front.model];
                            let speed = self.state.omega[front.model];
                            let load = source.thrust(speed) * config.advance_ratios(axial, speed).0;
                            if !(speed > 0.0 && load > 0.0) {
                                continue;
                            }
                            self.tick_ranges.observe(Effect::RearWake, above.abs() / config.radius_m, 0.0,
                                crate::rotor_aero::REAR_WAKE_HEIGHT_R, "radii");
                            let induced = config.climb_inflow(rho, load, axial)
                                - config.edgewise_inflow_drop(rho, speed, load, axial, edgewise);
                            downwash += config.rear_wake(induced, axial, edgewise, downstream, lateral, above);
                        }
                        quasi -= (config.thrust_per_inflow(rho, omega) * downwash).min(quasi.max(0.0));
                    }
                }
                thrust = quasi;
                if config.dynamic_inflow {
                    if first {
                        self.inflow[i] = inflow;
                    }
                    let state = &mut self.inflow[i];
                    thrust -= config.thrust_per_inflow(rho, omega) * (*state - inflow);
                    *state = match config.inflow_time_constant(rho, omega, axial, edgewise, inflow) {
                        Some(tau) => *state + (inflow - *state) * -(-sim.config().dt_s / tau).exp_m1(),
                        None => inflow,
                    };
                }
            }
            if config.ceiling && axis.z > 0.0 {
                // Beyond 10 radii the ratio is within 0.04 % of one.
                if let Some(disc) = sim.rotor_ceiling(hub, config.radius_m, 10.0 * config.radius_m) {
                    let extra: f64 = disc.iter().flatten().map(|&d| {
                        if omega > 0.0 && !motor.detached {
                            self.tick_ranges.observe(Effect::Ceiling, d / config.radius_m,
                                crate::rotor_aero::MIN_CEILING_R, f64::INFINITY, "radii");
                        }
                        config.ceiling_ratio(d) - 1.0
                    }).sum();
                    thrust *= 1.0 + extra / disc.len() as f64;
                }
            }
            out.added_thrust_n += thrust - static_n;
            out.rotors.push((thrust, torque_scale));
        }
        out
    }

    fn step_wind(
        &mut self, sim: &Simulation, s: &SimState, dt: f64, gust_distance: Option<f64>, flags: &mut WindFlags,
    ) -> (Vector, Option<Vector>) {
        let Some(wind) = &self.wind else { return (Vector::ZERO, None) };
        let [x, y, z] = s.com_m;
        let height = z - sim.height_below(x, y).unwrap_or(0.0);
        let parameters = wind.turbulence_parameters(height);
        let factors = WindFlags::campus(&mut self.tick_ranges, sim, vec(s.com_m), height, s.time_s, wind.direction());
        let sample = flags.sample_with_turbulence(&mut self.tick_ranges, wind, height, gust_distance, self.turbulence.zip(parameters), factors)
            .unwrap_or((Vector::ZERO, None));
        let airspeed = if self.gust.is_some() || self.turbulence.is_some() {
            flags.sample(&mut self.tick_ranges, wind, height, None).map(|mean| (vec(s.linear_velocity_mps) - mean * factors.0).length())
        } else {
            None
        };
        if let (Some(gust), Some(airspeed)) = (&mut self.gust, airspeed) {
            flags.invalid |= gust.advance(airspeed, dt).is_err();
        }
        if let Some(state) = &mut self.turbulence {
            let distance = airspeed.map(|speed| speed * dt).filter(|ds| ds.is_finite());
            if distance.is_none() {
                flags.invalid = true;
            }
            state.advance(distance.zip(parameters));
        }
        sample
    }

    fn sample_rotors(&mut self, sim: &Simulation, s: &SimState) -> SampledRotors {
        let dt = sim.config().dt_s;
        let omega_body = vec(s.angular_velocity_body_radps);
        let gust_distance = self.gust.as_ref().map(GustState::distance_m);
        let turbulence_start = self.turbulence;
        let mut wind_flags = WindFlags::default();
        let (wind_com, turbulence_com) = self.step_wind(sim, s, dt, gust_distance, &mut wind_flags);
        let aero = sim.rotor_aero()
            .map(|config| self.aero_step(sim, s, config, gust_distance, turbulence_start, &mut wind_flags));
        // (thrust, torque scale) of rotor `i` after `rotorAero`.
        let aerodynamic = |i: usize, thrust: f64| aero.as_ref().map_or((thrust, 1.0), |a| a.rotors[i]);
        let mut ground_status = std::mem::take(&mut self.loads.ground_effect_status);
        let mut added_thrust = 0.0;
        let mut min_axial_thrust_n = f64::INFINITY;
        let ranges = &mut self.tick_ranges;
        let mut adjust_ground = |i: usize, motor: &FlightMotor, thrust: f64| {
            let (thrust, torque_scale) = aerodynamic(i, thrust);
            if let Some(rho) = self.rotor_air_density.filter(|_| !self.rotor_radii.is_empty()) {
                ground_status[i] = RotorGroundEffect::Inactive;
                let [x, y, z, w] = s.quaternion;
                let attitude = Rotation::from_xyzw(x, y, z, w);
                if (attitude * motor.axis).z < 0.0 {
                    return (thrust, torque_scale);
                }
                let hub = vec(s.com_m) + attitude * motor.arm;
                let radius_m = self.rotor_radii[i];
                let footprint = sim.rotor_footprint(hub, radius_m);
                let hub_height_m = match &footprint {
                    // Disc integration replaces this height at every covered sample.
                    Some(disc) => disc.hub_m.unwrap_or(0.0),
                    None => {
                        let Some(top) = sim.support_height_below(hub.x, hub.y, hub.z) else { return (thrust, torque_scale) };
                        hub.z - top
                    }
                };
                let mut air_velocity = vec(s.linear_velocity_mps) + attitude * omega_body.cross(motor.arm);
                if let Some(wind) = &self.wind {
                    // Wind follows terrain even when a mover is closer to the rotor.
                    let height = hub.z - sim.height_below(hub.x, hub.y).unwrap_or(0.0);
                    let turbulence = turbulence_start.zip(wind.turbulence_parameters(height));
                    let factors = WindFlags::campus(ranges, sim, hub, height, s.time_s, wind.direction());
                    let Some((sample, _)) = wind_flags.sample_with_turbulence(ranges, wind, height, gust_distance, turbulence, factors) else {
                        ground_status[i] = RotorGroundEffect::InvalidWind;
                        return (thrust, torque_scale);
                    };
                    air_velocity -= sample;
                }
                let input = RotorInput {
                    hub_height_m, radius_m,
                    horizontal_airspeed_m_s: air_velocity.x.hypot(air_velocity.y),
                    thrust_n: thrust, air_density_kg_m3: rho,
                };
                let result = match &footprint {
                    Some(disc) => disc.effect(&input),
                    None => ground_effect::thrust_ratio(&input).map(Some),
                };
                if matches!(&result, Ok(Some(effect)) if effect.below_tested_range) {
                    let height = footprint.map_or(hub_height_m, |disc| {
                        disc.disc_m.into_iter().flatten().fold(f64::INFINITY, f64::min)
                    });
                    ranges.observe(Effect::Ground, height / radius_m,
                        ground_effect::MIN_HEIGHT_RATIO, f64::INFINITY, "radii");
                }
                let effect = match result {
                    Ok(Some(effect)) => effect,
                    Ok(None) => return (thrust, torque_scale),
                    Err(error) => {
                        ground_status[i] = RotorGroundEffect::InvalidInput(error);
                        return (thrust, torque_scale);
                    }
                };
                let adjusted = effect.ratio * thrust;
                if !adjusted.is_finite() {
                    ground_status[i] = RotorGroundEffect::NonFiniteThrust;
                    return (thrust, torque_scale);
                }
                ground_status[i] = RotorGroundEffect::Applied { below_tested_range: effect.below_tested_range };
                added_thrust += adjusted - thrust;
                (adjusted, torque_scale)
            } else {
                (thrust, torque_scale)
            }
        };
        let rotors = Self::rotor_forces(&self.motors, &self.propulsion, &self.state.omega, |i, motor, thrust| {
            let (axial, scale) = adjust_ground(i, motor, thrust);
            min_axial_thrust_n = min_axial_thrust_n.min(axial);
            (axial, scale)
        });
        SampledRotors { rotors, aero, ground_status, added_thrust, wind_flags, wind_com,
            turbulence_com, min_axial_thrust_n, outside_range: false }
    }

    fn checked_rotors(&mut self, sim: &Simulation, s: &SimState) -> Result<SampledRotors, Excursion> {
        let checkpoint = self.ranges.strict.then(|| (
            self.gust, self.turbulence, self.inflow.clone(), self.loads.ground_effect_status.clone(),
        ));
        let mut sample = self.sample_rotors(sim, s);
        sample.outside_range = match self.ranges.record(&mut self.tick_ranges) {
            Ok(outside) => outside,
            Err(error) => {
                (self.gust, self.turbulence, self.inflow, self.loads.ground_effect_status) =
                    checkpoint.expect("only strict mode refuses a sample");
                return Err(error);
            }
        };
        Ok(sample)
    }

    pub fn last_rotor_output(&self) -> RotorOutput {
        let sample = &self.last_rotor_sample;
        if !sample.sampled { return RotorOutput::default(); }
        let mut force = sample.force;
        let mut min_shaft_power_w = f64::INFINITY;
        let mut shaft_power_w = 0.0;
        for (i, motor) in self.motors.iter().enumerate() {
            let w = sample.omega[motor.model];
            let scale = sample.aero.as_ref().map_or(1.0, |a| a.rotors[i].1);
            let power = sample.torque_coefficients[motor.model] * w * w * scale * w;
            min_shaft_power_w = min_shaft_power_w.min(power);
            shaft_power_w += power;
        }
        if let Some(aero) = &sample.aero {
            force += aero.drag_force;
        }
        RotorOutput {
            force_body_n: arr(force),
            specific_force_z_m_s2: force.z / sample.mass,
            min_axial_thrust_n: sample.min_axial_thrust_n,
            min_shaft_power_w,
            shaft_power_w,
            outside_range: sample.outside_range,
        }
    }

    /// Conditional rotor replay using the ordinary flight load model. Velocity
    /// and angular rate are in body axes, time is from the start of this trace,
    /// and speeds are in vehicle motor order. The caller supplies one row per
    /// simulation timestep and a fresh Flight per segment. The simulation
    /// supplies attitude and geometry. No propulsion or rigid-body integration
    /// is performed. The result contains rotor forces only.
    pub fn replay_rotors(
        &mut self, sim: &Simulation, shaft_radps: &[f64], velocity_body_mps: [f64; 3],
        rates_body_radps: [f64; 3], time_s: f64,
    ) -> Result<RotorOutput, String> {
        if let Some(error) = self.range_error() {
            return Err(error.to_string());
        }
        if !velocity_body_mps.into_iter().chain(rates_body_radps).all(f64::is_finite)
            || !time_s.is_finite() || time_s < 0.0
        {
            return Err("Measured velocity, rates and elapsed time must be finite, with time >= 0".into());
        }
        let mut s = sim.state();
        let [x, y, z, w] = s.quaternion;
        s.linear_velocity_mps = arr(Rotation::from_xyzw(x, y, z, w) * vec(velocity_body_mps));
        s.angular_velocity_body_radps = rates_body_radps;
        s.time_s = time_s;
        let prior = self.ranges.strict.then(|| self.state.omega.clone());
        self.set_rotor_speeds(shaft_radps)?;
        match self.checked_rotors(sim, &s) {
            Ok(sample) => {
                self.loads.ground_effect_status = sample.ground_status;
                self.last_rotor_sample = RotorSample {
                    sampled: true,
                    force: sample.rotors.thrust,
                    mass: self.vehicle_mass,
                    min_axial_thrust_n: sample.min_axial_thrust_n,
                    outside_range: sample.outside_range,
                    omega: self.state.omega.clone(),
                    torque_coefficients: self.propulsion.motors.iter().map(|m| m.k_torque).collect(),
                    aero: sample.aero,
                };
            }
            Err(error) => {
                self.state.omega = prior.expect("only strict mode refuses a sample");
                return Err(error.to_string());
            }
        }
        Ok(self.last_rotor_output())
    }

    /// Advance one fixed step, holding the vehicle-order throttle over it.
    /// A cut-off or strict range refusal stops the flight.
    pub fn step(&mut self, sim: &mut Simulation, throttle: &[f64]) {
        let _ = self.try_step(sim, throttle);
    }

    pub fn try_step(&mut self, sim: &mut Simulation, throttle: &[f64]) -> Result<(), Excursion> {
        if self.ended.is_some() {
            return Ok(());
        }
        let dt = sim.config().dt_s;
        let s = sim.state();
        let omega_body = vec(s.angular_velocity_body_radps);
        if let Some(error) = self.range_error() {
            return Err(error);
        }
        let esc_before = self.ranges.strict.then(|| (self.esc_new, self.escs.clone(), self.throttle.clone()));
        // Rotors already turning at the first step mean a start in flight, not from arming.
        let airborne_start = std::mem::take(&mut self.esc_new) && self.state.omega.iter().all(|w| *w > 0.0);
        for (i, x) in self.throttle.iter_mut().enumerate() {
            let command = throttle.get(i).copied().unwrap_or(0.0);
            self.tick_ranges.observe(Effect::Throttle, command, 0.0, 1.0, "command fraction");
            *x = command.clamp(0.0, 1.0);
            if let Some(esc) = self.escs.get_mut(i) {
                if airborne_start { esc.hold(*x); }
                // Refuses only a non-finite command. Fall back to idle, like no command.
                *x = esc.step(*x, true).or_else(|_| esc.step(0.0, true)).unwrap_or(0.0);
            }
            if *x > 0.0 {
                let map = &self.propulsion.motors[self.motors[i].model].map;
                if let (Some(first), Some(last)) = (map.first(), map.last()) {
                    self.tick_ranges.observe(Effect::ThrottleMap, *x, first[0], last[0], "command fraction");
                }
            }
        }
        let SampledRotors {
            rotors, aero, ground_status, added_thrust, wind_flags, wind_com, turbulence_com,
            min_axial_thrust_n, outside_range,
        } = match self.checked_rotors(sim, &s) {
            Ok(sample) => sample,
            Err(error) => {
                (self.esc_new, self.escs, self.throttle) = esc_before.expect("strict mode");
                return Err(error);
            }
        };
        if !self.rotor_radii.is_empty() || aero.is_some() {
            self.last_ground_effect_rotors = Some(rotors);
        }
        let mut loads = rotors.loads(omega_body);
        let (aero_added, rotor_drag) = aero.as_ref().map_or((0.0, Vector::ZERO), |a| {
            loads.force_body_n += a.drag_force;
            loads.torque_body_nm += a.drag_torque;
            (a.added_thrust_n, a.drag_force)
        });
        let mut spin_up = Vector::ZERO;
        let mut drag_force = Vector::ZERO;
        let snapshot = &mut self.last_rotor_sample;
        snapshot.omega.clone_from(&self.state.omega);
        let before = &snapshot.omega;
        let events = Vec::new();
        // C_P(J) also changes the load the motor turns against, for this step.
        let loaded = &mut snapshot.torque_coefficients;
        loaded.clear();
        loaded.extend(self.propulsion.motors.iter().map(|m| m.k_torque));
        if let Some(a) = &aero {
            for (m, &(_, torque_scale)) in self.motors.iter().zip(&a.rotors) {
                self.propulsion.motors[m.model].k_torque *= torque_scale;
            }
        }
        if let Some(damage) = &mut self.damage {
            for prop in &damage.propellers {
                let i = prop.config.motor_index;
                let m = &self.motors[i];
                let force = prop.unbalance(m.axis, m.spin, damage.rotor_angles[i], before[m.model]);
                if force != Vector::ZERO {
                    loads.force_body_n += force;
                    loads.torque_body_nm += m.arm.cross(force);
                }
            }
            let mut commands = vec![0.0; self.propulsion.motors.len()];
            for (m, &x) in self.motors.iter().zip(&self.throttle) {
                commands[m.model] = x;
            }
            for ((command, model), duty) in commands.into_iter().zip(&self.propulsion.motors).zip(&mut damage.duties) {
                *duty = model.effective_duty(command);
            }
            for (esc, state) in &mut damage.escs {
                let m = &self.motors[esc.motor_index];
                let duty = &mut damage.duties[m.model];
                *duty = state.duty(esc, *duty, before[m.model]);
            }
            // A rotor that came off is not driven: only physics removes it, the controller is not told.
            for m in self.motors.iter().filter(|m| m.detached) { damage.duties[m.model] = 0.0; }
            self.propulsion.step_duties(&mut self.state, &damage.duties, dt);
            for m in self.motors.iter().filter(|m| m.detached) { self.state.omega[m.model] = 0.0; }
        } else {
            // Propulsion takes duties in its own (definition) order.
            for (m, &x) in self.motors.iter().zip(&self.throttle) {
                self.duties[m.model] = self.propulsion.motors[m.model].effective_duty(x);
            }
            self.propulsion.step_duties(&mut self.state, &self.duties, dt);
        }
        if aero.is_some() {
            for (model, &k_torque) in self.propulsion.motors.iter_mut().zip(loaded.iter()) {
                model.k_torque = k_torque;
            }
        }
        for m in &self.motors {
            let dw = self.state.omega[m.model] - before[m.model];
            let q = m.axis * (m.spin * self.propulsion.motors[m.model].j * dw / dt);
            loads.torque_body_nm -= q;
            spin_up -= q;
        }
        if let Some((drag, rho)) = &self.drag {
            // Keep the original velocity bits when wind is absent or exactly calm.
            let v = if wind_com == Vector::ZERO { s.linear_velocity_mps } else { arr(vec(s.linear_velocity_mps) - wind_com) };
            let fw = drag.force_world(*rho, s.quaternion, MVec3::new(v[0], v[1], v[2]));
            let fb = rotate_inverse(s.quaternion, fw);
            drag_force = Vector::new(fb.x, fb.y, fb.z);
            loads.force_body_n += drag_force;
        }
        self.loads = StepLoads {
            thrust_body_n: arr(rotors.thrust),
            drag_body_n: arr(drag_force),
            arm_torque_nm: arr(rotors.arm),
            drag_reaction_torque_nm: arr(rotors.reaction),
            spin_up_reaction_torque_nm: arr(spin_up),
            rotor_gyro_torque_nm: arr(-omega_body.cross(rotors.momentum)),
            total_torque_nm: arr(loads.torque_body_nm),
            wind_com_world_mps: arr(wind_com),
            turbulence: turbulence_com.map(|velocity| TurbulenceLoads {
                velocity_world_mps: arr(velocity),
                below_range: wind_flags.turbulence_below_range,
                above_range: wind_flags.turbulence_above_range,
            }),
            ground_effect_added_thrust_n: added_thrust,
            ground_effect_status: ground_status,
            rotor_aero_added_thrust_n: aero_added,
            rotor_drag_body_n: arr(rotor_drag),
            wind_above_range: wind_flags.above_range,
            wind_invalid: wind_flags.invalid,
        };
        snapshot.sampled = true;
        snapshot.force = rotors.thrust;
        snapshot.mass = self.vehicle_mass;
        snapshot.min_axial_thrust_n = min_axial_thrust_n;
        snapshot.outside_range = outside_range;
        if let Some(previous) = std::mem::replace(&mut snapshot.aero, aero) {
            self.spare_aero_rotors = previous.rotors;
        }
        let input = BodyInput { force_body_n: loads.force_body_n, torque_body_nm: loads.torque_body_nm };
        if let Some(damage) = &mut self.damage {
            damage.contacts.points.clear();
            sim.step_with_strikes(&input, Some(&mut damage.contacts));
            let before = std::mem::take(&mut snapshot.omega);
            self.apply_strikes(sim, &s, &before, dt, events);
            self.last_rotor_sample.omega = before;
        } else {
            sim.step(&input);
        }
        if let Some(cutoff) = self.cutoff {
            self.ended = match cutoff {
                Cutoff::VoltageV(v) if self.supply().pack_v <= v => Some(EndReason::VoltageCutoff),
                Cutoff::ChargeMah(q) if self.state.charge_used_c / 3.6 >= q => Some(EndReason::ChargeCutoff),
                _ => None,
            };
        }
        Ok(())
    }

    pub fn motors(&self) -> Vec<MotorReading> {
        self.motors
            .iter()
            .zip(&self.throttle)
            .map(|(m, &throttle)| {
                let model = &self.propulsion.motors[m.model];
                let w = self.state.omega[m.model];
                MotorReading {
                    part_id: m.part_id.clone(),
                    throttle,
                    rpm: w * 60.0 / (2.0 * std::f64::consts::PI),
                    thrust_n: model.thrust(w),
                    drag_torque_nm: model.drag_torque(w),
                }
            })
            .collect()
    }

    /// Winding current at the sampled shaft speed and ESC input voltage.
    /// The motor index is in vehicle order. Board telemetry uses delivered duty
    /// after ESC faults. Keep the historical commanded-duty trace otherwise.
    pub fn winding_current(&self, index: usize, speed_radps: f64, bus_v: f64) -> f64 {
        let i = self.motors[index].model;
        let model = &self.propulsion.motors[i];
        let def = &self.propulsion.definition;
        let duty = match &self.damage {
            Some(damage) if def.board_resistance_ohm.is_some() || def.board_ports_ohm.is_some() => damage.duties[i],
            _ => model.effective_duty(self.throttle[index]),
        };
        model.motor_current(speed_radps, duty * bus_v)
    }

    fn supply(&self) -> crate::propulsion::Supply {
        let duties = self.damage.as_ref().map_or(&self.duties, |damage| &damage.duties);
        self.propulsion.supply_scaled(&self.state.omega, duties, self.propulsion.copper_scale(self.state.board))
    }

    /// One voltage per independent ESC input in vehicle motor order.
    pub fn esc_voltages(&self) -> Option<Vec<f64>> {
        self.propulsion.definition.board_ports_ohm.as_ref()?;
        let ports = self.supply().ports_v?;
        Some(self.motors.iter().map(|m| ports[m.model]).collect())
    }

    pub fn battery(&self) -> BatteryReading {
        let used = self.state.charge_used_c;
        let supply = self.supply();
        BatteryReading {
            voltage_v: supply.pack_v,
            current_a: supply.current_a,
            charge_used_c: used,
            state_of_charge: 1.0 - used / self.propulsion.battery.capacity_c,
            bus_voltage_v: supply.loss_w.map(|_| supply.bus_v),
            board_loss_w: supply.loss_w,
            board_temp_c: self.state.board.map(|h| h.temp_c),
            board_loss_j: self.state.board.map(|h| h.loss_j),
            board_rejected_j: self.state.board.map(|h| h.rejected_j),
            board_thermal_runaway: self.state.board.map(|h| h.runaway),
        }
    }

    fn apply_strikes(&mut self, sim: &mut Simulation, start: &SimState, omega0: &[f64], dt: f64, mut events: Vec<DamageEvent>) {
        let damage = self.damage.as_mut().expect("strike contacts collected");
        let contacts = &damage.contacts.points;
        let mut braking = Vec::new();
        let mut coefficients_changed = false;
        let [x, y, z, w] = start.quaternion;
        let world_to_body = Rotation::from_xyzw(x, y, z, w).inverse();
        let com_velocity_body = world_to_body * vec(start.linear_velocity_mps);
        // Evaluate parts in vehicle order at the end of their free sweep.
        for prop in &mut damage.propellers {
            if contacts.is_empty() { break; }
            let i = prop.config.motor_index;
            let motor = &self.motors[i];
            let w0 = omega0[motor.model];
            let w1 = self.state.omega[motor.model];
            if w0 == 0.0 && w1 == 0.0 { continue; }
            let angle0 = damage.rotor_angles[i];
            let sweep = RotorSweep {
                angle0, angle1: angle0 + 0.5 * (w0 + w1) * dt, omega0: w0, omega1: w1,
                axis: motor.axis, spin: motor.spin, hub: motor.arm, world_to_body, com_velocity_body,
                angular_velocity_body: vec(start.angular_velocity_body_radps),
            };
            let prior_fraction = prop.thrust_fraction;
            let (struck, impulse) = prop.strikes(sweep, contacts, start.time_s, &mut events);
            coefficients_changed |= prop.thrust_fraction != prior_fraction;
            damage.had_strike |= struck;
            if impulse > 0.0 { braking.push((i, impulse)); }
        }
        for (i, motor) in self.motors.iter().enumerate() {
            damage.rotor_angles[i] += 0.5 * (omega0[motor.model] + self.state.omega[motor.model]) * dt;
        }
        let mut reaction = Vector::ZERO;
        for &(i, impulse) in &braking {
            // Impulse form of J dω = -Q_brake dt, limited by the rotor's angular momentum.
            let motor = &self.motors[i];
            let inertia = self.propulsion.motors[motor.model].j;
            let w = &mut self.state.omega[motor.model];
            let absorbed = impulse.min(inertia * *w);
            *w = (inertia * *w - absorbed) / inertia;
            reaction += motor.axis * (motor.spin * absorbed);
        }
        for (esc, state) in &mut damage.escs {
            let m = &self.motors[esc.motor_index];
            let speed = self.state.omega[m.model];
            let decel = (omega0[m.model] - speed) / dt;
            let loaded = braking.iter().any(|&(i, _)| i == esc.motor_index);
            for kind in state.observe(esc, self.throttle[esc.motor_index], speed, decel, loaded).into_iter().flatten() {
                events.push(esc_event(&m.part_id, kind, (start.steps + 1) as f64 * dt, esc, speed, decel, damage.duties[m.model]));
            }
        }
        if damage.needs_impact_sample() {
            let to_body = Rotation::from_xyzw(x, y, z, w).inverse();
            let (mut hits, _) = sim.contacts();
            let first = hits.partition_point(|hit| hit.start_s < start.time_s);
            let incoming = &mut hits[first..];
            incoming.sort_by_key(|hit| self.part_ids.iter().position(|id| id == &hit.part_id));
            for hit in incoming {
                let point = to_body * (vec(hit.point_m) - vec(start.position_m));
                damage.structural_impact(hit, point, to_body * vec(hit.normal_world), self.vehicle_mass, &self.part_ids, &mut events);
            }
        }
        let part_index = |event: &DamageEvent| self.part_ids.iter().position(|id| id == &event.part_id).unwrap_or(usize::MAX);
        events.sort_by(|a, b| a.time_s.total_cmp(&b.time_s).then_with(|| part_index(a).cmp(&part_index(b))));
        let (mut parts, mut stopped) = (Vec::new(), Vec::new());
        for event in &events { damage.detaches(event, &self.part_ids, &mut parts, &mut stopped); }
        for event in events { damage.push_event(event); }
        if !parts.is_empty() || !stopped.is_empty() { self.separate(sim, &parts, stopped); }
        if coefficients_changed { self.refresh_coefficients(); }
        if reaction != Vector::ZERO {
            sim.apply_body_angular_impulse(reaction);
            // StepLoads reports the step-average torque, separate from the spring-mass peak impact force.
            self.loads.spin_up_reaction_torque_nm = arr(vec(self.loads.spin_up_reaction_torque_nm) + reaction / dt);
            self.loads.total_torque_nm = arr(vec(self.loads.total_torque_nm) + reaction / dt);
        }
    }

    /// Takes the parts off the vehicle (`Simulation::detach`) and stops the rotors of `stopped` and of
    /// every motor or propeller that came off. The vehicle's mass and CoM changed, so the motor arms
    /// are measured from the new CoM. The controller is not told.
    pub(crate) fn separate(&mut self, sim: &mut Simulation, parts: &[usize], mut stopped: Vec<usize>) {
        for &part in parts {
            if sim.detach(part).is_none() { continue; }
            for (i, m) in self.motors.iter().enumerate() {
                let propeller = self.damage.as_ref().is_some_and(|d| d.propellers.iter().any(|p| p.part_index == Some(part) && p.config.motor_index == i));
                if propeller || m.part_id == self.part_ids[part] { stopped.push(i); }
            }
        }
        for i in stopped {
            let m = &mut self.motors[i];
            m.detached = true;
            self.state.omega[m.model] = 0.0;
        }
        let totals = sim.totals();
        let com = vec(totals.com);
        for m in &mut self.motors { m.arm -= com - self.com_body; }
        self.com_body = com;
        self.vehicle_mass = totals.mass_kg;
    }

    /// Exact bit patterns of the rotor speeds, charge used and optional wind state, appended
    /// to the body's state hash (`Simulation::state_hash_with`).
    pub fn hash_words(&self) -> Vec<u64> {
        let mut words: Vec<u64> = self.state.omega.iter().map(|w| w.to_bits()).collect();
        words.push(self.state.charge_used_c.to_bits());
        if let Some(heat) = &self.state.board {
            words.extend([heat.temp_c, heat.loss_j, heat.rejected_j].map(f64::to_bits));
        }
        words.extend(self.escs.iter().flat_map(Esc::hash_words));
        words.extend(self.inflow.iter().map(|v| v.to_bits()));
        if let Some(gust) = &self.gust {
            words.extend(gust.hash_words());
        }
        if let Some(turbulence) = self.turbulence {
            words.extend(turbulence.hash_words());
        }
        if let Some(damage) = &self.damage {
            words.extend(damage.hash_words());
        }
        words
    }
}

#[cfg(test)]
mod tests;

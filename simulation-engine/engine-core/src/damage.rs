//! Collision damage configuration, propeller strike kinematics and blade failure criterion.
//!
//! Equations and sources:
//! - **Nonuniform cantilever tip stiffness** (`cantilever_stiffness`): by Castigliano's second
//!   theorem for an Euler–Bernoulli beam fixed at `root_r` under a transverse point load at `r`,
//!   the tip deflection per unit force is `∫_{root_r}^{r} (r − x)² / (E · I(x)) dx`, so
//!   `k = 1 / ∫_{root_r}^{r} (r − x)² / (E · I(x)) dx`, integrated in closed form with `I(x)`
//!   piecewise linear between stations (Timoshenko & Gere, *Mechanics of Materials*, 4th ed., §9.7).
//! - **Rayleigh effective mass** (`RAYLEIGH_CANTILEVER_MASS_FACTOR = 33 / 140`): effective tip mass
//!   of a cantilever in its fundamental bending mode, `m_eff = (33 / 140) · m` for the blade mass
//!   from root to contact radius (Lord Rayleigh, *The Theory of Sound*, Vol. I, 1877, §182).
//! - **Spring-mass peak impact force** (`impact_force`): `F = v · √(m_eff · k)`, equating incoming
//!   kinetic energy `½ m_eff v²` to peak elastic strain energy `½ k δ_max²` (Goldsmith, *Impact:
//!   The Theory and Physical Behaviour of Colliding Solids*, Edward Arnold, 1960, ch. 3). Independent
//!   of the simulation step length `dt`.
//! - **Blade bending failure** (`blade_failure`): bending moment at station `x < contact_r` is
//!   `M(x) = F · (contact_r − x)`, checked against flexural capacity `σ · Z(x)`. Fails at the
//!   station with the largest `M / (σ · Z) > 1`; `chipped` is true unless that station is the root.
//! - **Coulomb rotor braking torque** (`braking_torque`): `Q_brake = μ · F_N · r` at contact radius
//!   `r` (Goldstein, *Classical Mechanics*, 3rd ed., ch. 1).

use crate::environment::{ContactEvent, Object, StepContact, StrikeContacts};
use crate::vehicle::vec;
use rapier3d_f64::math::{Rotation, Vector};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::f64::consts::TAU;

/// Maximum damage events retained per run (`collision-damage-plan.md`, "Interfaces fixed up front").
pub const MAX_DAMAGE_EVENTS: usize = 256;

/// Rayleigh cantilever fundamental-mode effective tip mass fraction (Lord Rayleigh, *The Theory of Sound*, 1877, §182).
pub const RAYLEIGH_CANTILEVER_MASS_FACTOR: f64 = 33.0 / 140.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ValueSource {
    Measured,
    Stated,
    Calculated,
    Estimate,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Sourced {
    pub value: f64,
    pub source: ValueSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub low: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub high: Option<f64>,
    pub note: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BladeStation {
    pub r_m: f64,
    pub area_m2: f64,
    pub second_moment_m4: f64,
    pub section_modulus_m3: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PropellerDamage {
    pub part_id: String,
    pub motor_index: usize,
    pub blades: u32,
    pub hub_radius_m: f64,
    pub tip_radius_m: f64,
    pub density_kg_m3: Sourced,
    pub modulus_pa: Sourced,
    pub strength_pa: Sourced,
    pub stations: Vec<BladeStation>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArmDamage {
    pub part_id: String,
    pub motor_index: usize,
    pub root_m: [f64; 3],
    pub tip_m: [f64; 3],
    pub second_moment_m4: f64,
    pub section_modulus_m3: f64,
    pub mass_kg: f64,
    pub modulus_pa: Sourced,
    pub strength_pa: Sourced,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PartDamage {
    pub part_id: String,
    pub holding_force_n: Sourced,
    pub contact_stiffness_n_per_m: Sourced,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hazard_force_n: Option<Sourced>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EscFirmware {
    Am32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EscDamage {
    pub motor_index: usize,
    pub firmware: EscFirmware,
    pub stall_speed_rad_per_s: Sourced,
    pub stall_boost_max: Sourced,
    pub desync_decel_rad_per_s2: Sourced,
    pub desync_throttle_factor: Sourced,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DamageConfig {
    pub propellers: Vec<PropellerDamage>,
    pub arms: Vec<ArmDamage>,
    pub parts: Vec<PartDamage>,
    pub escs: Vec<EscDamage>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DamageKind {
    BladeChipped,
    BladeLost,
    PropellerDestroyed,
    MotorStalled,
    MotorDesync,
    MotorRestarted,
    ArmCracked,
    ArmBroken,
    PartLoosened,
    PartDetached,
    BatteryHazard,
}

impl DamageKind {
    fn tag(self) -> u64 {
        match self {
            Self::BladeChipped => 1,
            Self::BladeLost => 2,
            Self::PropellerDestroyed => 3,
            Self::MotorStalled => 4,
            Self::MotorDesync => 5,
            Self::MotorRestarted => 6,
            Self::ArmCracked => 7,
            Self::ArmBroken => 8,
            Self::PartLoosened => 9,
            Self::PartDetached => 10,
            Self::BatteryHazard => 11,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DamageEvent {
    pub time_s: f64,
    pub part_id: String,
    pub kind: DamageKind,
    pub with: String,
    pub force_n: f64,
    pub limit_n: f64,
    pub detail: BTreeMap<String, f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BladeFailure {
    pub station_r: f64,
    pub lost_mass_kg: f64,
    pub lost_centroid_r: f64,
    pub chipped: bool,
}

#[derive(Clone, Copy)]
enum Bound {
    Positive,
    NonNegative,
    Unit,
}

impl Bound {
    fn check(self, x: f64) -> Result<(), &'static str> {
        if !x.is_finite() {
            return Err("must be finite");
        }
        match self {
            Self::Positive if x <= 0.0 => Err("must be positive"),
            Self::NonNegative if x < 0.0 => Err("cannot be negative"),
            Self::Unit if !(0.0..=1.0).contains(&x) => Err("must be within 0 and 1"),
            _ => Ok(()),
        }
    }
}

fn validate_sourced(s: &Sourced, path: &str, bound: Bound) -> Result<(), String> {
    bound.check(s.value).map_err(|msg| format!("{path}.value: {msg}"))?;
    if s.note.is_empty() {
        return Err(format!("{path}.note: a source note is required"));
    }
    if s.source == ValueSource::Estimate {
        if s.low.is_none() {
            return Err(format!("{path}.low: estimate requires a low bound"));
        }
        if s.high.is_none() {
            return Err(format!("{path}.high: estimate requires a high bound"));
        }
    }
    if let Some(low) = s.low {
        bound.check(low).map_err(|msg| format!("{path}.low: {msg}"))?;
        if low > s.value {
            return Err(format!("{path}.low: must be at most value"));
        }
    }
    if let Some(high) = s.high {
        bound.check(high).map_err(|msg| format!("{path}.high: {msg}"))?;
        if high < s.value {
            return Err(format!("{path}.high: must be at least value"));
        }
    }
    Ok(())
}

impl DamageConfig {
    /// Validates every entry's finiteness, physical bounds, estimate ranges and motor indices.
    pub fn validate(&self, motor_count: usize) -> Result<(), String> {
        for (i, p) in self.propellers.iter().enumerate() {
            let path = format!("propellers[{i}]");
            if p.part_id.is_empty() {
                return Err(format!("{path}.partId: must not be empty"));
            }
            if p.motor_index >= motor_count {
                return Err(format!("{path}.motorIndex: {} is out of range for {motor_count} motors", p.motor_index));
            }
            if p.blades == 0 {
                return Err(format!("{path}.blades: must be at least 1"));
            }
            Bound::NonNegative.check(p.hub_radius_m).map_err(|m| format!("{path}.hubRadiusM: {m}"))?;
            Bound::Positive.check(p.tip_radius_m).map_err(|m| format!("{path}.tipRadiusM: {m}"))?;
            if p.hub_radius_m >= p.tip_radius_m {
                return Err(format!("{path}.tipRadiusM: must be greater than hubRadiusM"));
            }
            validate_sourced(&p.density_kg_m3, &format!("{path}.densityKgM3"), Bound::Positive)?;
            validate_sourced(&p.modulus_pa, &format!("{path}.modulusPa"), Bound::Positive)?;
            validate_sourced(&p.strength_pa, &format!("{path}.strengthPa"), Bound::Positive)?;
            if p.stations.is_empty() {
                return Err(format!("{path}.stations: must not be empty"));
            }
            for (j, st) in p.stations.iter().enumerate() {
                let sp = format!("{path}.stations[{j}]");
                Bound::NonNegative.check(st.r_m).map_err(|m| format!("{sp}.rM: {m}"))?;
                Bound::Positive.check(st.area_m2).map_err(|m| format!("{sp}.areaM2: {m}"))?;
                Bound::Positive.check(st.second_moment_m4).map_err(|m| format!("{sp}.secondMomentM4: {m}"))?;
                Bound::Positive.check(st.section_modulus_m3).map_err(|m| format!("{sp}.sectionModulusM3: {m}"))?;
                if j > 0 && st.r_m <= p.stations[j - 1].r_m {
                    return Err(format!("{sp}.rM: blade stations must increase strictly in radius"));
                }
            }
        }
        for (i, a) in self.arms.iter().enumerate() {
            let path = format!("arms[{i}]");
            if a.part_id.is_empty() {
                return Err(format!("{path}.partId: must not be empty"));
            }
            if a.motor_index >= motor_count {
                return Err(format!("{path}.motorIndex: {} is out of range for {motor_count} motors", a.motor_index));
            }
            if !a.root_m.iter().all(|x| x.is_finite()) {
                return Err(format!("{path}.rootM: must be finite"));
            }
            if !a.tip_m.iter().all(|x| x.is_finite()) {
                return Err(format!("{path}.tipM: must be finite"));
            }
            let len_sq: f64 = a.root_m.iter().zip(&a.tip_m).map(|(r, t)| (t - r).powi(2)).sum();
            if !(len_sq.is_finite() && len_sq > 0.0) {
                return Err(format!("{path}.tipM: arm tip must be distinct from root"));
            }
            Bound::Positive.check(a.second_moment_m4).map_err(|m| format!("{path}.secondMomentM4: {m}"))?;
            Bound::Positive.check(a.section_modulus_m3).map_err(|m| format!("{path}.sectionModulusM3: {m}"))?;
            Bound::Positive.check(a.mass_kg).map_err(|m| format!("{path}.massKg: {m}"))?;
            validate_sourced(&a.modulus_pa, &format!("{path}.modulusPa"), Bound::Positive)?;
            validate_sourced(&a.strength_pa, &format!("{path}.strengthPa"), Bound::Positive)?;
        }
        for (i, p) in self.parts.iter().enumerate() {
            let path = format!("parts[{i}]");
            if p.part_id.is_empty() {
                return Err(format!("{path}.partId: must not be empty"));
            }
            validate_sourced(&p.holding_force_n, &format!("{path}.holdingForceN"), Bound::Positive)?;
            validate_sourced(&p.contact_stiffness_n_per_m, &format!("{path}.contactStiffnessNPerM"), Bound::Positive)?;
            if let Some(hazard) = &p.hazard_force_n {
                validate_sourced(hazard, &format!("{path}.hazardForceN"), Bound::Positive)?;
            }
        }
        for (i, e) in self.escs.iter().enumerate() {
            let path = format!("escs[{i}]");
            if e.motor_index >= motor_count {
                return Err(format!("{path}.motorIndex: {} is out of range for {motor_count} motors", e.motor_index));
            }
            validate_sourced(&e.stall_speed_rad_per_s, &format!("{path}.stallSpeedRadPerS"), Bound::NonNegative)?;
            validate_sourced(&e.stall_boost_max, &format!("{path}.stallBoostMax"), Bound::Unit)?;
            validate_sourced(&e.desync_decel_rad_per_s2, &format!("{path}.desyncDecelRadPerS2"), Bound::Positive)?;
            validate_sourced(&e.desync_throttle_factor, &format!("{path}.desyncThrottleFactor"), Bound::Unit)?;
        }
        Ok(())
    }
}

fn stations_valid(stations: &[BladeStation]) -> bool {
    !stations.is_empty()
        && stations.iter().all(|s| {
            s.r_m.is_finite()
                && s.r_m >= 0.0
                && s.area_m2.is_finite()
                && s.area_m2 > 0.0
                && s.second_moment_m4.is_finite()
                && s.second_moment_m4 > 0.0
                && s.section_modulus_m3.is_finite()
                && s.section_modulus_m3 > 0.0
        })
        && stations.windows(2).all(|w| w[1].r_m > w[0].r_m)
}

fn interp_station(stations: &[BladeStation], x: f64, f: impl Fn(&BladeStation) -> f64) -> f64 {
    let first = &stations[0];
    if x <= first.r_m {
        return f(first);
    }
    for w in stations.windows(2) {
        if x <= w[1].r_m {
            if x == w[0].r_m {
                return f(&w[0]);
            }
            if x == w[1].r_m {
                return f(&w[1]);
            }
            let t = (x - w[0].r_m) / (w[1].r_m - w[0].r_m);
            return f(&w[0]) + t * (f(&w[1]) - f(&w[0]));
        }
    }
    f(&stations[stations.len() - 1])
}

fn breakpoints(stations: &[BladeStation], a: f64, b: f64) -> Vec<f64> {
    let mut pts = Vec::with_capacity(stations.len() + 2);
    pts.push(a);
    for s in stations {
        if s.r_m > a && s.r_m < b {
            pts.push(s.r_m);
        }
    }
    pts.push(b);
    pts
}

/// Closed-form integral `∫_a^b (r − x)² / I(x) dx` for linear `I(x)` from `i_a` to `i_b`.
/// Uses the positive-term midpoint Taylor expansion when `|i_b − i_a| / i_m <= 0.1` to avoid
/// catastrophic cancellation near uniform sections (`i_a ≈ i_b`).
fn segment_compliance(a: f64, b: f64, r: f64, i_a: f64, i_b: f64) -> f64 {
    let l = b - a;
    let d_m = r - 0.5 * (a + b);
    let i_m = 0.5 * (i_a + i_b);
    let eta = (i_b - i_a) / i_m;
    let c = l + d_m * eta;
    if eta.abs() <= 0.1 {
        let half_eta_sq = 0.25 * eta * eta;
        let mut power = 1.0;
        let mut series = 0.0;
        for k in 1..=10 {
            series += power / (4.0 * (2 * k + 1) as f64);
            power *= half_eta_sq;
        }
        (l / i_m) * (d_m * d_m + c * c * series)
    } else {
        let log_term = (i_b / i_a).ln() / eta;
        (l / (i_m * eta * eta)) * (-l * (l + 2.0 * d_m * eta) + c * c * log_term)
    }
}

/// Exact nonuniform-cantilever tip stiffness `1 / ∫_{root_r}^{r} (r − x)² / (E · I(x)) dx`, N/m,
/// with `I(x)` piecewise linear between stations (and held constant outside the station span).
pub fn cantilever_stiffness(stations: &[BladeStation], r: f64, root_r: f64, modulus: f64) -> f64 {
    if !stations_valid(stations)
        || !(r.is_finite() && root_r.is_finite() && modulus.is_finite())
        || r <= root_r
        || modulus <= 0.0
    {
        return 0.0;
    }
    let pts = breakpoints(stations, root_r, r);
    let mut integral = 0.0;
    for w in pts.windows(2) {
        let (a, b) = (w[0], w[1]);
        if b > a {
            let i_a = interp_station(stations, a, |s| s.second_moment_m4);
            let i_b = interp_station(stations, b, |s| s.second_moment_m4);
            integral += segment_compliance(a, b, r, i_a, i_b);
        }
    }
    if integral > 0.0 && integral.is_finite() { modulus / integral } else { 0.0 }
}

/// Undamped spring-mass peak impact force `F = v · √(m_eff · k)`, N (Goldsmith, *Impact*, 1960).
pub fn impact_force(v: f64, m_eff: f64, k: f64) -> f64 {
    if !(v.is_finite() && m_eff.is_finite() && k.is_finite() && v > 0.0 && m_eff > 0.0 && k > 0.0) {
        return 0.0;
    }
    v * (m_eff * k).sqrt()
}

/// Exact volume `∫_a^b A(x) dx` (m³) and first radial moment `∫_a^b x · A(x) dx` (m⁴)
/// for piecewise-linear cross-sectional area `A(x)`.
fn area_volume_and_moment(stations: &[BladeStation], a: f64, b: f64) -> (f64, f64) {
    if b <= a {
        return (0.0, 0.0);
    }
    let pts = breakpoints(stations, a, b);
    let mut volume = 0.0;
    let mut moment = 0.0;
    for w in pts.windows(2) {
        let (x0, x1) = (w[0], w[1]);
        let dx = x1 - x0;
        if dx > 0.0 {
            let a0 = interp_station(stations, x0, |s| s.area_m2);
            let a1 = interp_station(stations, x1, |s| s.area_m2);
            volume += 0.5 * (a0 + a1) * dx;
            moment += (dx / 6.0) * (a0 * (2.0 * x0 + x1) + a1 * (x0 + 2.0 * x1));
        }
    }
    (volume, moment)
}

pub(crate) fn blade_failure_detailed(
    stations: &[BladeStation],
    contact_r: f64,
    v: f64,
    density: f64,
    modulus: f64,
    strength: f64,
) -> Option<(BladeFailure, f64, f64)> {
    if !stations_valid(stations)
        || !(contact_r.is_finite() && v.is_finite() && density.is_finite() && modulus.is_finite() && strength.is_finite())
        || v <= 0.0
        || density <= 0.0
        || modulus <= 0.0
        || strength <= 0.0
    {
        return None;
    }
    let root_r = stations[0].r_m;
    if contact_r <= root_r {
        return None;
    }
    let (vol_to_contact, _) = area_volume_and_moment(stations, root_r, contact_r);
    let m_eff = RAYLEIGH_CANTILEVER_MASS_FACTOR * (density * vol_to_contact);
    let k = cantilever_stiffness(stations, contact_r, root_r, modulus);
    let force_n = impact_force(v, m_eff, k);
    if !(force_n.is_finite() && force_n > 0.0) {
        return None;
    }
    let mut best: Option<(usize, f64, f64)> = None;
    for (idx, station) in stations.iter().enumerate() {
        if station.r_m >= contact_r {
            break;
        }
        let arm_m = contact_r - station.r_m;
        let moment_nm = force_n * arm_m;
        let limit_moment_nm = strength * station.section_modulus_m3;
        let ratio = moment_nm / limit_moment_nm;
        if ratio > 1.0 && best.is_none_or(|(_, best_ratio, _)| ratio > best_ratio) {
            best = Some((idx, ratio, limit_moment_nm / arm_m));
        }
    }
    let (fail_idx, _, limit_n) = best?;
    let station_r = stations[fail_idx].r_m;
    let outer_r = stations[stations.len() - 1].r_m.max(contact_r);
    let (lost_vol, lost_moment) = area_volume_and_moment(stations, station_r, outer_r);
    let lost_mass_kg = density * lost_vol;
    let lost_centroid_r = if lost_vol > 0.0 { lost_moment / lost_vol } else { station_r };
    let chipped = fail_idx != 0;
    Some((
        BladeFailure { station_r, lost_mass_kg, lost_centroid_r, chipped },
        force_n,
        limit_n,
    ))
}

/// Evaluates cantilever blade bending failure for an impact at `contact_r` with relative speed `v` (m/s).
/// Uses `m_eff = (33 / 140) · m(root..contact_r)` and fails at the station with the largest
/// `M / (σ · Z) > 1`. `chipped` is true unless that station is the root (`stations[0]`).
pub fn blade_failure(
    stations: &[BladeStation],
    contact_r: f64,
    v: f64,
    density: f64,
    modulus: f64,
    strength: f64,
) -> Option<BladeFailure> {
    blade_failure_detailed(stations, contact_r, v, density, modulus, strength).map(|(failure, _, _)| failure)
}

/// Crossing rotor angles and blade indices (`0..blades`) sweeping across `contact_angle` between
/// `angle0` and `angle1`, ordered by first crossing time (each blade reported at most once).
pub(crate) fn blade_pass_angles(angle0: f64, angle1: f64, contact_angle: f64, blades: u32) -> Vec<(f64, u32)> {
    if blades == 0
        || !(angle0.is_finite() && angle1.is_finite() && contact_angle.is_finite())
        || angle0 == angle1
    {
        return Vec::new();
    }
    let direction = (angle1 - angle0).signum();
    let mut crossings = Vec::new();
    for b in 0..blades {
        let phase = f64::from(b) * TAU / f64::from(blades);
        let distance = (direction * (contact_angle - phase - angle0)).rem_euclid(TAU);
        // Half-open in time: the preceding step owns a crossing at its endpoint.
        let distance = if distance == 0.0 { TAU } else { distance };
        if distance <= (angle1 - angle0).abs() {
            crossings.push((angle0 + direction * distance, b));
        }
    }
    crossings.sort_by(|a, b| (direction * a.0).total_cmp(&(direction * b.0)).then_with(|| a.1.cmp(&b.1)));
    crossings
}

/// Indices of the blades (`0..blades`) sweeping across `contact_angle` between `angle0` and `angle1`,
/// ordered by first crossing time (each blade reported at most once).
pub fn blade_passes(angle0: f64, angle1: f64, contact_angle: f64, blades: u32) -> Vec<u32> {
    blade_pass_angles(angle0, angle1, contact_angle, blades).into_iter().map(|(_, b)| b).collect()
}

/// Coulomb kinetic friction braking torque `μ · F_N · r` (N·m) on a spinning rotor at radius `r` (m).
pub fn braking_torque(friction: f64, normal_force: f64, r: f64) -> f64 {
    if !(friction.is_finite() && normal_force.is_finite() && r.is_finite() && friction > 0.0 && normal_force > 0.0 && r > 0.0) {
        return 0.0;
    }
    friction * r * normal_force
}

// ---------------------------------------------------------------------------
// Per-flight damage state managed by `Flight` (engine-core/src/flight.rs)

/// Blade-element thrust at constant lift coefficient is proportional to ∫c(r)r² dr
/// (Leishman, Principles of Helicopter Aerodynamics, ch. 3). The equivalent symmetric
/// section has thickness 2I/Z and chord A/thickness. Interpolate chord between stations.
pub fn thrust_fraction(stations: &[BladeStation], lost: &[(u32, f64)], blades: u32) -> f64 {
    if blades == 0 || stations.len() < 2 || lost.is_empty() { return 1.0; }
    let chord = |s: &BladeStation| s.area_m2 * s.section_modulus_m3 / (2.0 * s.second_moment_m4);
    let integral = |end: f64| stations.windows(2).take_while(|w| w[0].r_m < end).map(|w| {
        let a = w[0].r_m;
        let b = end.min(w[1].r_m);
        let ca = chord(&w[0]);
        let cb = ca + (chord(&w[1]) - ca) * ((b - a) / (w[1].r_m - a));
        // Simpson's rule is exact for the cubic integrand.
        (b - a) / 6.0 * (ca * a * a + 0.5 * (ca + cb) * (a + b).powi(2) + cb * b * b)
    }).sum::<f64>();
    let full = integral(stations.last().unwrap().r_m);
    let mut retained = f64::from(blades);
    // Multiple losses on one blade describe the innermost surviving cut.
    for blade in 0..blades {
        if let Some(end) = lost.iter().filter(|(i, _)| *i == blade).map(|(_, r)| *r).reduce(f64::min) {
            retained -= 1.0 - integral(end) / full;
        }
    }
    (retained / f64::from(blades)).clamp(0.0, 1.0)
}

/// Rotating unbalance load (centripetal acceleration rω² times eccentric mass).
pub fn imbalance_force(lost_mass: f64, centroid_r: f64, omega: f64) -> f64 {
    lost_mass * centroid_r * omega.powi(2)
}

// documentation/validation/damage-sources.md: estimates, matrix cracking 0.4–0.8,
// attachment tear-off 1.5–3 times nominal holding force. Neither is a DamageConfig field.
const MATRIX_CRACKING_FRACTION: f64 = 0.6;
const TEAR_OFF_RATIO: f64 = 2.0;

fn arm_impact(arm: &ArmDamage, end_mass: f64, point: Vector, normal: Vector, speed: f64) -> Option<(DamageKind, f64, f64)> {
    let span = vec(arm.tip_m) - vec(arm.root_m);
    let direction = span.normalize();
    let length = (point - vec(arm.root_m)).dot(direction).clamp(0.0, span.length());
    let lever = length * direction.cross(normal).length();
    if lever == 0.0 { return None; }
    // Euler–Bernoulli point load, Rayleigh tip mass, Goldsmith spring-mass impact.
    let stiffness = 3.0 * arm.modulus_pa.value * arm.second_moment_m4 / length.powi(3);
    let force = impact_force(speed, RAYLEIGH_CANTILEVER_MASS_FACTOR * arm.mass_kg + end_mass, stiffness);
    let ultimate = arm.strength_pa.value * arm.section_modulus_m3 / lever;
    if force > ultimate { Some((DamageKind::ArmBroken, force, ultimate)) }
    else if force > MATRIX_CRACKING_FRACTION * ultimate { Some((DamageKind::ArmCracked, force, MATRIX_CRACKING_FRACTION * ultimate)) }
    else { None }
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct EscState {
    stalled: bool,
    desync: bool,
    /// The rotor has been above the stall speed since it last stalled.
    running: bool,
}

impl EscState {
    // AM32 action and limits: documentation/validation/damage-sources.md. Approximate
    // interval control by a bounded boost proportional to fractional speed deficit.
    // The boost applies to a rotor that is running (or has stalled after running) and is slow with
    // throttle above zero; it never cuts. This follows AM32's separation of startup and stall
    // protection (documentation/validation/damage-sources.md, ESC behaviour): a rotor at rest spins
    // up on its own limited startup power, so adding duty at omega = 0 (no back-EMF) would be a
    // current spike that sags the pack.
    pub(crate) fn duty(&self, esc: &EscDamage, duty: f64, speed: f64) -> f64 {
        if duty == 0.0 { return 0.0; }
        let target = esc.stall_speed_rad_per_s.value;
        let boost = if (self.running || self.stalled) && speed < target { esc.stall_boost_max.value * (1.0 - speed / target) } else { 0.0 };
        (duty + boost).min(1.0) * if self.desync { esc.desync_throttle_factor.value } else { 1.0 }
    }

    /// A stall is a running rotor (one that was above the stall speed) driven below it by an
    /// external load, a strike braking torque. Spin-up from rest and throttle changes are not stalls.
    pub(crate) fn observe(&mut self, esc: &EscDamage, throttle: f64, speed: f64, decel: f64, loaded: bool) -> [Option<DamageKind>; 2] {
        let stall_speed = esc.stall_speed_rad_per_s.value;
        let new_desync = throttle > 0.0 && decel > esc.desync_decel_rad_per_s2.value;
        let recovered = speed > stall_speed && !new_desync;
        let stalling = self.running && speed < stall_speed && loaded && esc.stall_boost_max.value > 0.0 && !self.stalled;
        let transition = if stalling { Some(DamageKind::MotorStalled) }
            else if recovered && (self.stalled || self.desync) { Some(DamageKind::MotorRestarted) }
            else { None };
        let lost_sync = (new_desync && !self.desync).then_some(DamageKind::MotorDesync);
        self.desync = (self.desync || new_desync) && !recovered;
        self.stalled = (self.stalled || stalling) && !recovered;
        if speed > stall_speed { self.running = true; } else if stalling { self.running = false; }
        [transition, lost_sync]
    }
}

#[derive(Debug, Clone)]
pub(crate) struct TrackedPropeller {
    pub(crate) part_index: Option<usize>,
    pub(crate) config: PropellerDamage,
    /// Remaining outer radius per blade; `0.0` when lost at the root.
    pub(crate) blade_outer_r: Vec<f64>,
    pub(crate) destroyed: bool,
    // Combined missing mass, its centroid radius and azimuth in the blade-zero frame.
    imbalance: Option<(f64, f64, f64)>,
    pub(crate) thrust_fraction: f64,
}

/// Free rotor motion during one rigid-body step, before contact impulses are applied.
pub(crate) struct RotorSweep {
    pub(crate) angle0: f64,
    pub(crate) angle1: f64,
    pub(crate) omega0: f64,
    pub(crate) omega1: f64,
    pub(crate) axis: Vector,
    pub(crate) spin: f64,
    pub(crate) hub: Vector,
    pub(crate) world_to_body: Rotation,
    pub(crate) com_velocity_body: Vector,
    pub(crate) angular_velocity_body: Vector,
}

struct BladeHit {
    angle: f64,
    blade: u32,
    radius: f64,
    radial: Vector,
    contact_index: usize,
}

impl TrackedPropeller {
    // Recompute from surviving radii only on fracture. Equal losses on every blade balance exactly.
    fn update_effects(&mut self) {
        let stations = stations_up_to(&self.config.stations, self.config.tip_radius_m);
        let mut cuts = Vec::new();
        let (mut mass, mut x, mut y) = (0.0, 0.0, 0.0);
        for (i, &r) in self.blade_outer_r.iter().enumerate() {
            if r >= self.config.tip_radius_m { continue; }
            cuts.push((i as u32, r));
            let (volume, moment) = area_volume_and_moment(&stations, r.max(stations[0].r_m), self.config.tip_radius_m);
            let (sin, cos) = (TAU * i as f64 / f64::from(self.config.blades)).sin_cos();
            mass += self.config.density_kg_m3.value * volume;
            x += self.config.density_kg_m3.value * moment * cos;
            y += self.config.density_kg_m3.value * moment * sin;
        }
        let balanced = self.config.blades > 1 && self.blade_outer_r.iter().all(|r| *r == self.blade_outer_r[0]);
        self.imbalance = (mass > 0.0 && !balanced).then(|| (mass, x.hypot(y) / mass, y.atan2(x)));
        self.thrust_fraction = thrust_fraction(&stations, &cuts, self.config.blades);
    }

    pub(crate) fn unbalance(&self, axis: Vector, spin: f64, angle: f64, omega: f64) -> Vector {
        let Some((mass, radius, phase)) = self.imbalance else { return Vector::ZERO };
        let (sin, cos) = (angle + phase).sin_cos();
        let (e1, e2) = rotor_plane_basis(axis, spin);
        // Remaining mass lies opposite the missing mass (phase + π).
        -(e1 * cos + e2 * sin) * imbalance_force(mass, radius, omega)
    }

    /// Integrating Q = μ F_N r through contact gives angular impulse μ J_N r.
    /// Use the solver's normal impulse directly, including for sustained hub contact.
    pub(crate) fn strikes(&mut self, sweep: RotorSweep, contacts: &[StepContact], time_s: f64, events: &mut Vec<DamageEvent>) -> (bool, f64) {
        let (e1, e2) = rotor_plane_basis(sweep.axis, sweep.spin);
        let mut hits = Vec::new();
        let mut angular_impulse = 0.0;
        let mut struck = false;
        for (contact_index, contact) in contacts.iter().enumerate().filter(|(_, c)| Some(c.part_index) == self.part_index) {
            let from_hub = contact.arm_body - sweep.hub;
            let radial = from_hub - sweep.axis * from_hub.dot(sweep.axis);
            let r = radial.length().min(self.config.tip_radius_m);
            if r < self.config.hub_radius_m {
                angular_impulse += contact.friction * r * contact.impulse_ns;
                struck = true;
                continue;
            }
            if self.destroyed { continue; }
            let azimuth = radial.dot(e2).atan2(radial.dot(e1));
            let crossings = blade_pass_angles(sweep.angle0, sweep.angle1, azimuth, self.config.blades);
            for (first, blade) in crossings {
                let outer = self.blade_outer_r[blade as usize];
                if outer <= 0.0 || r > outer {
                    continue;
                }
                let count = 1.0 + ((sweep.angle1 - first) / TAU).floor();
                for turn in 0..count as usize {
                    hits.push(BladeHit { angle: first + turn as f64 * TAU, blade, radius: r, radial, contact_index });
                }
            }
        }
        // Resolve crossings in time order so a blade broken on one point cannot hit a later one.
        if hits.is_empty() {
            return (struck, angular_impulse);
        }
        let mut pass_counts = vec![0_u64; contacts.len()];
        let mut event_contacts = Vec::new();
        let first_event = events.len();
        hits.sort_by(|a, b| a.angle.total_cmp(&b.angle));
        for BladeHit { angle, blade, radius: r, radial, contact_index } in hits {
            let contact = &contacts[contact_index];
            let outer = self.blade_outer_r[blade as usize];
            if outer <= 0.0 || r > outer {
                continue;
            }
            struck = true;
            if pass_counts[contact_index] == 0 {
                angular_impulse += contact.friction * r * contact.impulse_ns;
            }
            pass_counts[contact_index] += 1;
            // Constant acceleration through the free sweep: ω² = ω₀² + 2α Δθ.
            let fraction = (angle - sweep.angle0) / (sweep.angle1 - sweep.angle0);
            let omega = ((1.0 - fraction) * sweep.omega0.powi(2) + fraction * sweep.omega1.powi(2)).max(0.0).sqrt();
            let velocity = sweep.com_velocity_body + sweep.angular_velocity_body.cross(contact.arm_body)
                + (sweep.axis * (sweep.spin * omega)).cross(radial.normalize_or_zero() * r);
            let speed = if contact.surface_velocity_world == Vector::ZERO {
                velocity.length()
            } else {
                (velocity - sweep.world_to_body * contact.surface_velocity_world).length()
            };
            let stations = stations_up_to(&self.config.stations, outer);
            let Some((failure, force_n, limit_n)) = blade_failure_detailed(&stations, r, speed, self.config.density_kg_m3.value,
                self.config.modulus_pa.value, self.config.strength_pa.value) else { continue };
            self.blade_outer_r[blade as usize] = if failure.chipped { failure.station_r } else { 0.0 };
            let event = DamageEvent {
                time_s, part_id: self.config.part_id.clone(), with: contact.object.label(), force_n, limit_n,
                kind: if failure.chipped { DamageKind::BladeChipped } else { DamageKind::BladeLost },
                detail: BTreeMap::from([
                    ("bladeIndex".into(), f64::from(blade)), ("contactRM".into(), r), ("stationRM".into(), failure.station_r),
                    ("strikeSpeedMps".into(), speed), ("tipSpeedMps".into(), omega * outer), ("limitSpeedMps".into(), speed * (limit_n / force_n)),
                    ("lostMassKg".into(), failure.lost_mass_kg), ("lostCentroidRM".into(), failure.lost_centroid_r),
                ]),
            };
            events.push(event);
            event_contacts.push(contact_index);
            if !self.destroyed && self.blade_outer_r.iter().all(|&r| r == 0.0) {
                self.destroyed = true;
                let mut destroyed = events.last().unwrap().clone();
                destroyed.kind = DamageKind::PropellerDestroyed;
                events.push(destroyed);
                event_contacts.push(contact_index);
            }
        }
        if events.len() != first_event { self.update_effects(); }
        for (event, index) in events[first_event..].iter_mut().zip(event_contacts) {
            let passes = pass_counts[index] as f64;
            event.detail.insert("bladePasses".into(), passes);
            event.detail.insert("impulsePerPassNs".into(), contacts[index].impulse_ns / passes);
        }
        (struck, angular_impulse)
    }
}

pub(crate) fn esc_event(id: &str, kind: DamageKind, time_s: f64, esc: &EscDamage, speed: f64, decel: f64, duty: f64) -> DamageEvent {
    // The triggering quantities are angular speed/deceleration. No force threshold applies.
    DamageEvent { part_id: id.into(), kind, time_s, with: "esc".into(), force_n: 0.0, limit_n: 0.0,
        detail: BTreeMap::from([("speedRadPerS".into(), speed), ("stallSpeedRadPerS".into(), esc.stall_speed_rad_per_s.value),
            ("decelRadPerS2".into(), decel), ("desyncDecelRadPerS2".into(), esc.desync_decel_rad_per_s2.value), ("duty".into(), duty)]) }
}

#[derive(Debug, Clone)]
struct TrackedArm {
    config: ArmDamage,
    end_mass: f64,
    end_parts: Vec<usize>,
    condition: Option<DamageKind>,
}

#[derive(Debug, Clone)]
struct TrackedPart {
    config: PartDamage,
    condition: Option<DamageKind>,
    hazard: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct DamageState {
    pub(crate) contacts: StrikeContacts,
    arms: Vec<TrackedArm>,
    parts: Vec<TrackedPart>,
    structural: Vec<bool>,
    open_impacts: Vec<(usize, Object)>,
    pub(crate) escs: Vec<(EscDamage, EscState)>,
    pub(crate) duties: Vec<f64>,
    pub(crate) propellers: Vec<TrackedPropeller>,
    pub(crate) rotor_angles: Vec<f64>,
    pub(crate) events: Vec<DamageEvent>,
    pub(crate) dropped: u64,
    pub(crate) had_strike: bool,
}

impl DamageState {
    pub(crate) fn new(config: DamageConfig, part_ids: &[String], motor_count: usize) -> Result<Self, String> {
        config.validate(motor_count)?;
        let mut seen_parts = HashSet::new();
        let mut propellers: Vec<TrackedPropeller> = config
            .propellers
            .into_iter()
            .map(|p| {
                if !seen_parts.insert(p.part_id.clone()) {
                    return Err(format!("propeller \"{}\" is listed twice in damage.propellers", p.part_id));
                }
                let part_index = part_ids.iter().position(|id| id == &p.part_id);
                let blade_outer_r = vec![p.tip_radius_m; p.blades as usize];
                Ok(TrackedPropeller { part_index, config: p, blade_outer_r, destroyed: false, imbalance: None, thrust_fraction: 1.0 })
            })
            .collect::<Result<_, String>>()?;
        // Deterministic evaluation order: vehicle part index first (`collision-damage.md` §4).
        propellers.sort_by(|a, b| {
            a.part_index
                .unwrap_or(usize::MAX)
                .cmp(&b.part_index.unwrap_or(usize::MAX))
                .then_with(|| a.config.motor_index.cmp(&b.config.motor_index))
                .then_with(|| a.config.part_id.cmp(&b.config.part_id))
        });
        let mut tracked_parts = vec![false; part_ids.len()];
        for index in propellers.iter().filter_map(|p| p.part_index) {
            tracked_parts[index] = true;
        }
        let mut structural = vec![false; part_ids.len()];
        for part in config.arms.iter().map(|a| &a.part_id).chain(config.parts.iter().map(|p| &p.part_id)) {
            if let Some(i) = part_ids.iter().position(|p| p == part) { structural[i] = true; }
        }
        let arms = config.arms.into_iter().map(|config| TrackedArm { config, end_mass: 0.0, end_parts: Vec::new(), condition: None }).collect();
        let parts = config.parts.into_iter().map(|config| TrackedPart { config, condition: None, hazard: false }).collect();
        let escs = config.escs.into_iter().map(|esc| (esc, EscState::default())).collect();
        Ok(Self {
            structural, arms, parts, escs, duties: vec![0.0; motor_count], open_impacts: Vec::new(),
            contacts: StrikeContacts { tracked_parts, points: Vec::new() },
            propellers,
            rotor_angles: vec![0.0; motor_count],
            events: Vec::new(),
            dropped: 0,
            had_strike: false,
        })
    }

    pub(crate) fn bind_structure(&mut self, part_ids: &[String], masses: &[f64], motor_ids: &[&str]) {
        for arm in &mut self.arms {
            let motor = arm.config.motor_index;
            let motor_part = part_ids.iter().position(|id| id == motor_ids[motor]);
            for i in motor_part.into_iter().chain(self.propellers.iter().filter(|p| p.config.motor_index == motor).filter_map(|p| p.part_index)) {
                if !arm.end_parts.contains(&i) {
                    arm.end_parts.push(i);
                    arm.end_mass += masses[i];
                    self.structural[i] = true;
                }
            }
        }
        for (tracked, structural) in self.contacts.tracked_parts.iter_mut().zip(&self.structural) { *tracked |= *structural; }
        if !self.structural.contains(&true) { self.structural.clear(); }
    }

    // E1 retains the incoming normal speed, including the first speculative impulse.
    // Read its snapshot only when a structural part begins a new contact.
    pub(crate) fn needs_impact_sample(&mut self) -> bool {
        if self.structural.is_empty() { return false; }
        let points = &self.contacts.points;
        self.open_impacts.retain(|(i, object)| points.iter().any(|p| p.part_index == *i && p.object == *object));
        points.iter().any(|p| self.structural[p.part_index] &&
            !self.open_impacts.iter().any(|(i, o)| *i == p.part_index && *o == p.object))
    }

    pub(crate) fn structural_impact(&mut self, hit: &ContactEvent, point: Vector, normal: Vector, mass: f64, ids: &[String], events: &mut Vec<DamageEvent>) {
        let Some(index) = ids.iter().position(|id| *id == hit.part_id) else { return };
        if !self.structural[index] { return; }
        if let Some(p) = self.contacts.points.iter().find(|p| p.part_index == index && p.object.label() == hit.with) {
            self.open_impacts.push((index, p.object.clone()));
        }
        let mut emit = |id: &str, kind, force_n, limit_n| events.push(DamageEvent {
            time_s: hit.start_s, part_id: id.into(), with: hit.with.clone(), kind, force_n, limit_n,
            detail: BTreeMap::from([("normalSpeedMps".into(), hit.normal_speed_mps)]),
        });
        for arm in &mut self.arms {
            if arm.condition == Some(DamageKind::ArmBroken) { continue; }
            let load_point = if hit.part_id == arm.config.part_id { point }
                else if arm.end_parts.contains(&index) { vec(arm.config.tip_m) }
                else { continue };
            if let Some((kind, force, limit)) = arm_impact(&arm.config, arm.end_mass, load_point, normal, hit.normal_speed_mps) {
                if arm.condition != Some(kind) {
                    arm.condition = Some(kind);
                    emit(&arm.config.part_id, kind, force, limit);
                }
            }
        }
        for part in self.parts.iter_mut().filter(|p| p.config.part_id == hit.part_id) {
            let force = impact_force(hit.normal_speed_mps, mass, part.config.contact_stiffness_n_per_m.value);
            let holding = part.config.holding_force_n.value;
            let result = if force > TEAR_OFF_RATIO * holding { Some((DamageKind::PartDetached, TEAR_OFF_RATIO * holding)) }
                else if force > holding { Some((DamageKind::PartLoosened, holding)) } else { None };
            if let Some((kind, limit)) = result {
                if part.condition != Some(DamageKind::PartDetached) && part.condition != Some(kind) {
                    part.condition = Some(kind);
                    emit(&hit.part_id, kind, force, limit);
                }
            }
            if let Some(limit) = &part.config.hazard_force_n {
                if !part.hazard && force > limit.value {
                    part.hazard = true;
                    emit(&hit.part_id, DamageKind::BatteryHazard, force, limit.value);
                }
            }
        }
    }

    /// What an event takes off the vehicle: `armBroken` the arm's motor and propellers and stops its
    /// rotor, `partDetached` the part. Appends part indices to `parts` and motor indices to `stopped`.
    pub(crate) fn detaches(&self, event: &DamageEvent, part_ids: &[String], parts: &mut Vec<usize>, stopped: &mut Vec<usize>) {
        match event.kind {
            DamageKind::ArmBroken => {
                if let Some(arm) = self.arms.iter().find(|a| a.config.part_id == event.part_id) {
                    parts.extend_from_slice(&arm.end_parts);
                    stopped.push(arm.config.motor_index);
                }
            }
            DamageKind::PartDetached => parts.extend(part_ids.iter().position(|id| *id == event.part_id)),
            _ => {}
        }
    }

    pub(crate) fn push_event(&mut self, event: DamageEvent) {
        if self.events.len() >= MAX_DAMAGE_EVENTS {
            self.dropped += 1;
            return;
        }
        self.events.push(event);
    }

    /// Appends damage state words to `Flight::hash_words` only once a strike or damage has occurred,
    /// so flights without contact keep the exact damage-off hash (`damage_on_without_contact_keeps_hash`).
    pub(crate) fn hash_words(&self) -> Vec<u64> {
        if !self.had_strike && self.events.is_empty() && self.dropped == 0 {
            return Vec::new();
        }
        let mut words = Vec::new();
        words.push(self.events.len() as u64);
        words.push(self.dropped);
        for &angle in &self.rotor_angles {
            words.push(angle.to_bits());
        }
        for prop in &self.propellers {
            words.push(u64::from(prop.destroyed));
            for &r in &prop.blade_outer_r {
                words.push(r.to_bits());
            }
        }
        for (_, esc) in &self.escs {
            words.push(u64::from(esc.stalled) | (u64::from(esc.desync) << 1));
        }
        for arm in &self.arms { words.push(arm.condition.map_or(0, DamageKind::tag)); }
        for part in &self.parts {
            words.push(part.condition.map_or(0, DamageKind::tag));
            words.push(u64::from(part.hazard));
        }
        for ev in &self.events {
            words.push(ev.time_s.to_bits());
            words.push(ev.kind.tag());
            words.push(ev.force_n.to_bits());
            words.push(ev.limit_n.to_bits());
        }
        words
    }
}

/// Truncates a blade station table to `[root_r, outer_r]` for an already-chipped blade.
pub(crate) fn stations_up_to(stations: &[BladeStation], outer_r: f64) -> Vec<BladeStation> {
    if stations.is_empty() || outer_r == stations[stations.len() - 1].r_m {
        return stations.to_vec();
    }
    let mut out: Vec<BladeStation> = stations.iter().copied().filter(|s| s.r_m < outer_r).collect();
    if !out.is_empty() {
        out.push(BladeStation {
            r_m: outer_r,
            area_m2: interp_station(stations, outer_r, |s| s.area_m2),
            second_moment_m4: interp_station(stations, outer_r, |s| s.second_moment_m4),
            section_modulus_m3: interp_station(stations, outer_r, |s| s.section_modulus_m3),
        });
    }
    out
}

/// Deterministic orthonormal rotor-plane basis `(e1, spin_e2)` perpendicular to unit thrust `axis`,
/// oriented in the motor's spin direction (`spin = +1` CCW, `-1` CW seen from `+axis`).
pub(crate) fn rotor_plane_basis(axis: Vector, spin: f64) -> (Vector, Vector) {
    let seed = if axis.x.abs() < 0.9 { Vector::X } else { Vector::Y };
    let e1 = (seed - axis * seed.dot(axis)).normalize();
    let e2 = axis.cross(e1);
    (e1, e2 * spin)
}

#[cfg(test)]
mod tests;

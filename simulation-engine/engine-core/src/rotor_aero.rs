//! Opt-in per-rotor aerodynamics (P04 A04.4 and A04.5). Absent, the flight step
//! is unchanged. Each effect has its own switch. None is validated on this
//! project's aircraft; do not combine with `neurobem`, which replaces the axial
//! force with a fit that already contains inflow and drag.
//!
//! SI units. `v` is a velocity of the hub relative to the air. `axial` is its
//! component along the rotor thrust axis (positive = climbing).
//!
//! # Advance ratio (`advanceRatio`)
//!
//! T = C_T(J) ρ n² D⁴ with n in rev/s and J = axial/(nD). The flight applies it
//! as a ratio on the motor's own static curve, T_static · C_T(J)/C_T(0), so J = 0
//! keeps the loaded thrust; torque likewise uses C_P(J)/C_P(0).
//!
//! Data: APC Slow Flyer 10x4.7, UIUC Propeller Data Site volume 1
//! (<https://m-selig.ae.illinois.edu/props/volume-1/propDB-volume-1.html>;
//! J. B. Brandt and M. S. Selig, AIAA 2011-1255; no licence stated, citation
//! requested). Files `apcsf_10x4.7_kt0837_5018.txt` (J 0.115 to 0.576) and
//! `_rd0838_4997.txt` (J 0.604 to 0.782); the J = 0 row is interpolated at
//! 5000 rpm in `_static_kt0835.txt`. Read unchanged from the copy at
//! github.com/pfreitas97/Parser_UIUC_AeroData, commit e95db202.
//! Linear interpolation. Above J = 0.782 the last row is held. For axial < 0
//! (no data) the static value is held, unless `descent` is on. A stopped rotor
//! has zero static thrust, hence zero thrust.
//!
//! # Rotor drag (`rotorDragNsPerMRad`)
//!
//! F = −c ω v_perp at each hub: linear in the in-plane airspeed and proportional
//! to rotor speed (R. Mahony, V. Kumar, P. Corke, "Multirotor Aerial Vehicles",
//! IEEE RAM 19(3), 2012, the rotor drag / blade flapping term). `c` depends on
//! the propeller and has no default.
//!
//! # Dynamic inflow (`dynamicInflow`)
//!
//! The uniform-inflow state of Pitt and Peters (Vertica 5, 1981) with apparent
//! mass (8/3)ρR³: m dv/dt = T − 2ρA(V + v)v, linearised about the quasi-steady
//! inflow v_q, so τ = m / (2ρA(V + 2v_q) + k). Thrust sensitivity to inflow is
//! the linear blade element value k = ∂T/∂U = ρAωRσa/4 (J. G. Leishman,
//! Principles of Helicopter Aerodynamics, 2nd ed., ch. 3). `blade` supplies the
//! solidity σ and lift slope a. T = T_q − k(v − v_q): the steady value is T_q.
//! Checked against the measured climb thrust of the 10x4.7 (σ 0.125, a 5.73),
//! momentum plus k is −3 % at J 0.115, −9 % at 0.231, −21 % at 0.349 and −43 %
//! at 0.460: use it only for axial flow up to about 1.3 v_h.
//!
//! # Forward flight (`forwardFlight`)
//!
//! Air crossing the disc edgewise lowers the induced velocity at a fixed rotor
//! speed, so thrust rises. Glauert's momentum relation (Leishman ch. 2),
//! T = 2ρA v √(V_edge² + (V + v)²), is solved with the blade element line
//! T = T_0 + k(v_0 − v), where T_0 and v_0 are the thrust and inflow without
//! edgewise flow. Nothing is fitted. The axial speed is held at zero in a
//! descent, and the gain then adds to the `descent` change (assumption). Shaft
//! torque is unchanged: at fixed speed NASA measured 1 to 4 % between 6 and 12 m/s.
//! Compared with isolated 24.5 in rotors (NASA/TM-20250004795, 2025) up to an
//! edgewise ratio V_edge/(ωR) of 0.19, the bound that is checked. //!
//! A rotor downstream of another also flies in its wake. The wake sinks by
//! h = z + x(V + v)/V_edge over the downstream distance x to a rotor z above, and
//! adds the downwash w = 2v/(1 + (h/0.55R)²) there, times the share of the disc
//! it covers sideways; thrust falls by k·w. 2v is the momentum far wake
//! (Leishman ch. 2). The decay is fitted to the two-rotor runs of the same NASA
//! report, and four-rotor runs were left out as a test. x was 2.7R in all of
//! them: other spacings follow from the geometry and are not measured. The
//! wake grows in over the first 2R (assumption). All rotors see the air speed
//! of the rotor in the wake. Heights of 0 to 0.57R are checked.
//! In a descent w is also scaled by (V + v)/v, the net downflow through the front
//! disc over its induced velocity, held at zero once air rises through it
//! (assumption). NASA measured no descents. Chosen on the NeuroBEM calibration
//! flights; the 13 test flights were not used.
//!
//! # Vertical descent (`descent`)
//!
//! For −2 ≤ x = axial/v_h ≤ 0, v_i/v_h = 1 − 1.125x − 1.372x² − 1.718x³ −
//! 0.655x⁴ (Leishman's empirical fit to the vortex ring state, reproduced as eq.
//! 2.2 of Flow 3, E7, 2023, doi:10.1017/flo.2022.31; κ = 1 so hover is unchanged).
//! The thrust change at fixed rotor speed, −k(axial + v_i − v_h), is our use of
//! the blade element sensitivity above. v_h in x is the hover inflow of the
//! thrust being made, which rises in a descent, so both are solved together.
//! Below x = −2 (windmill brake) the value at −2 is held. It is a mean value:
//! the unsteadiness of the vortex ring state is not modelled. Compared with 19
//! propellers in oblique wind (Drones 2019, 3, 77, dataset S1); nothing is fitted
//! to them. Sinking faster than 2 v_h at rest, the thrust is still far too high.
//!
//! # Coaxial downwash (`coaxial`)
//!
//! A rotor at least one radius above another, along the lower rotor's axis,
//! leaves a developed wake of radius R/√2 and speed 2v_h (momentum theory,
//! Leishman ch. 2, coaxial rotors). The lower disc sees that speed times the
//! covered area fraction; thrust changes by −k(w + v_i − v_h), where v_i is the
//! momentum-theory induced velocity in a climb at w. The upper rotor is not
//! affected. Coplanar rotors (quad X) get nothing: no data.
//!
//! # Ceiling (`ceiling`)
//!
//! γ = ½ + ½√(1 + (R/d)²/8), d the distance from the disc up to the ceiling
//! (Y. H. Hsiao and P. Chirarattananon, "Ceiling effects for surface locomotion
//! of small rotorcraft", IROS 2018, eq. 9 with α = 1). γ scales thrust for a
//! given power as T ∝ γ^(2/3); the flight uses that ratio at unchanged rotor
//! speed and torque, the same convention as the ground effect. d is held at
//! 0.25R or more (assumption).
//!
//! # Pitch scaling (`pitchToDiameter`)
//!
//! The measured table belongs to one propeller. With this value set, the ratios
//! are read at J · 0.47/(P/D), so the zero-thrust advance ratio moves in
//! proportion to geometric pitch, as for blade sections at a fixed angle to
//! their helix. ASSUMPTION for every other propeller: only the 10x4.7 is checked.
//!
//! # Wall (`wall`)
//!
//! A rotor beside a wall keeps its mean thrust (at most 2 % change on a ducted
//! drone, doi:10.1186/s42774-024-00179-z, and called negligible for coplanar
//! rotors in the literature that study reviews) and is pulled and
//! tipped toward it. C. Paz et al., "Ground, Ceiling and Wall Effect Evaluation
//! of Small Quadcopters in Pressure-controlled Environments", 2024
//! (researchgate.net/publication/383397078), measured vehicle coefficients F/(ρn²D⁴) between 0 and 0.01 and
//! M/(ρn²D⁵) up to 0.018, largest at the closest hub distance of 1.2 R. We take
//! those largest values at 1.2 R, half on each of the two near rotors of a quad,
//! so the result is an upper estimate. ASSUMPTION: e-folding length 0.8 R, which
//! leaves 5 % at 3.6 R (the ducted study puts the reach at about 4 R). The pull
//! is integrated over 16 horizontal directions, so corridors and corners cancel
//! smoothly and a second collider behind a wall adds nothing.
//!
//! # Neighbouring rotors (`interaction`)
//!
//! For parallel rotors within a quarter diameter in height. Mean thrust at fixed
//! speed does not depend on the spacing (W. Zhou et al., "An Experimental
//! Investigation on Rotor-to-Rotor Interactions of Small UAV Propellers", 2017; below
//! 1 % at 2.05 R in Energies 2020, 13, 5995), so only shaft torque changes. For
//! overlapping discs the power factor is 1 + (√2 − 1) m, m the overlapped area
//! fraction (momentum theory, Leishman ch. 2). From near contact to one diameter
//! D. Brazinskas et al. (Aerospace 2016, 3, 32) measured about 3 % extra power
//! per pair, above that theory; the larger of the two is used. ASSUMPTIONS: the
//! 3 % fades linearly to zero at 2 D, and neighbours of one rotor add up. The
//! measured rise in thrust fluctuation at small gaps is not modelled.
//!
//! Not implemented: downwash on the airframe.

use serde::Deserialize;
use rapier3d_f64::math::Vector;
use std::f64::consts::{FRAC_1_SQRT_2, PI, SQRT_2};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub enum PropData {
    #[serde(rename = "apc-sf-10x4.7")]
    ApcSf10x47,
}

/// 10 in = 0.254 m.
const DIAMETER_M: f64 = 0.254;
/// Pitch over diameter of the measured propeller.
const PITCH_RATIO: f64 = 0.47;

/// Horizontal directions sampled for walls.
pub(crate) const WALL_RAYS: usize = 16;
/// Per rotor, half the largest vehicle coefficients measured at 1.2 R.
const WALL_FORCE: f64 = 0.005;
const WALL_MOMENT: f64 = 0.009;
pub(crate) const WALL_NEAREST_R: f64 = 1.2;
const WALL_LENGTH_R: f64 = 0.8;
pub(crate) const WALL_RANGE_R: f64 = 4.0;
const NEIGHBOUR_LOSS: f64 = 0.03;
pub(crate) const NEIGHBOUR_HEIGHT_R: f64 = 0.5;
pub(crate) const NEIGHBOUR_REACH_DIAMETERS: f64 = 2.0;
pub(crate) const COAXIAL_MIN_HEIGHT_R: f64 = 1.0;
pub(crate) const MIN_DESCENT_RATIO: f64 = -2.0;
pub(crate) const MAX_BLADE_CLIMB_RATIO: f64 = 1.3;
/// Highest edgewise ratio in the NASA comparison.
pub(crate) const MAX_EDGEWISE_RATIO: f64 = 0.19;
/// Wake depth at which half the downwash is left, radii; fitted to NASA rotor pairs.
const REAR_WAKE_DEPTH_R: f64 = 0.55;
/// Largest height difference in the NASA rotor groups, radii.
pub(crate) const REAR_WAKE_HEIGHT_R: f64 = 0.57;
pub(crate) const MIN_CEILING_R: f64 = 0.25;

/// [J, C_T, C_P]; provenance in the module header.
const APC_SF_10X47: [[f64; 3]; 24] = [
    [0.000, 0.122929, 0.049670],
    [0.115, 0.1077, 0.0476], [0.143, 0.1038, 0.0472], [0.172, 0.0993, 0.0465],
    [0.199, 0.0953, 0.0459], [0.231, 0.0908, 0.0452], [0.262, 0.0856, 0.0442],
    [0.289, 0.0811, 0.0433], [0.318, 0.0766, 0.0426], [0.349, 0.0709, 0.0413],
    [0.376, 0.0660, 0.0401], [0.408, 0.0597, 0.0383], [0.432, 0.0549, 0.0370],
    [0.460, 0.0486, 0.0351], [0.487, 0.0428, 0.0334], [0.519, 0.0352, 0.0312],
    [0.547, 0.0280, 0.0291], [0.576, 0.0206, 0.0268], [0.604, 0.0125, 0.0242],
    [0.636, 0.0040, 0.0215], [0.661, -0.0032, 0.0191], [0.692, -0.0120, 0.0161],
    [0.719, -0.0198, 0.0134], [0.782, -0.0386, 0.0073],
];

impl PropData {
    /// (C_T, C_P) at advance ratio `j`, held at the first and last rows.
    pub fn coefficients(self, j: f64) -> (f64, f64) {
        let table = &APC_SF_10X47;
        let j = j.clamp(table[0][0], table[table.len() - 1][0]);
        let hi = table.partition_point(|row| row[0] < j).clamp(1, table.len() - 1);
        let [a, b] = [table[hi - 1], table[hi]];
        let u = (j - a[0]) / (b[0] - a[0]);
        (a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u)
    }

    /// Thrust and torque relative to static at the same rotor speed, for the
    /// measured propeller.
    pub fn ratios(self, axial_mps: f64, omega_radps: f64) -> (f64, f64) {
        self.ratios_for(axial_mps, omega_radps, DIAMETER_M, 1.0)
    }

    /// `ratios` for a rotor of `diameter_m`, with J multiplied by `scale`.
    fn ratios_for(self, axial_mps: f64, omega_radps: f64, diameter_m: f64, scale: f64) -> (f64, f64) {
        let n = omega_radps / (2.0 * PI);
        if !(n > 0.0 && axial_mps > 0.0) {
            return (1.0, 1.0);
        }
        let (ct, cp) = self.coefficients(axial_mps / (n * diameter_m) * scale);
        let (ct0, cp0) = self.coefficients(0.0);
        (ct / ct0, cp / cp0)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Blade {
    /// Blade area over disc area.
    pub solidity: f64,
    pub lift_slope_per_rad: f64,
}

/// `environment.rotorAero`.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RotorAero {
    /// Radius of every rotor, m.
    pub radius_m: f64,
    #[serde(default)]
    pub advance_ratio: Option<PropData>,
    #[serde(default)]
    pub pitch_to_diameter: Option<f64>,
    #[serde(default)]
    pub rotor_drag_ns_per_m_rad: Option<f64>,
    /// Needed by `dynamic_inflow`, `forward_flight`, `descent` and `coaxial`.
    #[serde(default)]
    pub blade: Option<Blade>,
    #[serde(default)]
    pub dynamic_inflow: bool,
    #[serde(default)]
    pub forward_flight: bool,
    #[serde(default)]
    pub descent: bool,
    #[serde(default)]
    pub coaxial: bool,
    #[serde(default)]
    pub ceiling: bool,
    #[serde(default)]
    pub wall: bool,
    #[serde(default)]
    pub interaction: bool,
}

impl RotorAero {
    pub fn validate(&self) -> Result<(), String> {
        let positive = |x: f64| x.is_finite() && x > 0.0;
        if !positive(self.radius_m) {
            return Err("radiusM must be a positive number".into());
        }
        if self.pitch_to_diameter.is_some_and(|p| !(0.2..=1.5).contains(&p)) {
            return Err("pitchToDiameter must be in [0.2, 1.5]".into());
        }
        if self.advance_ratio.is_some() && self.pitch_to_diameter.is_none() && (2.0 * self.radius_m - DIAMETER_M).abs() > 1e-3 {
            return Err("advanceRatio apc-sf-10x4.7 needs radiusM 0.127, or pitchToDiameter for another propeller".into());
        }
        if self.rotor_drag_ns_per_m_rad.is_some_and(|c| !positive(c)) {
            return Err("rotorDragNsPerMRad must be a positive number".into());
        }
        if self.blade.is_some_and(|b| !(positive(b.solidity) && positive(b.lift_slope_per_rad))) {
            return Err("blade values must be positive numbers".into());
        }
        if (self.dynamic_inflow || self.forward_flight || self.descent || self.coaxial) && self.blade.is_none() {
            return Err("dynamicInflow, forwardFlight, descent and coaxial need blade".into());
        }
        Ok(())
    }

    pub(crate) fn advance_sample(&self, axial: f64, omega: f64) -> Option<(f64, f64, f64)> {
        self.advance_ratio.filter(|_| omega > 0.0).map(|_| {
            let (diameter, scale) = self.pitch_to_diameter.map_or((DIAMETER_M, 1.0),
                |pitch| (2.0 * self.radius_m, PITCH_RATIO / pitch));
            (axial / (omega / (2.0 * PI) * diameter) * scale,
                APC_SF_10X47[0][0], APC_SF_10X47[APC_SF_10X47.len() - 1][0])
        })
    }

    /// Thrust and torque of this rotor relative to static, at `axial` m/s.
    pub fn advance_ratios(&self, axial: f64, omega: f64) -> (f64, f64) {
        self.advance_ratio.map_or((1.0, 1.0), |data| match self.pitch_to_diameter {
            None => data.ratios(axial, omega),
            Some(pitch) => data.ratios_for(axial, omega, 2.0 * self.radius_m, PITCH_RATIO / pitch),
        })
    }

    /// Pull toward walls, N, and tipping torque about the hub, N·m, both in world
    /// axes. `distance[i]` is measured along direction `wall_direction(i)`.
    pub(crate) fn wall_loads(&self, rho: f64, omega: f64, distance: &[Option<f64>; WALL_RAYS]) -> (Vector, Vector) {
        let near = WALL_NEAREST_R * self.radius_m;
        let reach = WALL_LENGTH_R * self.radius_m;
        let decay = |d: f64| ((near - d.max(near)) / reach).exp();
        // A plane wall at the nearest distance gives exactly the coefficient.
        let plane: f64 = (0..WALL_RAYS).map(|i| wall_direction(i).x).filter(|&c| c > 1e-9).map(|c| c * decay(near / c)).sum();
        let toward = distance.iter().enumerate()
            .filter_map(|(i, d)| d.map(|d| wall_direction(i) * decay(d)))
            .fold(Vector::ZERO, |sum, v| sum + v) / plane;
        let diameter = 2.0 * self.radius_m;
        let unit = rho * (omega / (2.0 * PI)).powi(2) * diameter.powi(4);
        // z × toward turns the top of the vehicle toward the wall.
        (toward * (WALL_FORCE * unit), Vector::Z.cross(toward) * (WALL_MOMENT * unit * diameter))
    }

    /// Torque factor of a rotor from its neighbours at (lateral, axial) offsets.
    pub(crate) fn neighbour_torque(&self, offsets: impl Iterator<Item = (f64, f64)>) -> f64 {
        let r = self.radius_m;
        1.0 + offsets.filter(|&(_, axial)| axial.abs() < NEIGHBOUR_HEIGHT_R * r).map(|(lateral, _)| {
            let theory = (SQRT_2 - 1.0) * overlap(r, r, lateral) / (PI * r * r);
            let spacing = lateral / (2.0 * r);
            theory.max(NEIGHBOUR_LOSS * (NEIGHBOUR_REACH_DIAMETERS - spacing).clamp(0.0, 1.0))
        }).sum::<f64>()
    }

    /// k = ∂T/∂U, N·s/m.
    pub(crate) fn thrust_per_inflow(&self, rho: f64, omega: f64) -> f64 {
        let r = self.radius_m;
        self.blade.map_or(0.0, |b| rho * PI * r * r * omega * r * b.solidity * b.lift_slope_per_rad / 4.0)
    }

    /// Hover induced velocity for `thrust`, m/s.
    pub(crate) fn hover_inflow(&self, rho: f64, thrust: f64) -> f64 {
        (thrust.max(0.0) / (2.0 * rho * PI * self.radius_m * self.radius_m)).sqrt()
    }

    /// Quasi-steady loads using advance-corrected thrust, static hover inflow,
    /// and the downwash from above.
    pub(crate) fn quasi_steady(
        &self, rho: f64, omega: f64, mut thrust: f64, hover: f64, axial: f64, wake: f64,
    ) -> (f64, f64) {
        let slope = self.thrust_per_inflow(rho, omega);
        let momentum = |v: f64, h: f64| {
            -v / 2.0 + (v * v / 4.0 + h * h).sqrt()
        };
        let inflow = if self.descent && axial < 0.0 {
            let made = self.descent_hover_inflow(rho, slope, thrust, hover, axial);
            let v = axial.max(MIN_DESCENT_RATIO * made);
            let induced = descent_inflow(v, made);
            thrust -= slope * (v + induced - hover);
            induced
        } else {
            momentum(axial.max(0.0), self.hover_inflow(rho, thrust))
        };
        if wake > 0.0 {
            thrust -= slope * (wake + momentum(wake, hover) - hover);
        }
        (thrust, inflow)
    }

    /// Hover inflow of the thrust a descending rotor makes, m/s; `thrust` and
    /// `hover` are its values at the same speed in still air.
    fn descent_hover_inflow(&self, rho: f64, slope: f64, thrust: f64, hover: f64, axial: f64) -> f64 {
        if !(thrust > 0.0 && hover > 0.0) {
            return hover;
        }
        let mass_flow = 2.0 * rho * PI * self.radius_m * self.radius_m;
        let residual = |h: f64| {
            let v = axial.max(MIN_DESCENT_RATIO * h);
            mass_flow * h * h - thrust + slope * (v + descent_inflow(v, h) - hover)
        };
        // Rising in h; the net flow is never below −h, which bounds the root.
        let (mut low, mut high) = (0.0, (slope + (slope * slope + 4.0 * mass_flow * (thrust + slope * hover)).sqrt()) / (2.0 * mass_flow));
        for _ in 0..60 {
            let middle = 0.5 * (low + high);
            if residual(middle) > 0.0 { high = middle } else { low = middle }
        }
        0.5 * (low + high)
    }

    /// Induced velocity of a rotor making `thrust` without edgewise flow, m/s.
    pub(crate) fn climb_inflow(&self, rho: f64, thrust: f64, axial: f64) -> f64 {
        let (climb, hover) = (axial.max(0.0), self.hover_inflow(rho, thrust));
        -climb / 2.0 + (climb * climb / 4.0 + hover * hover).sqrt()
    }

    /// Drop of the induced velocity caused by `edgewise` airspeed, m/s, for a
    /// rotor making `thrust` at the same axial speed without it.
    pub(crate) fn edgewise_inflow_drop(&self, rho: f64, omega: f64, thrust: f64, axial: f64, edgewise: f64) -> f64 {
        if !(thrust > 0.0 && edgewise > 0.0) {
            return 0.0;
        }
        let slope = self.thrust_per_inflow(rho, omega);
        let mass_flow = 2.0 * rho * PI * self.radius_m * self.radius_m;
        let climb = axial.max(0.0);
        let start = self.climb_inflow(rho, thrust, axial);
        let mut v = start;
        // The residual is convex and positive at `start`, so Newton falls to the root.
        for _ in 0..20 {
            let through = climb + v;
            let speed = (edgewise * edgewise + through * through).sqrt();
            let residual = mass_flow * v * speed - thrust - slope * (start - v);
            let step = residual / (mass_flow * (speed + v * through / speed) + slope);
            v -= step;
            if step.abs() <= 1e-12 * start {
                break;
            }
        }
        start - v.clamp(0.0, start)
    }

    /// Downwash, m/s, from an upstream rotor with induced velocity `inflow` on a
    /// disc `downstream`, `lateral` and `above` metres from it.
    pub(crate) fn rear_wake(&self, inflow: f64, axial: f64, edgewise: f64, downstream: f64, lateral: f64, above: f64) -> f64 {
        let r = self.radius_m;
        if !(inflow > 0.0 && edgewise > 0.0 && downstream > 0.0) {
            return 0.0;
        }
        let depth = (above + downstream * (axial + inflow) / edgewise) / (REAR_WAKE_DEPTH_R * r);
        let share = overlap(r, r, lateral) / (PI * r * r) * (downstream / (2.0 * r)).min(1.0);
        let sinking = (1.0 + axial / inflow).clamp(0.0, 1.0);
        2.0 * inflow * share * sinking / (1.0 + depth * depth)
    }

    /// Time constant of the inflow state, s; `None` when there is no flow.
    pub(crate) fn inflow_time_constant(&self, rho: f64, omega: f64, axial: f64, edgewise: f64, inflow: f64) -> Option<f64> {
        let r = self.radius_m;
        let (climb, v) = (axial.max(0.0), inflow.max(0.0));
        // d/dv of v √(edgewise² + (climb + v)²).
        let flow = if edgewise > 0.0 {
            let speed = (edgewise * edgewise + (climb + v) * (climb + v)).sqrt();
            speed + v * (climb + v) / speed
        } else {
            climb + 2.0 * v
        };
        let damping = 2.0 * rho * PI * r * r * flow
            + self.thrust_per_inflow(rho, omega);
        (damping > 0.0).then(|| 8.0 / 3.0 * rho * r * r * r / damping)
    }

    /// Fraction of a lower disc inside the wake of a rotor `offset_m` to the side.
    pub(crate) fn wake_coverage(&self, offset_m: f64) -> f64 {
        overlap(self.radius_m * FRAC_1_SQRT_2, self.radius_m, offset_m) / (PI * self.radius_m * self.radius_m)
    }

    /// Ceiling thrust ratio with the ceiling `distance_m` above the disc.
    pub fn ceiling_ratio(&self, distance_m: f64) -> f64 {
        let near = self.radius_m / distance_m.max(MIN_CEILING_R * self.radius_m);
        (0.5 + 0.5 * (1.0 + near * near / 8.0).sqrt()).powf(2.0 / 3.0)
    }
}

/// Horizontal unit vector `i` of the wall sampling, world axes.
pub(crate) fn wall_direction(i: usize) -> Vector {
    let (sin, cos) = (2.0 * PI * i as f64 / WALL_RAYS as f64).sin_cos();
    Vector::new(cos, sin, 0.0)
}

/// Induced velocity for −2v_h ≤ `axial` ≤ 0 (module header), m/s.
pub fn descent_inflow(axial: f64, hover: f64) -> f64 {
    if !(hover > 0.0) {
        return 0.0;
    }
    let x = (axial / hover).clamp(MIN_DESCENT_RATIO, 0.0);
    hover * (1.0 + x * (-1.125 + x * (-1.372 + x * (-1.718 + x * -0.655))))
}

/// Area shared by circles of radii `a` ≤ `b` whose centres are `d` apart.
fn overlap(a: f64, b: f64, d: f64) -> f64 {
    if d >= a + b {
        return 0.0;
    }
    if d <= b - a {
        return PI * a * a;
    }
    let alpha = ((d * d + a * a - b * b) / (2.0 * d * a)).clamp(-1.0, 1.0).acos();
    let beta = ((d * d + b * b - a * a) / (2.0 * d * b)).clamp(-1.0, 1.0).acos();
    a * a * (alpha - (2.0 * alpha).sin() / 2.0) + b * b * (beta - (2.0 * beta).sin() / 2.0)
}

#[cfg(test)]
mod tests;

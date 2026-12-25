//! Optional one-node thermal state of the distribution board in flight.
//!
//! `C dT/dt = P - (T - T_amb)/R_th`, with `R(T) = R20 (1 + α (T - 20 °C))`,
//! α = 0.00393 /K (annealed copper, IEC 60028; the same constant as
//! `COPPER_ALPHA_20C` in `src/domain/electrical.ts`).
//!
//! One node for the whole board: the reduced port matrix Z records the copper
//! shared between outputs, not where that copper sits, so per-path temperatures
//! cannot be assigned to it without breaking reciprocity. With one temperature
//! every Z entry scales by the same factor and Iᵀ Z I is the whole board's loss.
//!
//! The electrical step holds R at the temperature it started with. Its mean
//! loss then drives the exact exponential solution of the linear heat equation,
//! so `loss = C ΔT + rejected` holds to rounding. Holding R lags the feedback
//! by one step: the error in the temperature rise against the continuous
//! constant-current solution is first order, about (α P20 R_th) dt / (2 τ),
//! τ = R_th C. The steady temperature is unaffected.

use serde::{Deserialize, Serialize};

pub const COPPER_ALPHA_20C: f64 = 0.00393;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BoardThermal {
    /// Copper temperature the board resistances were solved at, °C.
    pub solved_temp_c: f64,
    /// Surroundings, also the initial board temperature, °C.
    pub ambient_c: f64,
    /// Board to surroundings, K/W. Depends on airflow; the user's value.
    pub thermal_resistance_k_per_w: f64,
    /// Heat capacity of the copper and laminate, J/K.
    pub heat_capacity_j_per_k: f64,
}

// Only omission disables heating. Reject explicit null like the TS schema.
pub(super) fn deserialize<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<BoardThermal>, D::Error> {
    BoardThermal::deserialize(d).map(Some)
}

fn factor(temp_c: f64) -> f64 {
    1.0 + COPPER_ALPHA_20C * (temp_c - 20.0)
}

impl BoardThermal {
    pub(super) fn valid(&self) -> bool {
        [self.solved_temp_c, self.ambient_c].iter().all(|t| (-50.0..=150.0).contains(t))
            && [self.thermal_resistance_k_per_w, self.heat_capacity_j_per_k].iter().all(|x| x.is_finite() && *x > 0.0)
    }

    /// Resistance at `temp_c` over the resistance the feed was solved at.
    pub fn scale(&self, temp_c: f64) -> f64 {
        factor(temp_c) / factor(self.solved_temp_c)
    }
}

/// Board temperature and energy book-keeping since the start of the flight.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BoardHeat {
    pub temp_c: f64,
    /// Heat generated in the copper, J.
    pub loss_j: f64,
    /// Heat passed to the surroundings, J.
    pub rejected_j: f64,
    /// α P20 R_th ≥ 1 over the last step: at that current, heating outruns
    /// cooling and no equilibrium exists for as long as it is held. Not
    /// latched, so a millisecond spin-up surge is not reported for the flight.
    pub runaway: bool,
}

impl BoardHeat {
    pub(super) fn at(temp_c: f64) -> Self {
        BoardHeat { temp_c, loss_j: 0.0, rejected_j: 0.0, runaway: false }
    }

    /// `loss_w` is the step's mean copper loss at resistance factor `scale`.
    pub(super) fn advance(&mut self, t: &BoardThermal, loss_w: f64, scale: f64, dt: f64) {
        let (r, c) = (t.thermal_resistance_k_per_w, t.heat_capacity_j_per_k);
        // Loss of the same current in copper at 20 °C.
        let p20 = loss_w / (scale * factor(t.solved_temp_c));
        self.runaway = COPPER_ALPHA_20C * p20 * r >= 1.0;
        let rise = self.temp_c - t.ambient_c;
        let decay = -(-dt / (r * c)).exp_m1(); // 1 - exp(-dt/τ)
        let change = (loss_w * r - rise) * decay;
        self.temp_c += change;
        self.loss_j += loss_w * dt;
        // ∫ (T - T_amb)/R_th dt over the same exact solution.
        self.rejected_j += loss_w * dt - c * change;
    }
}

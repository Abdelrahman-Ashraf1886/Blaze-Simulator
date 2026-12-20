//! Optional P03 pack dynamics. The existing electrical model solves ohmic
//! sag at every RK4 stage. Here only open-circuit voltage changes. Loaded
//! voltage is checked before each tick. Depletion latches at the tick end.

use crate::propulsion::{Propulsion, PropulsionState};

/// Linear OCV between empty and the propulsion definition's full voltage.
/// Experimental temperature is diagnostic only.
#[derive(Clone, Copy, Debug)]
pub struct BatteryProfile {
    pub empty_ocv_v: f64,
    pub cutoff_v: f64,
    pub ambient_c: f64,
    pub heat_capacity_j_per_k: f64,
    pub cooling_w_per_k: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cutoff {
    Empty,
    UnderVoltage,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EnergySample {
    /// Start-of-tick OCV. Terminal voltage and signed current are means
    /// over the tick. Charge used, SOC and temperature are end values.
    pub ocv_v: f64,
    pub terminal_v: f64,
    pub current_a: f64,
    pub charge_c: f64,
    pub soc: f64,
    pub temperature_c: f64,
    pub cutoff: Option<Cutoff>,
}

pub struct Battery {
    model: Propulsion,
    state: PropulsionState,
    profile: BatteryProfile,
    full_v: f64,
    temperature_c: f64,
    cutoff: Option<Cutoff>,
}

impl Battery {
    /// Supply a validated propulsion assembly. Simulation starts full.
    pub fn new(model: Propulsion, profile: BatteryProfile) -> Result<Self, &'static str> {
        let b = model.battery;
        if ![
            b.open_circuit_voltage_v,
            b.internal_resistance_ohm,
            b.capacity_c,
            profile.empty_ocv_v,
            profile.cutoff_v,
            profile.heat_capacity_j_per_k,
        ]
        .iter()
        .all(|x| x.is_finite() && *x > 0.)
            || profile.empty_ocv_v > b.open_circuit_voltage_v
            || profile.cutoff_v >= b.open_circuit_voltage_v
            || !profile.ambient_c.is_finite()
            || profile.ambient_c < -273.15
            || !profile.cooling_w_per_k.is_finite()
            || profile.cooling_w_per_k < 0.
        {
            return Err("invalid battery or thermal profile");
        }
        Ok(Self {
            state: model.rest(),
            model,
            profile,
            full_v: b.open_circuit_voltage_v,
            temperature_c: profile.ambient_c,
            cutoff: None,
        })
    }

    pub fn reset(&mut self) {
        self.state = self.model.rest();
        self.model.battery.open_circuit_voltage_v = self.full_v;
        self.temperature_c = self.profile.ambient_c;
        self.cutoff = None;
    }

    pub fn model(&self) -> &Propulsion {
        &self.model
    }

    pub fn state(&self) -> &PropulsionState {
        &self.state
    }

    /// Replace Propulsion::step. Zero duty after cutoff allows rotor
    /// inertia to decay without drawing more charge from the pack.
    pub fn step(&mut self, throttle: &[f64], dt_s: f64) -> Result<EnergySample, &'static str> {
        if throttle.len() != self.model.motors.len() || !throttle.iter().all(|t| t.is_finite()) {
            return Err("expected one finite command per motor");
        }
        let mut duties = self.model.duties(throttle);
        let loaded_v = self.model.pack_voltage_at(&self.state.omega, &duties);
        let cutoff = self.check_load(loaded_v, dt_s)?;
        if cutoff.is_some() {
            duties.fill(0.);
        }
        let mut next = self.state.clone();
        self.model.step_duties(&mut next, &duties, dt_s);
        let capacity = self.model.battery.capacity_c;
        if next.charge_used_c.is_finite() && next.charge_used_c > capacity {
            // Exhaustion can occur inside a tick. Resolve the last powered
            // interval before coasting instead of granting a full extra tick.
            let (mut lo, mut hi) = (0., dt_s);
            for _ in 0..32 {
                let mid = (lo + hi) / 2.;
                next.clone_from(&self.state);
                self.model.step_duties(&mut next, &duties, mid);
                if next.charge_used_c < capacity {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            next.clone_from(&self.state);
            self.model.step_duties(&mut next, &duties, hi);
            duties.fill(0.);
            self.model.step_duties(&mut next, &duties, dt_s - hi);
            next.charge_used_c = capacity;
        }
        self.finish(next, dt_s, cutoff)
    }

    /// Separate simulation of a constant load on stationary rotors.
    pub fn step_load(&mut self, current_a: f64, dt_s: f64) -> Result<EnergySample, &'static str> {
        if !current_a.is_finite() || current_a < 0. || self.state.omega.iter().any(|w| *w != 0.) {
            return Err("constant load needs nonnegative current and stationary rotors");
        }
        let b = self.model.battery;
        let cutoff = self.check_load(
            b.open_circuit_voltage_v - current_a * b.internal_resistance_ohm,
            dt_s,
        )?;
        let mut next = self.state.clone();
        if cutoff.is_none() {
            next.charge_used_c = (next.charge_used_c + current_a * dt_s).min(b.capacity_c);
        }
        self.finish(next, dt_s, cutoff)
    }

    fn check_load(&self, loaded_v: f64, dt: f64) -> Result<Option<Cutoff>, &'static str> {
        if !loaded_v.is_finite() || !dt.is_finite() || dt <= 0. {
            return Err("invalid terminal voltage or timestep");
        }
        Ok(self
            .cutoff
            .or((loaded_v <= self.profile.cutoff_v).then_some(Cutoff::UnderVoltage)))
    }

    fn finish(
        &mut self,
        mut next: PropulsionState,
        dt: f64,
        mut cutoff: Option<Cutoff>,
    ) -> Result<EnergySample, &'static str> {
        let b = self.model.battery;
        let p = self.profile;
        let current = (next.charge_used_c - self.state.charge_used_c) / dt;
        let terminal = b.open_circuit_voltage_v - current * b.internal_resistance_ohm;
        // Integrate the cooling equation for constant tick-average current.
        let heat = current * current * b.internal_resistance_ohm;
        let loss = p.cooling_w_per_k * (self.temperature_c - p.ambient_c);
        let gain = if p.cooling_w_per_k == 0. {
            dt / p.heat_capacity_j_per_k
        } else {
            -(-dt * p.cooling_w_per_k / p.heat_capacity_j_per_k).exp_m1() / p.cooling_w_per_k
        };
        let temperature = self.temperature_c + gain * (heat - loss);
        if !temperature.is_finite()
            || !terminal.is_finite()
            || terminal < 0.
            || !next.omega.iter().all(|w| w.is_finite())
        {
            return Err("invalid integration result");
        }
        // Remove roundoff from repeated fixed-current increments at empty.
        if next.charge_used_c >= b.capacity_c * (1. - 1e-12) {
            next.charge_used_c = b.capacity_c;
            cutoff = Some(Cutoff::Empty);
        }
        // Braking can return energy. Clamp SOC at full.
        next.charge_used_c = next.charge_used_c.clamp(0., b.capacity_c);
        let soc = 1. - next.charge_used_c / b.capacity_c;
        self.model.battery.open_circuit_voltage_v =
            self.full_v - (1. - soc) * (self.full_v - p.empty_ocv_v);
        self.state = next;
        self.temperature_c = temperature;
        self.cutoff = cutoff;
        Ok(EnergySample {
            ocv_v: b.open_circuit_voltage_v,
            terminal_v: terminal,
            current_a: current,
            charge_c: self.state.charge_used_c,
            soc,
            temperature_c: temperature,
            cutoff,
        })
    }
}

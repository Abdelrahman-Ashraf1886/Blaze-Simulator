//! Optional, fixed-tick ESC input conditioning. Feed the result into
//! `Propulsion::step` once per tick. Rotor inertia stays in that model.
use serde::Deserialize;
use std::collections::VecDeque;

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EscConfig {
    /// An input at tick k becomes eligible at k + delay_ticks.
    pub delay_ticks: usize,
    /// Armed minimum throttle, in [0, 1).
    pub idle: f64,
    /// Positive command units per second, independently in each direction.
    pub rise_per_s: f64,
    pub fall_per_s: f64,
}

#[derive(Clone, Debug)]
pub struct Esc {
    queue: VecDeque<f64>,
    idle: f64,
    rise: f64,
    fall: f64,
    output: f64,
}

impl Esc {
    /// One channel per motor. Bound the history to 4096 samples per channel.
    pub fn new(config: EscConfig, dt_s: f64) -> Result<Self, &'static str> {
        let rise = config.rise_per_s * dt_s;
        let fall = config.fall_per_s * dt_s;
        if config.delay_ticks > 4096
            || !(0.0..1.0).contains(&config.idle)
            || [dt_s, rise, fall]
                .iter()
                .any(|x| !x.is_finite() || *x <= 0.)
        {
            return Err("Invalid ESC configuration or timestep");
        }
        Ok(Self {
            queue: vec![config.idle; config.delay_ticks].into(),
            idle: config.idle,
            rise,
            fall,
            output: 0.,
        })
    }

    /// Output and pending commands, for replay hashes.
    pub(crate) fn hash_words(&self) -> impl Iterator<Item = u64> + '_ {
        std::iter::once(self.output).chain(self.queue.iter().copied()).map(f64::to_bits)
    }

    /// Start in flight: the ESC has been holding `command` for longer than its delay.
    pub(crate) fn hold(&mut self, command: f64) {
        let held = command.clamp(self.idle, 1.);
        self.output = held;
        self.queue.iter_mut().for_each(|c| *c = held);
    }

    /// Disarm bypasses delay and clears queued commands. On arming the idle
    /// floor applies immediately. Invalid armed inputs leave state unchanged.
    pub fn step(&mut self, command: f64, armed: bool) -> Result<f64, &'static str> {
        if !armed {
            self.output = 0.;
            self.queue.iter_mut().for_each(|c| *c = self.idle);
            return Ok(0.);
        }
        if !command.is_finite() {
            return Err("ESC command must be finite");
        }
        let requested = command.clamp(self.idle, 1.);
        let target = match self.queue.pop_front() {
            Some(prev) => {
                self.queue.push_back(requested);
                prev
            }
            None => requested,
        };
        let start = self.output.max(self.idle);
        self.output = target.clamp(start - self.fall, start + self.rise);
        Ok(self.output)
    }
}

/// Independent first-order speed reference for model comparison. This is an
/// alternative to the electrical motor integration, with exact zero-order hold.
pub fn reference_omega(
    omega: f64,
    target_rad_s: f64,
    tau_s: f64,
    dt_s: f64,
) -> Result<f64, &'static str> {
    if [omega, target_rad_s, tau_s, dt_s]
        .iter()
        .any(|x| !x.is_finite() || *x < 0.)
        || tau_s <= 0.
        || dt_s <= 0.
    {
        return Err("Invalid first-order speed parameters");
    }
    Ok(omega + (target_rad_s - omega) * -(-dt_s / tau_s).exp_m1())
}

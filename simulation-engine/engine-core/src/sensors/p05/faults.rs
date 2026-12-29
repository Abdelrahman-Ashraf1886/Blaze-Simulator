use super::{isa_altitude, Clock, Event, Mode, Reading, SplitMix64, S, TAU};
use serde::Deserialize;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Sensor {
    Imu,
    Mag,
    Baro,
    Gnss,
    Range,
    Camera,
}

impl From<Reading> for Sensor {
    fn from(reading: Reading) -> Self {
        match reading {
            Reading::Imu { .. } => Self::Imu,
            Reading::Mag { .. } => Self::Mag,
            Reading::Baro { .. } => Self::Baro,
            Reading::Gnss { .. } => Self::Gnss,
            Reading::Range { .. } => Self::Range,
            Reading::Camera { .. } => Self::Camera,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub(super) enum Fault {
    CorrelatedNoise { sensor: Sensor, start_ms: u64, end_ms: u64, sigma: f64, tau_s: f64 },
    ClockSkew { sensor: Sensor, start_ms: u64, end_ms: u64, ppm: f64, #[serde(default)] step_us: f64 },
    Stale { sensor: Sensor, start_ms: u64, end_ms: u64 },
    Dropout { sensor: Sensor, start_ms: u64, end_ms: u64, #[serde(default)] probability: Option<f64> },
    ImuClipping { start_ms: u64, end_ms: u64, accel_limit: f64, gyro_limit: f64 },
    Vibration { start_ms: u64, end_ms: u64, accel_amplitude: f64, gyro_amplitude: f64, frequency_hz: f64,
        #[serde(default)] harmonic: f64 },
    MagInterference { start_ms: u64, end_ms: u64, field_ut: [f64; 3], #[serde(default)] per_amp_ut: [f64; 3] },
    PressureDisturbance { start_ms: u64, end_ms: u64, pressure_pa: f64, #[serde(default)] ramp: bool },
    Multipath { start_ms: u64, end_ms: u64, position_enu_m: [f64; 3], sigma: f64, tau_s: f64,
        #[serde(default)] velocity_enu_mps: [f64; 3], #[serde(default)] grow_accuracy: bool },
}

impl Fault {
    fn key(&self) -> (u64, Sensor, u64, u64) {
        use Fault::*;
        match *self {
            CorrelatedNoise { sensor, start_ms, end_ms, .. } => (0, sensor, start_ms, end_ms),
            ClockSkew { sensor, start_ms, end_ms, .. } => (1, sensor, start_ms, end_ms),
            Stale { sensor, start_ms, end_ms } => (2, sensor, start_ms, end_ms),
            Dropout { sensor, start_ms, end_ms, .. } => (3, sensor, start_ms, end_ms),
            ImuClipping { start_ms, end_ms, .. } => (4, Sensor::Imu, start_ms, end_ms),
            Vibration { start_ms, end_ms, .. } => (5, Sensor::Imu, start_ms, end_ms),
            MagInterference { start_ms, end_ms, .. } => (6, Sensor::Mag, start_ms, end_ms),
            PressureDisturbance { start_ms, end_ms, .. } => (7, Sensor::Baro, start_ms, end_ms),
            Multipath { start_ms, end_ms, .. } => (8, Sensor::Gnss, start_ms, end_ms),
        }
    }

    pub(super) fn validate(mode: Mode, faults: &[Self]) -> Result<(), String> {
        use Fault::*;
        if mode == Mode::Ideal && !faults.is_empty() {
            return Err("faults require a non-ideal sensorSuite mode".into());
        }
        for (i, fault) in faults.iter().enumerate() {
            let (kind, sensor, start, end) = fault.key();
            let error = |message| Err(format!("faults[{i}] {message}"));
            if start >= end {
                return error("needs startMs < endMs");
            }
            if faults[..i].iter().any(|other| {
                let (k, s, a, b) = other.key();
                k == kind && s == sensor && start < b && a < end
            }) {
                return error("overlaps a fault of the same kind on this sensor");
            }
            let finite = |xs: &[f64]| xs.iter().all(|x| x.is_finite());
            let nonnegative = |xs: &[f64]| xs.iter().all(|x| x.is_finite() && *x >= 0.);
            let positive = |x: f64| x.is_finite() && x > 0.;
            let valid = match *fault {
                CorrelatedNoise { sigma, tau_s, .. } => {
                    if sensor == Sensor::Camera {
                        return error("correlatedNoise requires imu, mag, baro, gnss or range");
                    }
                    nonnegative(&[sigma]) && positive(tau_s)
                }
                ClockSkew { ppm, step_us, .. } => finite(&[ppm, step_us]),
                Stale { .. } => true,
                Dropout { probability, .. } => (0. ..=1.).contains(&probability.unwrap_or(1.)),
                ImuClipping { accel_limit, gyro_limit, .. } => {
                    if !positive(accel_limit) || accel_limit >= S.imu.accel.limit
                        || !positive(gyro_limit) || gyro_limit >= S.imu.gyro.limit
                    {
                        return error("imuClipping limits must be positive and below the profile limits");
                    }
                    true
                }
                Vibration { accel_amplitude, gyro_amplitude, frequency_hz, harmonic, .. } =>
                    nonnegative(&[accel_amplitude, gyro_amplitude, harmonic]) && positive(frequency_hz),
                MagInterference { field_ut, per_amp_ut, .. } => finite(&field_ut) && finite(&per_amp_ut),
                PressureDisturbance { pressure_pa, .. } => pressure_pa.is_finite(),
                Multipath { position_enu_m, velocity_enu_mps, sigma, tau_s, .. } =>
                    finite(&position_enu_m) && finite(&velocity_enu_mps) && nonnegative(&[sigma]) && positive(tau_s),
            };
            if !valid {
                return error("has invalid parameters (check finite values, sign and range)");
            }
        }
        Ok(())
    }
}

struct Active {
    fault: Fault,
    rng: SplitMix64,
    wander: Option<[f64; 3]>,
}

impl Active {
    fn noise(&mut self, hz: u32, sigma: f64, tau_s: f64) -> [f64; 3] {
        let [x, y, z, ..] = self.rng.normals();
        let d = -1. / (f64::from(hz) * tau_s);
        let next = match self.wander {
            None => [x, y, z],
            Some(w) => std::array::from_fn(|i| d.exp() * w[i] + (-(2. * d).exp_m1()).sqrt() * [x, y, z][i]),
        };
        self.wander = Some(next);
        next.map(|x| x * sigma)
    }
}

pub(super) struct Fixtures {
    active: Vec<Active>,
    last: [Option<Event>; 6],
}

impl Fixtures {
    pub(super) fn new(faults: Vec<Fault>, seed: u64) -> Self {
        let active = faults.into_iter().map(|fault| {
            let (kind, sensor, start, _) = fault.key();
            let mut root = SplitMix64(seed ^ 0x7330345f6661756c);
            let mut stream = SplitMix64(root.next() ^ (kind << 8) ^ sensor as u64);
            let rng = SplitMix64(stream.next() ^ start);
            Active { fault, rng, wander: None }
        }).collect();
        Self { active, last: [None; 6] }
    }

    fn for_sensor(&mut self, sensor: Sensor, t: u64) -> impl Iterator<Item = &mut Active> {
        self.active.iter_mut().filter(move |f| {
            let (_, s, start, end) = f.fault.key();
            s == sensor && (start..end).contains(&t)
        })
    }

    pub(super) fn pressure(&mut self, t: u64, pressure: f64) -> f64 {
        self.for_sensor(Sensor::Baro, t).find_map(|f| match f.fault {
            Fault::PressureDisturbance { start_ms, end_ms, pressure_pa, ramp } => {
                let fraction = if ramp { (t - start_ms) as f64 / (end_ms - start_ms) as f64 } else { 1. };
                Some(pressure + pressure_pa * fraction)
            }
            _ => None,
        }).unwrap_or(pressure)
    }

    pub(super) fn apply(&mut self, mut event: Event, clock: Clock, amps: f64) -> Option<Event> {
        if self.active.is_empty() {
            return Some(event);
        }
        let sensor = Sensor::from(event.reading);
        let t = event.sample_ms;
        let mut hold = false;
        let mut drop = false;
        let mut clip = None;
        for f in self.for_sensor(sensor, t) {
            match f.fault {
                Fault::ClockSkew { start_ms, ppm, step_us, .. } => {
                    let delta = ((t - start_ms) as f64 * (ppm / 1000.) + step_us).round() as i64;
                    event.device_us = event.device_us.saturating_add(delta);
                }
                Fault::Stale { .. } => hold = true,
                Fault::Dropout { probability, .. } => {
                    let u = (f.rng.next() >> 11) as f64 / (1_u64 << 53) as f64;
                    drop |= u < probability.unwrap_or(1.);
                }
                Fault::ImuClipping { accel_limit, gyro_limit, .. } => clip = Some((accel_limit, gyro_limit)),
                Fault::CorrelatedNoise { sigma, tau_s, .. } => {
                    let noise = f.noise(clock.hz, sigma, tau_s);
                    let add = |x: &mut [f64; 3]| (0..3).for_each(|i| x[i] += noise[i]);
                    match &mut event.reading {
                        Reading::Imu { accel_mps2, .. } => add(accel_mps2),
                        Reading::Mag { field_ut } => add(field_ut),
                        Reading::Baro { pressure_pa, altitude_m } => {
                            *pressure_pa += noise[0];
                            if !(S.baro.limits[0]..=S.baro.limits[1]).contains(pressure_pa) {
                                drop = true;
                            } else if let Some(alt) = isa_altitude(*pressure_pa) {
                                *altitude_m = alt;
                            } else {
                                drop = true;
                            }
                        }
                        Reading::Gnss { fix: Some(fix), .. } => add(&mut fix.position_enu_m),
                        Reading::Range { distance_m, limits_m } => {
                            *distance_m = distance_m.map(|d| d + noise[0])
                                .filter(|d| (limits_m[0]..=limits_m[1]).contains(d));
                        }
                        _ => {}
                    }
                }
                Fault::Vibration { start_ms, accel_amplitude, gyro_amplitude, frequency_hz, harmonic, .. } => {
                    let phase = (t - start_ms) as f64 * (TAU / 1000.) * frequency_hz;
                    let signal = phase.sin() + harmonic * (2. * phase).sin();
                    if let Reading::Imu { accel_mps2, gyro_radps } = &mut event.reading {
                        accel_mps2[0] += accel_amplitude * signal;
                        gyro_radps[0] += gyro_amplitude * signal;
                    }
                }
                Fault::MagInterference { field_ut, per_amp_ut, .. } => {
                    if let Reading::Mag { field_ut: field } = &mut event.reading {
                        for i in 0..3 {
                            field[i] += field_ut[i] + per_amp_ut[i] * amps;
                        }
                    }
                }
                Fault::Multipath { start_ms, position_enu_m, velocity_enu_mps, sigma, tau_s, grow_accuracy, .. } => {
                    let noise = f.noise(clock.hz, sigma, tau_s);
                    let rise = -(-((t - start_ms) as f64) / (1000. * tau_s)).exp_m1();
                    if let Reading::Gnss { fix: Some(fix), .. } = &mut event.reading {
                        for i in 0..3 {
                            fix.position_enu_m[i] += rise * position_enu_m[i] + noise[i];
                            fix.velocity_enu_mps[i] += rise * velocity_enu_mps[i];
                            if grow_accuracy {
                                fix.variance_m2[i] += sigma.powi(2) + (rise * position_enu_m[i]).powi(2);
                            }
                        }
                        if grow_accuracy {
                            fix.velocity_variance_m2ps2 += rise.powi(2) * velocity_enu_mps.iter().map(|x| x*x).sum::<f64>();
                        }
                    }
                }
                Fault::PressureDisturbance { .. } => {}
            }
        }

        if let Some((a, g)) = clip {
            if let Reading::Imu { accel_mps2, gyro_radps } = &mut event.reading {
                *accel_mps2 = accel_mps2.map(|x| x.clamp(-a, a));
                *gyro_radps = gyro_radps.map(|x| x.clamp(-g, g));
            }
        }
        if drop {
            return None;
        }
        let last = &mut self.last[sensor as usize];
        if hold {
            let old = (*last)?;
            return Some(Event { id: event.id, delivery_ms: event.delivery_ms, ..old });
        }
        if !matches!(event.reading, Reading::Gnss { fix: None, .. } | Reading::Range { distance_m: None, .. }) {
            *last = Some(event);
        }
        Some(event)
    }
}


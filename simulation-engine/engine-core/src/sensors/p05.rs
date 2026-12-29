//! Opt-in Alamein suite for the external plant. All dynamics use ENU/FLU.
//! Call once per 1 ms physics tick. Consumers share the same acquisitions.
mod faults;
mod profile;
pub use faults::Sensor;
use faults::{Fault, Fixtures};
use super::{isa_altitude, isa_pressure, specific_force};
use crate::{
    airflow::{campus_distance_m, engineering_distance_m},
    sim::{SimConfig, SimState, Simulation, DEFAULT_DT_S},
    turbulence::SplitMix64,
};
use profile::{Axis, Clock, S};
use rapier3d_f64::math::{Rotation, Vector};
use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_2, TAU};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Ideal,
    Calibrated,
    /// P06 synthetic precision receiver. All other instruments use P05 calibration.
    Reference,
    /// P05 calibration with a time-correlated GNSS position error and the GNSS
    /// shadow of every registered building. Same CEP as `Calibrated`.
    Receiver,
    /// `Receiver` with a fixed RTK solution (corrections from a base station).
    Rtk,
    Faulted,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(try_from = "RawConfig")]
pub struct Config {
    pub mode: Mode,
    pub seed: u32,
    /// Vehicle number in a shared world. Each entity gets its own noise from the same seed.
    pub entity: u32,
    /// Camera triggers at `numerator / denominator` Hz. Off when absent.
    pub camera: Option<CameraRate>,
    faults: Vec<Fault>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawConfig {
    mode: Mode,
    seed: u32,
    #[serde(default)]
    entity: u32,
    camera_hz: Option<CameraRate>,
    #[serde(default)]
    faults: Vec<Fault>,
}

impl TryFrom<RawConfig> for Config {
    type Error = String;
    fn try_from(raw: RawConfig) -> Result<Self, Self::Error> {
        Fault::validate(raw.mode, &raw.faults)?;
        Ok(Self { mode: raw.mode, seed: raw.seed, entity: raw.entity, camera: raw.camera_hz, faults: raw.faults })
    }
}

impl Config {
    pub fn new(mode: Mode, seed: u32) -> Self {
        Self { mode, seed, entity: 0, camera: None, faults: Vec::new() }
    }
}

/// A rate that need not divide 1 kHz, such as 30 or 30000/1001 Hz.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(try_from = "[u32; 2]")]
pub struct CameraRate([u32; 2]);

impl TryFrom<[u32; 2]> for CameraRate {
    type Error = &'static str;
    fn try_from([num, den]: [u32; 2]) -> Result<Self, Self::Error> {
        if num == 0 || den == 0 || u64::from(num) > 1000 * u64::from(den) {
            return Err("cameraHz needs [numerator, denominator] for a rate above 0 and up to 1000 Hz");
        }
        Ok(Self([num, den]))
    }
}

impl CameraRate {
    /// Frame `k` is due on the first step at or after `k / rate` seconds, k = 1, 2, … There is no
    /// frame at t = 0. Deadlines come from the frame number, so rounding never accumulates.
    /// Returns the frame and how many microseconds after its deadline the step falls.
    fn due(self, step: u64) -> Option<(u64, u32)> {
        let [num, den] = self.0.map(u128::from);
        let frame = |step: u64| u128::from(step) * num / (1000 * den);
        let k = frame(step);
        (step > 0 && k > frame(step - 1))
            .then(|| (k as u64, (u128::from(step) * 1000 - k * den * 1_000_000 / num) as u32))
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
pub struct Fix {
    pub position_enu_m: [f64; 3],
    pub velocity_enu_mps: [f64; 3],
    pub variance_m2: [f64; 3],
    pub velocity_variance_m2ps2: f64,
    pub hdop: f64,
    pub vdop: f64,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(tag = "sensor", rename_all = "lowercase")]
pub enum Reading {
    Imu {
        accel_mps2: [f64; 3],
        gyro_radps: [f64; 3],
    },
    Mag {
        field_ut: [f64; 3],
    },
    Baro {
        pressure_pa: f64,
        altitude_m: f64,
    },
    Gnss {
        satellites: u8,
        fix: Option<Fix>,
    },
    Range {
        distance_m: Option<f64>,
        limits_m: [f64; 2],
    },
    /// Shutter trigger. The renderer must return the image with this frame number and `sample_ms`.
    Camera {
        frame: u64,
        late_us: u32,
    },
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
pub struct Event {
    pub id: u64,
    pub sample_ms: u64,
    pub device_us: i64,
    pub delivery_ms: u64,
    #[serde(flatten)]
    pub reading: Reading,
}

pub struct Suite {
    mode: Mode,
    camera: Option<CameraRate>,
    altitude_origin_m: f64,
    // Independent streams in order of accel, gyro, mag, pressure, range, GNSS
    // and the slow GNSS error.
    rng: [SplitMix64; 7],
    accel_walk: [f64; 3],
    gyro_walk: [f64; 3],
    pressure: Option<f64>,
    /// `Receiver` only: slow position error in standard deviations, ENU.
    gnss_wander: Option<[f64; 3]>,
    recovery: f64,
    outage_ms: Option<[u64; 3]>,
    next_id: u64,
    queue: Vec<Event>,
    fixtures: Fixtures,
}

fn quant(x: f64, step: f64) -> f64 {
    (x / step).round() * step
}
fn contains([lo, hi]: [f64; 2], value: f64) -> bool {
    (lo..=hi).contains(&value)
}

fn instrument(
    p: &Axis,
    hz: f64,
    rng: &mut SplitMix64,
    walk: &mut [f64; 3],
    raw: Vector,
    vibration: f64,
) -> Vector {
    let white = rng.normals();
    let drift = rng.normals();
    let sigma = p.density * (hz / 2.).sqrt();
    Vector::from_array(std::array::from_fn(|i| {
        walk[i] += p.walk * drift[i] / hz.sqrt();
        let x = raw[i] + p.bias[i] + walk[i] + sigma * white[i] + p.vibration_per_amp * vibration;
        quant(x, p.resolution).clamp(-p.limit, p.limit)
    }))
}

impl Suite {
    pub fn new(config: Config, altitude_origin_m: f64) -> Self {
        let mut seed = SplitMix64(u64::from(config.seed) | u64::from(config.entity) << 32);
        Self {
            mode: config.mode,
            camera: config.camera,
            altitude_origin_m,
            fixtures: Fixtures::new(config.faults, seed.0),
            rng: std::array::from_fn(|_| SplitMix64(seed.next())),
            accel_walk: [0.; 3],
            gyro_walk: [0.; 3],
            pressure: None,
            gnss_wander: None,
            recovery: 0.,
            outage_ms: None,
            next_id: 1,
            queue: Vec::new(),
        }
    }

    /// Ramp to full multipath, lose the fix, then use the normal recovery curve.
    /// All boundaries refer to acquisition time, before the GNSS delivery delay.
    pub fn set_gnss_outage(&mut self, times: [u64; 3]) -> Result<(), &'static str> {
        let [ramp, loss, restore] = times;
        if self.mode == Mode::Ideal || !(ramp < loss && loss < restore) {
            return Err("gnssOutageMs needs non-ideal sensors and ramp < loss < restore");
        }
        self.outage_ms = Some(times);
        Ok(())
    }

    fn emit(&mut self, step: u64, clock: Clock, reading: Reading, current_a: f64) {
        let id = self.next_id;
        self.next_id += 1;
        let mut delay = clock.delay_ms;
        if self.mode == Mode::Faulted && matches!(reading, Reading::Range { .. }) {
            let index = step / (1000 / u64::from(clock.hz));
            if index.is_multiple_of(S.range.fault_drop_every) {
                return;
            }
            delay = S.range.fault_delay_ms;
        }
        let ideal = self.mode == Mode::Ideal;
        let event = Event {
            id,
            sample_ms: step,
            device_us: (step * 1000) as i64 + if ideal { 0 } else { clock.offset_us },
            delivery_ms: step + if ideal { 0 } else { delay },
            reading,
        };
        self.queue.extend(self.fixtures.apply(event, clock, current_a));
    }

    /// Drain after each physics step or after a batch. The caller knows its
    /// actual receipt time, which need not equal the scheduled release.
    pub fn drain(&mut self, now_ms: u64, out: &mut Vec<Event>) {
        let start = out.len();
        self.queue.retain(|e| {
            if e.delivery_ms <= now_ms {
                out.push(*e);
                false
            } else {
                true
            }
        });
        out[start..].sort_unstable_by_key(|e| (e.delivery_ms, e.id));
    }

    pub fn tick(&mut self, before: SimState, sim: &Simulation, current_a: f64) {
        let after = sim.state();
        let range = &S.range;
        let hit = if range.clock.due(after.steps) {
            sim.mounted_range_m(
                Vector::from_array(range.mount.position_m),
                range.mount.rotation() * Vector::X,
                range.limits[1],
                range.min_cosine,
            )
        } else {
            None
        };
        self.observe(before, after, sim.config(), current_a, hit);
        if let Some((frame, late_us)) = self.camera.and_then(|rate| rate.due(after.steps)) {
            self.emit(after.steps, Clock { hz: 1000, delay_ms: 0, offset_us: 0 },
                Reading::Camera { frame, late_us }, current_a);
        }
    }

    /// Sample recorded physics states without re-running the plant. Range takes the recorded hit.
    pub fn observe(
        &mut self,
        before: SimState,
        after: SimState,
        config: SimConfig,
        current_a: f64,
        hit: Option<f64>,
    ) {
        debug_assert_eq!(config.dt_s, DEFAULT_DT_S);
        let t = after.steps;
        let ideal = self.mode == Mode::Ideal;
        let v = Vector::from_array;
        let body = Rotation::from_array(after.quaternion);
        let position = |mount| v(after.position_m) + body * v(mount);
        let imu = &S.imu;
        if imu.clock.due(t) {
            let mut accel = v(specific_force(before, after, imu.mount.position_m, config));
            let mut gyro = v(after.angular_velocity_body_radps);
            if !ideal {
                let hz = f64::from(imu.clock.hz);
                let vibration = current_a.abs() * (TAU * imu.vibration_hz * after.time_s).sin();
                let r = imu.mount.rotation();
                accel = r * instrument(
                    &imu.accel,
                    hz,
                    &mut self.rng[0],
                    &mut self.accel_walk,
                    r.inverse() * accel,
                    vibration,
                );
                gyro = r * instrument(
                    &imu.gyro,
                    hz,
                    &mut self.rng[1],
                    &mut self.gyro_walk,
                    r.inverse() * gyro,
                    vibration,
                );
            }
            self.emit(
                t,
                imu.clock,
                Reading::Imu {
                    accel_mps2: accel.to_array(),
                    gyro_radps: gyro.to_array(),
                },
                current_a,
            );
        }
        let mag = &S.mag;
        if mag.clock.due(t) {
            let mut field = body.inverse() * v(mag.field_enu);
            if !ideal {
                let distance = engineering_distance_m(position(mag.mount.position_m)).abs();
                let metal = (1. - distance / mag.metal_reach_m).max(0.);
                let r = mag.mount.rotation();
                let raw = r.inverse()
                    * (field + v(mag.motor_flu_per_amp) * current_a + v(mag.metal_flu) * metal);
                let noise = self.rng[2].normals();
                field = r * v(std::array::from_fn(|i| {
                    quant(raw[i] + mag.sigma * noise[i], mag.resolution)
                        .clamp(-mag.limit, mag.limit)
                }));
            }
            self.emit(
                t,
                mag.clock,
                Reading::Mag {
                    field_ut: field.to_array(),
                },
                current_a,
            );
        }
        let b = &S.baro;
        if b.clock.due(t) {
            let altitude = self.altitude_origin_m + position(b.mount.position_m).z;
            if let Some(mut pressure_pa) = isa_pressure(altitude) {
                if !ideal {
                    pressure_pa = self.fixtures.pressure(t, pressure_pa);
                    let alpha = 1. - (-1. / (f64::from(b.clock.hz) * b.time_constant_s)).exp();
                    let last = self.pressure.unwrap_or(pressure_pa);
                    let filtered = last + alpha * (pressure_pa - last);
                    self.pressure = Some(filtered);
                    pressure_pa = quant(
                        filtered + b.bias + b.sigma * self.rng[3].normals()[0],
                        b.resolution,
                    );
                }
                if contains(b.limits, pressure_pa) {
                    if let Some(altitude_m) = isa_altitude(pressure_pa) {
                        self.emit(
                            t,
                            b.clock,
                            Reading::Baro {
                                pressure_pa,
                                altitude_m,
                            },
                            current_a,
                        );
                    }
                }
            } else {
                self.pressure = None;
            }
        }
        let gps = &S.gnss;
        if gps.clock.due(t) {
            let point = position(gps.mount.position_m);
            let velocity = v(after.linear_velocity_mps)
                + v(after.angular_velocity_radps).cross(point - v(after.com_m));
            let reading = self.gnss(t, point, velocity);
            self.emit(t, gps.clock, reading, current_a);
        }
        let range = &S.range;
        if range.clock.due(t) {
            let valid = |d: &f64| contains(range.limits, *d);
            let noise = self.rng[4].normals()[0];
            let distance_m = hit
                .filter(valid)
                .map(|d| {
                    if ideal {
                        d
                    } else {
                        quant(d + range.sigma * noise, range.resolution)
                    }
                })
                .filter(valid);
            self.emit(
                t,
                range.clock,
                Reading::Range {
                    distance_m,
                    limits_m: range.limits,
                },
                current_a,
            );
        }
    }

    /// Sample GNSS in isolation for a receiver bench replay.
    pub fn observe_gnss(&mut self, sample_ms: u64, antenna_enu_m: [f64; 3], velocity_enu_mps: [f64; 3]) {
        let reading = self.gnss(sample_ms, Vector::from_array(antenna_enu_m), Vector::from_array(velocity_enu_mps));
        self.emit(sample_ms, S.gnss.clock, reading, 0.);
    }

    /// Unit-variance first-order Gauss–Markov step, exact for any sample rate:
    /// x ← φ x + √(1 - φ²) n, φ = exp(-dt/τ). Starts in the stationary state.
    fn wander(&mut self) -> [f64; 3] {
        let p = &S.gnss;
        let [a, b, c, ..] = self.rng[6].normals();
        let n = [a, b, c];
        let decay = -1. / (f64::from(p.clock.hz) * p.correlation_time_s);
        let next = match self.gnss_wander {
            None => n,
            Some(x) => std::array::from_fn(|i| decay.exp() * x[i] + (-(2. * decay).exp_m1()).sqrt() * n[i]),
        };
        self.gnss_wander = Some(next);
        next
    }

    fn gnss(&mut self, t: u64, point: Vector, velocity: Vector) -> Reading {
        let p = &S.gnss;
        let ideal = self.mode == Mode::Ideal;
        let receiver = matches!(self.mode, Mode::Receiver | Mode::Rtk);
        let distance = if receiver { campus_distance_m(point) } else { engineering_distance_m(point) };
        // The satellite geometry and atmosphere drift on while the fix is lost.
        let wander = receiver.then(|| self.wander());
        let mut ramp = 0_f64;
        let mut lost = false;
        if let Some([start, loss, restore]) = self.outage_ms {
            lost = (loss..restore).contains(&t);
            if (start..loss).contains(&t) {
                ramp = (t - start) as f64 / (loss - start) as f64;
            }
        }
        if lost || (!ideal && distance <= 0.)
            || !contains(p.altitude_limits_m, point.z + self.altitude_origin_m)
            || velocity.length() > p.speed_limit_mps
        {
            self.recovery = 1.;
            return Reading::Gnss {
                satellites: 0,
                fix: None,
            };
        }
        let exposure = if ideal {
            0.
        } else {
            (1. - distance / p.facade_m).clamp(0., 1.)
        };
        let severity = exposure.max(self.recovery).max(ramp);
        self.recovery = (self.recovery - 1. / (p.recovery_s * f64::from(p.clock.hz))).max(0.);
        let scale = if ideal { 0. } else { 1. + severity * 2. };
        let [xy, vertical, speed] = if self.mode == Mode::Reference {
            // Per-axis standard deviations in metres and m/s, not measured hardware.
            [0.05, 0.08, 0.02]
        } else if self.mode == Mode::Rtk {
            [p.rtk_cep_m / (2. * LN_2).sqrt(), p.rtk_vertical_sigma_m, p.speed_sigma_mps]
        } else {
            [p.cep_m / (2. * LN_2).sqrt(), p.vertical_sigma_m, p.speed_sigma_mps]
        };
        let sigma = [xy, xy, vertical].map(|x| x * scale);
        let speed_sigma = speed * scale;
        let rng = &mut self.rng[5];
        let noise = rng.normals();
        let drift = rng.normals();
        let sample = |x, delta, step| if ideal { x } else { quant(x + delta, step) };
        // White jitter with a slow error of variance sigma², or white sigma alone.
        let jitter = if self.mode == Mode::Rtk { p.rtk_jitter_m } else { p.jitter_m } * scale;
        let error = |i: usize| match wander {
            Some(w) => sigma[i] * w[i] + jitter * noise[i],
            None => sigma[i] * noise[i],
        };
        let fix = Fix {
            position_enu_m: std::array::from_fn(|i| {
                sample(
                    point[i],
                    error(i) + severity * p.multipath_enu_m[i],
                    p.resolution_m,
                )
            }),
            velocity_enu_mps: std::array::from_fn(|i| {
                sample(
                    velocity[i],
                    speed_sigma * drift[i] + severity * p.multipath_enu_mps[i],
                    p.resolution_mps,
                )
            }),
            variance_m2: sigma.map(|s| if receiver { s * s + jitter * jitter } else { s * s }),
            velocity_variance_m2ps2: speed_sigma * speed_sigma,
            hdop: 1. + severity * 4.,
            vdop: 1.5 + severity * 5.,
        };
        Reading::Gnss {
            satellites: 12 - (severity * 7.).round() as u8,
            fix: Some(fix),
        }
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod outage_tests {
    use super::*;

    #[test]
    fn scheduled_loss_uses_acquisition_clock_and_recovers_without_reboot() {
        let new = |mode| Suite::new(Config::new(mode, 42), 0.);
        let mut suite = new(Mode::Calibrated);
        assert!(new(Mode::Ideal).set_gnss_outage([0, 100, 200]).is_err());
        assert!(suite.set_gnss_outage([0, 100, 100]).is_err());
        suite.set_gnss_outage([100, 300, 500]).unwrap();
        let mut sample = |t| match suite.gnss(t, Vector::ZERO, Vector::ZERO) {
            Reading::Gnss { satellites, fix } => (satellites, fix.map(|f| f.hdop)),
            _ => unreachable!(),
        };
        assert_eq!(sample(100), (12, Some(1.)));
        assert_eq!(sample(200), (8, Some(3.)));
        assert_eq!(sample(300), (0, None));
        assert_eq!(sample(400), (0, None));
        assert_eq!(sample(500), (5, Some(5.)));
        for t in 6..100 {
            sample(t * 100);
        }
        assert_eq!(sample(10000), (12, Some(1.)));
    }
}

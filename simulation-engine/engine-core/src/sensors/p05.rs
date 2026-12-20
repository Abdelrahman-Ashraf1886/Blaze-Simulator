//! Opt-in Alamein suite for the external plant. All dynamics use ENU/FLU.
//! Call once per 1 ms physics tick. Consumers share the same acquisitions.
mod profile;
use super::{isa_altitude, isa_pressure, specific_force};
use crate::{
    airflow::engineering_distance_m,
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
    Faulted,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub mode: Mode,
    pub seed: u32,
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
    altitude_origin_m: f64,
    // Independent streams in order of accel, gyro, mag, pressure, range and GNSS.
    rng: [SplitMix64; 6],
    accel_walk: [f64; 3],
    gyro_walk: [f64; 3],
    pressure: Option<f64>,
    recovery: f64,
    next_id: u64,
    queue: Vec<Event>,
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
        let mut seed = SplitMix64(config.seed.into());
        Self {
            mode: config.mode,
            altitude_origin_m,
            rng: std::array::from_fn(|_| SplitMix64(seed.next())),
            accel_walk: [0.; 3],
            gyro_walk: [0.; 3],
            pressure: None,
            recovery: 0.,
            next_id: 1,
            queue: Vec::new(),
        }
    }

    fn emit(&mut self, step: u64, clock: Clock, reading: Reading) {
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
        self.queue.push(Event {
            id,
            sample_ms: step,
            device_us: (step * 1000) as i64 + if ideal { 0 } else { clock.offset_us },
            delivery_ms: step + if ideal { 0 } else { delay },
            reading,
        });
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
        self.observe(before, after, sim.config(), current_a, hit)
    }

    fn observe(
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
            );
        }
        let b = &S.baro;
        if b.clock.due(t) {
            let altitude = self.altitude_origin_m + position(b.mount.position_m).z;
            if let Some(mut pressure_pa) = isa_pressure(altitude) {
                if !ideal {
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
            let reading = self.gnss(point, velocity);
            self.emit(t, gps.clock, reading);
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
            );
        }
    }

    fn gnss(&mut self, point: Vector, velocity: Vector) -> Reading {
        let p = &S.gnss;
        let ideal = self.mode == Mode::Ideal;
        let distance = engineering_distance_m(point);
        if (!ideal && distance <= 0.)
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
        let severity = exposure.max(self.recovery);
        self.recovery = (self.recovery - 1. / (p.recovery_s * f64::from(p.clock.hz))).max(0.);
        let scale = if ideal { 0. } else { 1. + severity * 2. };
        let xy = p.cep_m / (2. * LN_2).sqrt();
        let sigma = [xy, xy, p.vertical_sigma_m].map(|x| x * scale);
        let speed_sigma = p.speed_sigma_mps * scale;
        let rng = &mut self.rng[5];
        let noise = rng.normals();
        let drift = rng.normals();
        let sample = |x, delta, step| if ideal { x } else { quant(x + delta, step) };
        let fix = Fix {
            position_enu_m: std::array::from_fn(|i| {
                sample(
                    point[i],
                    sigma[i] * noise[i] + severity * p.multipath_enu_m[i],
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
            variance_m2: sigma.map(|s| s * s),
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

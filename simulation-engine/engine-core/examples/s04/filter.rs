//! Offline, receipt-driven reference ESKF. The only input data type is Event.
use engine_core::{math::STANDARD_GRAVITY as G, sensors::p05::{Event, Fix, Reading}};
use rapier3d_f64::na::{Matrix3, SMatrix, SVector, UnitQuaternion, Vector3};
use serde::{Deserialize, Serialize};
use std::{collections::VecDeque, f64::consts::PI};

pub type V = Vector3<f64>;
pub type Q = UnitQuaternion<f64>;
type M = SMatrix<f64, 15, 15>;
type X = SVector<f64, 15>;
type H<const D: usize> = SMatrix<f64, D, 15>;

const INIT_MS: u64 = 2000;
const IMU_DT: f64 = 0.004;
const GATES: [f64; 4] = [11.3449, 11.3449, 6.6349, 6.6349]; // 99%, chi-square 3 or 1 DOF.
const WINDOW: usize = 20;
pub const NAMES: [&str; 4] = ["gnss_position", "gnss_velocity", "baro_height", "mag_yaw"];
pub const CHANNELS: [&str; 4] = ["imu", "gnss", "baro", "mag"];

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Thresholds {
    pub vibration_mps2: f64,
    pub clock_us: i64,
    pub gate_streak: u32,
    pub window_blocks: u32,
    pub baro_sigma_m: f64,
}

#[derive(Clone, Copy)]
pub struct Profile {
    imu: V,
    gps: V,
    baro: V,
    mag: V,
    mag_motor: V,
    mag_variance: f64,
    baro_lag_s: f64,
    baro_bias_m: f64,
    accel_limit: f64,
    gyro_limit: f64,
    accel_density: f64,
    gyro_density: f64,
    accel_walk: f64,
    gyro_walk: f64,
    horizon_ms: u64,
}

impl Profile {
    pub fn p05() -> Self {
        let read = |s| serde_json::from_str::<serde_json::Value>(s).unwrap();
        let imu = read(include_str!("../../profiles/p05/imu.json"));
        let gps = read(include_str!("../../profiles/p05/gnss.json"));
        let baro = read(include_str!("../../profiles/p05/barometer.json"));
        let mag = read(include_str!("../../profiles/p05/magnetometer.json"));
        let v = |x: &serde_json::Value| V::from_fn(|i, _| x[i].as_f64().unwrap());
        let mount = |x: &serde_json::Value| v(&x["mount"]["position_m"]);
        let num = |x: &serde_json::Value| x.as_f64().unwrap();
        let field = v(&mag["field_enu"]);
        let field_variance = num(&mag["sigma"]).powi(2) + num(&mag["resolution"]).powi(2) / 12.;
        Self {
            mag_variance: field_variance / (field.x.powi(2) + field.y.powi(2)),
            imu: mount(&imu), gps: mount(&gps) - mount(&imu), baro: mount(&baro) - mount(&imu),
            mag: v(&mag["field_enu"]), mag_motor: v(&mag["motor_flu_per_amp"]), baro_lag_s: num(&baro["time_constant_s"]),
            baro_bias_m: -num(&baro["bias"]) / 12.,
            accel_limit: num(&imu["accel"]["limit"]), gyro_limit: num(&imu["gyro"]["limit"]),
            accel_density: num(&imu["accel"]["density"]), gyro_density: num(&imu["gyro"]["density"]),
            accel_walk: num(&imu["accel"]["walk"]), gyro_walk: num(&imu["gyro"]["walk"]),
            horizon_ms: gps["clock"]["delay_ms"].as_u64().unwrap(),
        }
    }

    pub fn imu_mount(&self) -> V { self.imu }
}

pub fn wrap(a: f64) -> f64 { (a + PI).rem_euclid(2. * PI) - PI }
fn skew(v: V) -> Matrix3<f64> {
    Matrix3::new(0., -v.z, v.y, v.z, 0., -v.x, -v.y, v.x, 0.)
}

#[derive(Clone)]
pub struct State {
    pub q: Q,
    pub v: V,
    pub p: V,
    bg: V,
    ba: V,
    cov: M,
}

impl State {
    fn isolate_navigation(&mut self) {
        for i in 3..9 {
            for j in (0..3).chain(9..15) {
                self.cov[(i, j)] = 0.;
                self.cov[(j, i)] = 0.;
            }
        }
    }

    fn reset_block(&mut self, start: usize, variance: V) {
        for i in start..start+3 {
            self.cov.row_mut(i).fill(0.);
            self.cov.column_mut(i).fill(0.);
            self.cov[(i,i)] = variance[i-start];
        }
    }

    fn realign(&mut self, accel: V, mag: Option<V>, profile: Profile) {
        let tilt = Q::rotation_between(&(accel - self.ba), &V::z()).unwrap_or_default();
        let yaw = mag.map_or(self.q.euler_angles().2, |field| {
            let f = tilt * field;
            wrap(profile.mag.y.atan2(profile.mag.x) - f.y.atan2(f.x))
        });
        self.q = Q::from_scaled_axis(yaw * V::z()) * tilt;
        self.reset_block(0, V::new(0.05, 0.05, 0.10).map(|v: f64| v.powi(2)));
    }

    fn reset_gnss(&mut self, fix: Fix, mount: V, gyro: V) {
        self.p = V::from(fix.position_enu_m) - self.q * mount;
        self.v = V::from(fix.velocity_enu_mps) - self.q * (gyro - self.bg).cross(&mount);
        self.reset_block(6, V::from(fix.variance_m2).map(|x| x.max(1e-8)));
        self.reset_block(3, V::repeat(fix.velocity_variance_m2ps2.max(1e-8)));
    }

    fn inject(&mut self, dx: X) {
        self.q *= Q::from_scaled_axis(dx.fixed_rows::<3>(0).into_owned());
        self.v += dx.fixed_rows::<3>(3);
        self.p += dx.fixed_rows::<3>(6);
        self.bg += dx.fixed_rows::<3>(9);
        self.ba += dx.fixed_rows::<3>(12);
    }

    pub fn kinematic_nees(&self, attitude: Q, velocity: V, position: V) -> f64 {
        let mut error = SVector::<f64, 9>::zeros();
        error.fixed_rows_mut::<3>(0).copy_from(&(self.q.inverse() * attitude).scaled_axis());
        error.fixed_rows_mut::<3>(3).copy_from(&(velocity - self.v));
        error.fixed_rows_mut::<3>(6).copy_from(&(position - self.p));
        let cov = self.cov.fixed_view::<9, 9>(0, 0).into_owned();
        cov.cholesky().map_or(f64::INFINITY, |c| error.dot(&c.solve(&error)))
    }

    fn dynamics(&self, accel: V, gyro: V) -> (V, V) {
        (self.q * (accel - self.ba) - G * V::z(), gyro - self.bg)
    }

    fn jacobian(&self, accel: V, gyro: V) -> M {
        let r = self.q.to_rotation_matrix().into_inner();
        let mut a = M::zeros();
        a.fixed_view_mut::<3, 3>(0, 0).copy_from(&-skew(gyro - self.bg));
        a.fixed_view_mut::<3, 3>(0, 9).copy_from(&-Matrix3::identity());
        a.fixed_view_mut::<3, 3>(3, 0).copy_from(&(-r * skew(accel - self.ba)));
        a.fixed_view_mut::<3, 3>(3, 12).copy_from(&-r);
        a.fixed_view_mut::<3, 3>(6, 3).copy_from(&Matrix3::identity());
        a
    }

    fn predict(&mut self, input: Option<(V, V)>, profile: Profile) {
        let (a, w, imu) = match input {
            Some((accel, gyro)) => {
                let (a, w) = self.dynamics(accel, gyro);
                (a, w, Some(self.jacobian(accel, gyro)))
            }
            None => (V::zeros(), V::zeros(), None),
        };
        self.p += self.v * IMU_DT + a * (0.5 * IMU_DT * IMU_DT);
        self.v += a * IMU_DT;
        self.q *= Q::from_scaled_axis(w * IMU_DT);

        // F P F' using only the nonzero blocks of F-I.
        let mut f = imu.unwrap_or_else(|| {
            let mut a = M::zeros();
            a.fixed_view_mut::<3, 3>(6, 3).copy_from(&Matrix3::identity());
            a
        }) * IMU_DT;
        f += M::identity();
        let mut pf = M::zeros();
        for row in 0..15 {
            for col in 0..15 {
                let c = f[(row, col)];
                if c != 0. { pf.column_mut(row).axpy(c, &self.cov.column(col), 1.); }
            }
        }
        let fp = pf.transpose();
        let mut next = M::zeros();
        for row in 0..15 {
            for col in 0..15 {
                let c = f[(row, col)];
                if c != 0. { next.column_mut(row).axpy(c, &fp.column(col), 1.); }
            }
        }
        self.cov = next;
        let (gyro, accel) = if imu.is_some() {
            (profile.gyro_density.hypot(0.00035), profile.accel_density.hypot(0.012))
        } else { (0.07, 0.4) };
        for (index, sigma) in [(0, gyro), (3, accel), (9, profile.gyro_walk.max(0.000012)), (12, profile.accel_walk.max(0.0002))] {
            for i in index..index+3 { self.cov[(i, i)] += sigma * sigma * IMU_DT; }
        }
    }

    fn position_model(&self, mount: V) -> (V, H<3>) {
        let r = self.q.to_rotation_matrix().into_inner();
        let mut h = H::zeros();
        h.fixed_view_mut::<3, 3>(0, 6).copy_from(&Matrix3::identity());
        h.fixed_view_mut::<3, 3>(0, 0).copy_from(&(-r * skew(mount)));
        (self.p + r * mount, h)
    }

    fn velocity_model(&self, mount: V, gyro: V) -> (V, H<3>) {
        let r = self.q.to_rotation_matrix().into_inner();
        let arm = (gyro - self.bg).cross(&mount);
        let mut h = H::zeros();
        h.fixed_view_mut::<3, 3>(0, 3).copy_from(&Matrix3::identity());
        h.fixed_view_mut::<3, 3>(0, 0).copy_from(&(-r * skew(arm)));
        h.fixed_view_mut::<3, 3>(0, 9).copy_from(&(r * skew(mount)));
        (self.v + r * arm, h)
    }

    fn baro_model(&self, profile: Profile) -> (f64, H<1>) {
        let (p, pos_h) = self.position_model(profile.baro);
        let mut h = pos_h.row(2).into_owned();
        h[(0, 5)] = -profile.baro_lag_s;
        (p.z - profile.baro_lag_s * self.v.z + profile.baro_bias_m, h)
    }

    fn mag_model(&self, field: V) -> (f64, H<1>) {
        let r = self.q.to_rotation_matrix().into_inner();
        let w = r * field;
        let mut h = H::zeros();
        let gradient = V::new(-w.y, w.x, 0.).transpose() / (w.x*w.x + w.y*w.y).max(1e-6);
        h.fixed_view_mut::<1, 3>(0, 0).copy_from(&(gradient * -r * skew(field)));
        (w.y.atan2(w.x), h)
    }
}

#[derive(Default)]
struct Initial {
    accel: V,
    gyro: V,
    mag: V,
    count: u64,
    mags: u64,
    fix: Option<Fix>,
}

impl Initial {
    fn state(&self, profile: Profile) -> Option<(State, V)> {
        let fix = self.fix?;
        if self.count < 200 || self.mags < 20 { return None; }
        let a = self.accel / self.count as f64;
        let tilt = Q::rotation_between(&a, &V::z())?;
        let mag = self.mag / self.mags as f64;
        // Estimate the stationary body-fixed motor contribution from field inclination.
        let vertical_gain = (tilt * profile.mag_motor).z;
        let amps = if vertical_gain.abs() > 0.01 { ((tilt * mag).z - profile.mag.z) / vertical_gain } else { 0. };
        let offset = profile.mag_motor * amps.clamp(0., 15.);
        let f = tilt * (mag - offset);
        let yaw = wrap(profile.mag.y.atan2(profile.mag.x) - f.y.atan2(f.x));
        let q = Q::from_scaled_axis(yaw * V::z()) * tilt;
        let p = V::from(fix.position_enu_m) - q * profile.gps;
        let cov = M::from_diagonal(&X::from_row_slice(&[
            0.000010, 0.000010, 0.0009, 0.001, 0.001, 0.001,
            fix.variance_m2[0], fix.variance_m2[1], fix.variance_m2[2],
            2e-8, 2e-8, 2e-8, 3e-5, 3e-5, 3e-5,
        ]));
        Some((State { q, p, v: V::zeros(), bg: self.gyro / self.count as f64, ba: a - a.normalize() * G, cov }, offset))
    }

    fn observe(&mut self, r: Reading) {
        match r {
            Reading::Imu { accel_mps2, gyro_radps } => {
                self.accel += V::from(accel_mps2);
                self.gyro += V::from(gyro_radps);
                self.count += 1;
            }
            Reading::Mag { field_ut } => { self.mag += V::from(field_ut); self.mags += 1; }
            Reading::Gnss { fix: Some(f), .. } if self.fix.is_none() => self.fix = Some(f),
            _ => {}
        }
    }
}

#[derive(Clone, Copy, Serialize)]
pub struct Innovation {
    pub sample_ms: u64,
    pub receipt_ms: u64,
    pub fusion_ms: u64,
    pub channel: usize,
    pub residual: [f64; 3],
    pub nis: f64,
    pub gate: f64,
    pub window_per_dof: f64,
    pub fused: bool,
}

#[derive(Clone, Copy, Serialize)]
pub struct Notice {
    pub receipt_ms: u64,
    pub sensor: &'static str,
    pub action: &'static str,
    pub reason: &'static str,
}

#[derive(Default)]
struct Health {
    last_sample: u64,
    last_receipt: u64,
    clock_offset: Option<i64>,
    bad: Option<&'static str>,
    clean: u32,
}

#[derive(Default)]
struct Gate {
    window: VecDeque<f64>,
    sum: f64,
    bad_count: u32,
    good_count: u32,
    rejected: bool,
    block_samples: usize,
    high_blocks: u32,
}

pub struct Filter {
    profile: Profile,
    thresholds: Thresholds,
    initial: Initial,
    pub state: Option<State>,
    pub state_ms: u64,
    receipt_ms: u64,
    buffer: VecDeque<(Event, u64)>,
    health: [Health; 4],
    gates: [Gate; 4],
    mag_offset: V,
    coasting: bool,
    coast_field: Option<V>,
    previous_fix: Option<(u64, Fix)>,
    degraded: bool,
    healthy_rejection_ms: u64,
    previous_accel: V,
    previous_gyro: V,
    gyro: V,
    plateaus: [u32; 6],
    vibe2: f64,
    pub notices: Vec<Notice>,
    pub innovations: Vec<Innovation>,
}

impl Filter {
    pub fn new(profile: Profile, thresholds: Thresholds) -> Self {
        Self {
            profile, thresholds, initial: Initial::default(), state: None, state_ms: 0, receipt_ms: 0,
            buffer: VecDeque::with_capacity(30), health: Default::default(), gates: Default::default(),
            coasting: false, coast_field: None, previous_fix: None, degraded: false, healthy_rejection_ms: 0,
            mag_offset: V::zeros(), previous_accel: V::zeros(), previous_gyro: V::zeros(), gyro: V::zeros(),
            plateaus: [0; 6], vibe2: 0., notices: Vec::new(), innovations: Vec::new(),
        }
    }

    fn flag(&mut self, sensor: usize, reason: &'static str) {
        let h = &mut self.health[sensor];
        h.clean = 0;
        if h.bad.is_none() {
            h.bad = Some(reason);
            self.notices.push(Notice { receipt_ms: self.receipt_ms, sensor: CHANNELS[sensor],
                action: if sensor == 0 { "coasted" } else { "rejected" }, reason });
        }
    }

    fn check(&mut self, e: Event, now: u64, sensor: usize) -> bool {
        let h = &mut self.health[sensor];
        let repeated = e.sample_ms <= h.last_sample;
        h.last_sample = h.last_sample.max(e.sample_ms);
        h.last_receipt = now;
        let offset = e.device_us.saturating_sub(now as i64 * 1000);
        let start = *h.clock_offset.get_or_insert(offset);
        let reason = if repeated { Some("repeated timestamp") }
        else if offset.abs_diff(start) > self.thresholds.clock_us as u64 { Some("device clock drift") }
        else {
            match e.reading {
                Reading::Gnss { fix: None, .. } => Some("no fix"),
                Reading::Imu { accel_mps2, gyro_radps } => {
                    let a = V::from(accel_mps2);
                    let g = V::from(gyro_radps);
                    let delta = a - self.previous_accel;
                    if e.sample_ms > 4 { self.vibe2 += 0.025 * (delta.norm_squared() - self.vibe2); }
                    for i in 0..3 {
                        self.plateaus[i] = if a[i] == self.previous_accel[i] && a[i].abs() >= 2. { self.plateaus[i] + 1 } else { 0 };
                        self.plateaus[i+3] = if g[i] == self.previous_gyro[i] && g[i].abs() >= 0.1 { self.plateaus[i+3] + 1 } else { 0 };
                    }
                    self.previous_accel = a;
                    self.previous_gyro = g;
                    if a.amax() >= self.profile.accel_limit || g.amax() >= self.profile.gyro_limit
                        || self.plateaus.iter().any(|n| *n >= 18) { Some("saturation count") }
                    else if self.vibe2.sqrt() > self.thresholds.vibration_mps2 { Some("vibration level") }
                    else { None }
                }
                _ => None,
            }
        };
        if let Some(reason) = reason {
            self.flag(sensor, reason);
            return false;
        }
        let h = &mut self.health[sensor];
        if h.bad.is_some() {
            h.clean += 1;
            if h.clean < if sensor == 0 { 25 } else { 3 } { return false; }
            h.bad = None;
            self.notices.push(Notice { receipt_ms: now, sensor: CHANNELS[sensor], action: "reaccepted", reason: "consecutive healthy packets" });
        }
        true
    }

    pub fn deliver(&mut self, now: u64, events: &[Event]) {
        assert!(now >= self.receipt_ms);
        self.receipt_ms = now;
        for &e in events {
            assert!(e.sample_ms <= e.delivery_ms && e.delivery_ms <= now);
            let sensor = match e.reading {
                Reading::Imu { .. } => 0,
                Reading::Gnss { .. } => 1,
                Reading::Baro { .. } => 2,
                Reading::Mag { .. } => 3,
                _ => continue,
            };
            if self.check(e, now, sensor) && e.sample_ms > self.state_ms {
                let i = self.buffer.partition_point(|(old, _)| old.sample_ms <= e.sample_ms);
                self.buffer.insert(i, (e, now));
            }
        }
        for (sensor, timeout) in [20, 240, 140, 100].into_iter().enumerate() {
            if now > INIT_MS && now - self.health[sensor].last_receipt > timeout {
                self.flag(sensor, "timeout");
            }
        }
        // Both IMU and the aiding observations are fused at this fixed lag.
        let horizon = now.saturating_sub(self.profile.horizon_ms);
        while self.state_ms + 4 <= horizon {
            self.state_ms += 4;
            if self.state_ms == INIT_MS {
                if let Some((state, offset)) = self.initial.state(self.profile) {
                    self.state = Some(state);
                    self.mag_offset = offset;
                }
            }
            let imu = self.buffer.iter().take_while(|(e, _)| e.sample_ms <= self.state_ms)
                .find_map(|(e, _)| match e.reading {
                    Reading::Imu { accel_mps2, gyro_radps } => Some((V::from(accel_mps2), V::from(gyro_radps))),
                    _ => None,
                });
            if let Some(s) = &mut self.state {
                if self.state_ms > INIT_MS {
                    if let (true, Some((accel, _))) = (self.coasting, imu) {
                        s.realign(accel, self.coast_field.take(), self.profile);
                        self.gates[3] = Gate::default();
                        self.notices.push(Notice { receipt_ms: now, sensor: "imu", action: "reset",
                            reason: "gravity and heading realignment" });
                    } else if !self.coasting && imu.is_none() {
                        s.isolate_navigation();
                    }
                    self.coasting = imu.is_none();
                    s.predict(imu, self.profile);
                }
            }
            self.gyro = match imu {
                Some((_, gyro)) => gyro,
                None => self.state.as_ref().map_or(V::zeros(), |s| s.bg),
            };
            while self.buffer.front().is_some_and(|(e, _)| e.sample_ms <= self.state_ms) {
                let (e, receipt) = self.buffer.pop_front().unwrap();
                if self.state_ms < INIT_MS { self.initial.observe(e.reading); }
                else if self.state.is_some() { self.aid(e, receipt); }
            }
        }
    }

    fn check_reacquisition(&mut self, t: u64, fix: Fix) {
        let previous = self.previous_fix.replace((t, fix));
        let consistent = previous.is_some_and(|(last, old)| {
            let dv = V::from(fix.velocity_enu_mps) - V::from(old.velocity_enu_mps);
            let step = V::from(fix.position_enu_m) - V::from(old.position_enu_m);
            t - last == 100 && old.hdop <= 1.1 && fix.hdop <= 1.1 && dv.norm() < 0.65
                && (step - 0.1 * V::from(old.velocity_enu_mps)).norm() < 0.30
        });
        if consistent && self.gates[..2].iter().any(|g| g.rejected) {
            self.healthy_rejection_ms += 100;
        } else {
            self.healthy_rejection_ms = 0;
        }
        if self.healthy_rejection_ms >= 1000 {
            self.state.as_mut().unwrap().reset_gnss(fix, self.profile.gps, self.gyro);
            self.gates[0] = Gate::default();
            self.gates[1] = Gate::default();
            self.healthy_rejection_ms = 0;
            self.notices.push(Notice { receipt_ms: self.receipt_ms, sensor: "gnss", action: "reset",
                reason: "consistent fixes rejected for 1 s" });
        }
    }

    fn aid(&mut self, event: Event, receipt: u64) {
        let s = self.state.as_ref().unwrap();
        match event.reading {
            Reading::Gnss { fix: Some(f), .. } => {
                // The position and velocity gates share the same geometry qualification.
                if f.hdop > 1.1 {
                    if !self.degraded {
                        self.notices.push(Notice { receipt_ms: self.receipt_ms, sensor: "gnss",
                            action: "rejected", reason: "poor satellite geometry" });
                    }
                    self.degraded = true;
                    return;
                }
                if self.degraded {
                    self.notices.push(Notice { receipt_ms: self.receipt_ms, sensor: "gnss",
                        action: "reaccepted", reason: "geometry restored" });
                    self.degraded = false;
                }
                let (v, h) = s.velocity_model(self.profile.gps, self.gyro);
                self.update(1, event.sample_ms, receipt, V::from(f.velocity_enu_mps) - v, h,
                    V::repeat(f.velocity_variance_m2ps2.max(1e-8)));
                let (p, h) = self.state.as_ref().unwrap().position_model(self.profile.gps);
                self.update(0, event.sample_ms, receipt, V::from(f.position_enu_m) - p, h, V::from(f.variance_m2).map(|x| x.max(1e-8)));
                self.check_reacquisition(event.sample_ms, f);
            }
            Reading::Baro { altitude_m, .. } => {
                let (z, h) = s.baro_model(self.profile);
                self.update(2, event.sample_ms, receipt, SVector::<f64, 1>::new(altitude_m - z), h,
                    SVector::<f64, 1>::new(self.thresholds.baro_sigma_m.powi(2)));
            }
            Reading::Mag { field_ut } => {
                let corrected = V::from(field_ut) - self.mag_offset;
                if self.coasting {
                    self.coast_field = Some(corrected);
                    return;
                }
                let (angle, h) = s.mag_model(corrected);
                let field = self.profile.mag;
                self.update(3, event.sample_ms, receipt, SVector::<f64, 1>::new(wrap(field.y.atan2(field.x) - angle)), h,
                    SVector::<f64, 1>::new(self.profile.mag_variance));
            }
            _ => {}
        }
    }

    fn update<const D: usize>(&mut self, channel: usize, sample_ms: u64, receipt_ms: u64,
        residual: SVector<f64, D>, mut h: H<D>, variance: SVector<f64, D>) {
        let state = self.state.as_mut().unwrap();
        if self.coasting {
            h.columns_mut(0, 3).fill(0.);
            h.columns_mut(9, 6).fill(0.);
        }
        // With no horizontal aiding, a scalar heading or height residual cannot
        // safely distinguish tilt from drift. Keep the horizontal inertial solution.
        if channel >= 2 && (self.degraded || self.health[1].bad.is_some()) {
            if channel == 3 { return; }
            for i in [5, 8] {
                for j in 0..15 {
                    if j != 5 && j != 8 {
                        state.cov[(i, j)] = 0.;
                        state.cov[(j, i)] = 0.;
                    }
                }
            }
            h.columns_mut(0, 3).fill(0.);
        }
        let ph = state.cov * h.transpose();
        let s = h * ph + SMatrix::<f64, D, D>::from_diagonal(&variance);
        let Some(si) = s.try_inverse() else { return; };
        let nis = residual.dot(&(si * residual));
        let gate = &mut self.gates[channel];
        let normalized = nis / D as f64;
        if gate.window.len() == WINDOW { gate.sum -= gate.window.pop_front().unwrap(); }
        gate.window.push_back(normalized);
        gate.sum += normalized;
        let window_per_dof = gate.sum / gate.window.len() as f64;
        let gate_limit = GATES[channel];
        // Keep the sliding statistic for plots. Only disjoint blocks vote on persistence.
        gate.block_samples += 1;
        if gate.block_samples == WINDOW {
            gate.block_samples = 0;
            let high = window_per_dof > if D == 1 { 2.1 } else { 1.65 };
            gate.high_blocks = if high { gate.high_blocks + 1 } else { 0 };
        }
        let sustained = gate.high_blocks >= self.thresholds.window_blocks;
        let sensor = CHANNELS[[1, 1, 2, 3][channel]];
        let fused;
        if nis > gate_limit || sustained {
            gate.good_count = 0;
            gate.bad_count += 1;
            if !gate.rejected && (sustained || gate.bad_count >= self.thresholds.gate_streak) {
                gate.rejected = true;
                self.notices.push(Notice { receipt_ms: self.receipt_ms, sensor, action: "rejected", reason: NAMES[channel] });
            }
            fused = false;
        } else {
            gate.bad_count = 0;
            gate.good_count += 1;
            fused = !gate.rejected || gate.good_count >= 3;
            if gate.rejected && fused {
                gate.rejected = false;
                self.notices.push(Notice { receipt_ms: self.receipt_ms, sensor, action: "reaccepted", reason: NAMES[channel] });
            }
        }
        if fused {
            let k = ph * si;
            let dx = k * residual;
            let updated = state.cov - k * ph.transpose();
            state.cov = (updated + updated.transpose()) * 0.5;
            state.inject(dx);
            let attitude = Matrix3::identity() - 0.5 * skew(dx.fixed_rows::<3>(0).into_owned());
            // The right-error basis changes after injecting attitude.
            let mut updated = state.cov;
            updated.fixed_rows_mut::<3>(0).copy_from(&(attitude * state.cov.fixed_rows::<3>(0)));
            let left = updated.fixed_columns::<3>(0).into_owned();
            updated.fixed_columns_mut::<3>(0).copy_from(&(left * attitude.transpose()));
            state.cov = updated;
        }
        let mut values = [0.; 3];
        values[..D].copy_from_slice(residual.as_slice());
        self.innovations.push(Innovation { sample_ms, receipt_ms, fusion_ms: self.receipt_ms, channel, residual: values,
            nis, gate: gate_limit, window_per_dof, fused });
    }
}

pub fn check_jacobians() {
    let profile = Profile::p05();
    let state = State {
        q: Q::from_euler_angles(0.18, -0.09, 0.32), v: V::new(1.0, 0.5, -0.2),
        p: V::new(2., -3., 4.), bg: V::new(0.002, 0.001, 0.003),
        ba: V::new(0.01, 0.02, -0.03), cov: M::identity(),
    };
    let accel = V::new(0.7, -0.3, 9.1);
    let gyro = V::new(-0.1, 0.04, 0.12);
    let field = V::new(1., 20., -42.);
    let a = state.jacobian(accel, gyro);
    let dt = 1e-5;
    let eps = 2e-5;
    let (a0, w0) = state.dynamics(accel, gyro);
    let evolved_q = state.q * Q::from_scaled_axis(dt * w0);
    let evaluated = |axis, sign| {
        let mut s = state.clone();
        let mut dx = X::zeros();
        dx[axis] = sign * eps;
        s.inject(dx);
        let (ac, w) = s.dynamics(accel, gyro);
        let q = s.q * Q::from_scaled_axis(dt * w);
        let rotation_delta = (evolved_q.inverse() * q).scaled_axis() - dx.fixed_rows::<3>(0);
        let mut derivative = X::zeros();
        derivative.fixed_rows_mut::<3>(0).copy_from(&(rotation_delta / dt));
        derivative.fixed_rows_mut::<3>(3).copy_from(&(ac - a0));
        derivative.fixed_rows_mut::<3>(6).copy_from(&(s.v - state.v));
        let (p, _) = s.position_model(profile.gps);
        let (v, _) = s.velocity_model(profile.gps, gyro);
        (derivative, p, v, s.baro_model(profile).0, s.mag_model(field).0)
    };
    for axis in 0..15 {
        let (ap, pp, vp, bp, mp) = evaluated(axis, 1.);
        let (am, pm, vm, bm, mm) = evaluated(axis, -1.);
        let two = 2. * eps;
        assert!(((ap-am)/two - a.column(axis)).amax() < 2e-5, "dynamics column {axis}");
        assert!(((pp-pm)/two - state.position_model(profile.gps).1.column(axis)).amax() < 1e-8, "GNSS position column {axis}");
        assert!(((vp-vm)/two - state.velocity_model(profile.gps, gyro).1.column(axis)).amax() < 1e-8, "GNSS velocity column {axis}");
        assert!(((bp-bm)/two - state.baro_model(profile).1[axis]).abs() < 1e-8, "baro column {axis}");
        assert!((wrap(mp-mm)/two - state.mag_model(field).1[axis]).abs() < 1e-8, "mag column {axis}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn analytical_jacobians_match_central_differences() { check_jacobians(); }

    #[test]
    fn gnss_fuses_only_after_receipt_on_delayed_horizon() {
        let profile = Profile::p05();
        let thresholds = Thresholds { vibration_mps2: 0.3, clock_us: 3000, gate_streak: 6,
            window_blocks: 2, baro_sigma_m: 0.1 };
        let mut f = Filter::new(profile, thresholds);
        let event = |sample, delay, reading| Event {
            id: sample, sample_ms: sample, device_us: sample as i64 * 1000 + if delay == 0 {0} else {2000},
            delivery_ms: sample + delay, reading,
        };
        for now in (4..=2280).step_by(4) {
            // Stationary P05 IMU observations have quantization noise.
            let jitter = if now % 8 == 0 { 0.0048 } else { -0.0048 };
            let mut events = vec![event(now, 0, Reading::Imu { accel_mps2: [0.,0.,G+jitter], gyro_radps: [0.;3] })];
            if now % 20 == 0 { events.push(event(now, 0, Reading::Mag { field_ut: [0.,21.5,-42.7] })); }
            if now % 100 == 80 && now > 80 {
                let sample = now - 80;
                let shift = if sample >= 2200 { 0.1 } else { 0. };
                events.push(event(sample, 80, Reading::Gnss { satellites: 12, fix: Some(Fix {
                    position_enu_m: [shift,0.,0.08], velocity_enu_mps: [0.;3], variance_m2: [0.01;3],
                    velocity_variance_m2ps2: 0.01, hdop: 1., vdop: 1.,
                }) }));
            }
            f.deliver(now, &events);
            if now == 2276 {
                assert_eq!(f.state_ms, 2196);
                assert!((f.state.as_ref().unwrap().p.x - 0.04).abs() < 1e-10);
                assert!(!f.innovations.iter().any(|n| n.channel == 0 && n.sample_ms == 2200));
            }
        }
        let n = f.innovations.iter().find(|n| n.channel == 0 && n.sample_ms == 2200).unwrap();
        assert_eq!((n.receipt_ms,n.fusion_ms,f.state_ms),(2280,2280,2200));
        assert!(n.fused && f.state.as_ref().unwrap().p.x > 0.04);
    }

    #[test]
    fn coasting_isolates_attitude_and_bias_and_reacquisition_replaces_navigation() {
        let profile = Profile::p05();
        let thresholds = Thresholds { vibration_mps2: 0.3, clock_us: 3000, gate_streak: 6,
            window_blocks: 2, baro_sigma_m: 0.1 };
        let mut filter = Filter::new(profile, thresholds);
        let mut state = State {
            q: Q::identity(), v: V::zeros(), p: V::zeros(), bg: V::repeat(0.01),
            ba: V::repeat(0.02), cov: M::identity(),
        };
        state.cov[(0, 6)] = 0.2;
        state.cov[(6, 0)] = 0.2;
        state.cov[(12, 3)] = 0.3;
        state.cov[(3, 12)] = 0.3;
        let mut fix = Fix { position_enu_m: [0.25, 0., 0.], velocity_enu_mps: [0.2, 0., 0.],
            variance_m2: [0.01, 0.02, 0.03], velocity_variance_m2ps2: 0.0064, hdop: 1., vdop: 1. };
        filter.state = Some(state.clone());
        filter.state_ms = 2100;
        let gps = |t, f| Event { sample_ms: t, delivery_ms: t+80, id: t, device_us: (t*1000) as i64+2000,
            reading: Reading::Gnss { satellites: 12, fix: Some(f) } };
        filter.deliver(2280, &[gps(2200, fix)]);
        let coast = filter.state.as_ref().unwrap();
        assert_eq!((coast.q, coast.bg, coast.ba), (state.q, state.bg, state.ba));
        assert!(coast.p.x > 0.1 && coast.v.x > 0.1);
        fix.position_enu_m = [30., -11., 5.];
        for t in (2300..=4000).step_by(100) {
            filter.deliver(t+80, &[gps(t, fix)]);
            if filter.notices.iter().any(|n| n.action == "reset") { break; }
        }
        let reset = filter.notices.iter().find(|n| n.action == "reset").unwrap();
        assert_eq!(reset.sensor, "gnss");
        assert!(reset.receipt_ms >= 3380);
        let s = filter.state.unwrap();
        assert!((s.p + s.q * profile.gps - V::from(fix.position_enu_m)).norm() < 1e-12);
        assert_eq!(s.v, V::from(fix.velocity_enu_mps));
        for i in 3..9 {
            let variance = if i < 6 { fix.velocity_variance_m2ps2 } else { fix.variance_m2[i-6] };
            for j in 0..15 {
                let expected = if i == j { variance } else { 0. };
                assert_eq!((s.cov[(i,j)], s.cov[(j,i)]), (expected, expected));
            }
        }
    }
}

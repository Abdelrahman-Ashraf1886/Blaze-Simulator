//! Versioned, embedded profiles. Edits take effect on rebuild.
use super::{Rotation, Vector};
use serde::Deserialize;
use std::sync::LazyLock;

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Clock {
    pub hz: u32,
    pub delay_ms: u64,
    pub offset_us: i64,
}
impl Clock {
    pub fn due(self, step: u64) -> bool {
        step.is_multiple_of(1000 / u64::from(self.hz))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mount {
    pub position_m: [f64; 3],
    sensor_to_flu_xyzw: [f64; 4],
}
impl Mount {
    pub fn rotation(&self) -> Rotation {
        Rotation::from_array(self.sensor_to_flu_xyzw)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Axis {
    pub unit: String,
    pub limit: f64,
    pub resolution: f64,
    pub density: f64,
    pub bias: [f64; 3],
    pub walk: f64,
    pub vibration_per_amp: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Imu {
    pub clock: Clock,
    pub mount: Mount,
    pub vibration_hz: f64,
    pub accel: Axis,
    pub gyro: Axis,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mag {
    pub clock: Clock,
    pub mount: Mount,
    pub unit: String,
    pub limit: f64,
    pub resolution: f64,
    pub sigma: f64,
    pub field_enu: [f64; 3],
    pub motor_flu_per_amp: [f64; 3],
    pub metal_flu: [f64; 3],
    pub metal_reach_m: f64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Baro {
    pub clock: Clock,
    pub mount: Mount,
    pub unit: String,
    pub limits: [f64; 2],
    pub resolution: f64,
    pub sigma: f64,
    pub bias: f64,
    pub time_constant_s: f64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Gnss {
    pub clock: Clock,
    pub mount: Mount,
    pub unit: String,
    pub altitude_limits_m: [f64; 2],
    pub speed_limit_mps: f64,
    pub resolution_m: f64,
    pub resolution_mps: f64,
    pub cep_m: f64,
    /// `receiver` mode only. Slow error e-folding time and white jitter per axis.
    pub correlation_time_s: f64,
    pub jitter_m: f64,
    /// `rtk` mode only.
    pub rtk_cep_m: f64,
    pub rtk_vertical_sigma_m: f64,
    pub rtk_jitter_m: f64,
    pub vertical_sigma_m: f64,
    pub speed_sigma_mps: f64,
    pub facade_m: f64,
    pub recovery_s: f64,
    pub multipath_enu_m: [f64; 3],
    pub multipath_enu_mps: [f64; 3],
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Range {
    pub clock: Clock,
    pub mount: Mount,
    pub unit: String,
    pub limits: [f64; 2],
    pub resolution: f64,
    pub sigma: f64,
    pub min_cosine: f64,
    pub fault_delay_ms: u64,
    pub fault_drop_every: u64,
}

pub struct Profiles {
    pub imu: Imu,
    pub mag: Mag,
    pub baro: Baro,
    pub gnss: Gnss,
    pub range: Range,
}
macro_rules! load {
    ($file:literal) => {
        serde_json::from_str(include_str!(concat!(
            "../../../profiles/p05/",
            $file,
            ".json"
        )))
        .expect($file)
    };
}
pub static S: LazyLock<Profiles> = LazyLock::new(|| {
    let p = Profiles {
        imu: load!("imu"),
        mag: load!("magnetometer"),
        baro: load!("barometer"),
        gnss: load!("gnss"),
        range: load!("range"),
    };
    for (clock, mount) in [
        (p.imu.clock, &p.imu.mount),
        (p.mag.clock, &p.mag.mount),
        (p.baro.clock, &p.baro.mount),
        (p.gnss.clock, &p.gnss.mount),
        (p.range.clock, &p.range.mount),
    ] {
        assert!(clock.hz > 0 && 1000 % clock.hz == 0 && mount.rotation().is_normalized());
    }
    assert_eq!(p.imu.accel.unit, "m/s^2");
    assert_eq!(p.imu.gyro.unit, "rad/s");
    assert_eq!(p.mag.unit, "uT");
    assert_eq!(p.baro.unit, "Pa");
    assert_eq!(p.gnss.unit, "m,m/s");
    assert_eq!(p.range.unit, "m");
    assert!((p.range.mount.rotation() * Vector::X + Vector::Z).length() < 1e-9);
    assert!(p.range.fault_drop_every > 0);
    assert!(p.gnss.correlation_time_s > 0. && p.gnss.jitter_m >= 0.);
    p
});

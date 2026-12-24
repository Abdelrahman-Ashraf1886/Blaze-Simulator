//! Sidecar mirror for ROS 2 and offline recorders. Keep wall time out of
//! the deterministic sensor model and out of the MAVLink sample timestamps.
use super::{Home, Plant, Result, SensorProfile};
use engine_core::sensors::p05::Reading;
use serde_json::json;
use std::io::Write;

impl SensorProfile {
    pub(super) fn enabled(self, reading: Reading) -> bool {
        match reading {
            Reading::Imu { .. } => self.imu,
            Reading::Mag { .. } => self.compass,
            Reading::Baro { .. } => self.barometer,
            Reading::Gnss { .. } => self.waypoint_aiding(),
            Reading::Range { .. } | Reading::Camera { .. } => true,
        }
    }
}

impl Home {
    /// Same local tangent approximation and AMSL reference as the legacy bridge.
    pub(super) fn geodetic(&self, [east, north, up]: [f64; 3]) -> [f64; 3] {
        let lat = self.latitude_deg + (north / 6_378_137.).to_degrees();
        let lon = self.longitude_deg
            + (east / (6_378_137. * self.latitude_deg.to_radians().cos())).to_degrees();
        [
            lat,
            (lon + 180.).rem_euclid(360.) - 180.,
            self.origin_amsl_m() + up,
        ]
    }
}

impl Plant {
    pub(super) fn write_measurements(&self, mut out: impl Write, receipt_ms: u64) -> Result<()> {
        let host_receipt_us = self.started.elapsed().as_micros() as u64;
        for e in &self.events {
            let mut obj =
                json!({"event":e,"receipt_ms":receipt_ms,"host_receipt_us":host_receipt_us});
            if let Reading::Gnss { fix: Some(fix), .. } = e.reading {
                obj["lla_deg_deg_amsl_m"] = json!(self.home.geodetic(fix.position_enu_m));
                if let Some(n) = self.home.geoid_undulation_m {
                    obj["geoid_undulation_m"] = json!(n);
                }
            }
            serde_json::to_writer(&mut out, &obj)?;
            writeln!(out)?;
        }
        for scan in &self.scans {
            // Straight to the writer. A scan is too large for an intermediate Value.
            serde_json::to_writer(&mut out, &std::collections::BTreeMap::from([("lidar", scan)]))?;
            writeln!(out)?;
        }
        out.flush()?;
        Ok(())
    }
}

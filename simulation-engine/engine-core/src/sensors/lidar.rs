//! P10 scanning LiDAR. Rapier supplies every range, so a scan needs no viewer.
//! The stream format is documented in documentation/alamein/lidar.md.
//! Ideal ranges only: nothing here draws random numbers or touches the P05 suite.
use crate::sim::{SimState, Simulation};
use rapier3d_f64::{
    math::{Rotation, Vector},
    na::ComplexField,
};
use serde::{Deserialize, Serialize};
use std::f64::consts::TAU;

const PERIOD_US: u64 = 100_000;
const LIMITS_M: [f64; 2] = [0.1, 40.];

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
pub enum Profile {
    /// One level ring at one instant. Matches the V8 station regression.
    #[serde(rename = "reference-36")]
    Reference36,
    #[serde(rename = "scan-16")]
    Scan16,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub profile: Profile,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
pub struct Mount {
    pub position_m: [f64; 3],
    pub sensor_to_flu_xyzw: [f64; 4],
}

/// One completed scan. Beams are column-major: `column * channels + channel`.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Scan {
    pub version: u8,
    pub scan: u64,
    pub profile: Profile,
    pub frame: &'static str,
    pub start_us: u64,
    pub period_us: u64,
    pub mount: Mount,
    pub limits_m: [f64; 2],
    pub elevations_rad: Vec<f64>,
    pub azimuths_rad: Vec<f64>,
    pub column_offset_us: Vec<u64>,
    pub ranges_m: Vec<Option<f64>>,
    /// One of `H`, `N`, `U` or `C` per beam.
    pub status: String,
}

pub struct Scanner {
    /// The scan being filled. `ranges_m` and `status` grow column by column.
    scan: Scan,
    /// Unit beam directions in the body frame, in beam order.
    directions: Vec<Vector>,
    column: usize,
    aligned: bool,
}

impl Scanner {
    pub fn new(config: Config) -> Self {
        let (elevations_deg, columns, sweep_us, height_m) = match config.profile {
            Profile::Reference36 => (vec![0.], 36, 0, 0.),
            Profile::Scan16 => (
                (0..16).map(|i| f64::from(2 * i - 15)).collect::<Vec<f64>>(),
                360,
                PERIOD_US,
                0.05,
            ),
        };
        let elevations_rad: Vec<f64> = elevations_deg.iter().map(|e| e.to_radians()).collect();
        let azimuths_rad: Vec<f64> =
            (0..columns).map(|c| TAU * c as f64 / columns as f64).collect();
        let directions = azimuths_rad
            .iter()
            .flat_map(|&azimuth| {
                let (sa, ca) = ComplexField::sin_cos(azimuth);
                elevations_rad.iter().map(move |&elevation| {
                    let (se, ce) = ComplexField::sin_cos(elevation);
                    Vector::new(ce * ca, ce * sa, se)
                })
            })
            .collect();
        Self {
            scan: Scan {
                version: 1,
                scan: 0,
                profile: config.profile,
                frame: "lidar_link",
                start_us: 0,
                period_us: PERIOD_US,
                // Every profile is mounted level and facing forward, so sensor
                // directions are also body directions.
                mount: Mount {
                    position_m: [0., 0., height_m],
                    sensor_to_flu_xyzw: [0., 0., 0., 1.],
                },
                limits_m: LIMITS_M,
                elevations_rad,
                // Whole microseconds, and the beams are cast at exactly these times.
                column_offset_us: (0..columns).map(|c| c * sweep_us / columns).collect(),
                azimuths_rad,
                ranges_m: Vec::new(),
                status: String::new(),
            },
            directions,
            column: 0,
            aligned: false,
        }
    }

    pub fn mount(&self) -> Mount {
        self.scan.mount
    }

    /// Call once per 1 ms physics tick with the states around that tick. Casts
    /// the columns that fall in `[before, after)`, each from the pose at its own
    /// time, and returns the scan when its last column is done.
    pub fn tick(&mut self, before: &SimState, after: &SimState, sim: &Simulation) -> Option<Scan> {
        let [t0, t1] = [before, after].map(|s| s.steps * 1000);
        if !self.aligned {
            // A scanner that starts between two scans waits for the next one.
            self.aligned = true;
            self.begin(t0.div_ceil(PERIOD_US));
        }
        let v = Vector::from_array;
        let (p0, p1) = (v(before.position_m), v(after.position_m));
        let (q0, q1) =
            (Rotation::from_array(before.quaternion), Rotation::from_array(after.quaternion));
        let channels = self.scan.elevations_rad.len();
        while let Some(offset) = self.scan.column_offset_us.get(self.column) {
            let time = self.scan.start_us + offset;
            if time >= t1 {
                return None;
            }
            debug_assert!(time >= t0, "tick must be called for every physics step");
            let s = (time - t0) as f64 / (t1 - t0) as f64;
            // The normalised lerp takes the shortest arc.
            let body = q0.lerp(q1, s);
            let origin = p0.lerp(p1, s) + body * v(self.scan.mount.position_m);
            for direction in &self.directions[self.column * channels..][..channels] {
                let (range, status) = match sim.surface_along(origin, body * *direction, LIMITS_M[1], time) {
                    None => (None, 'N'),
                    // Also inside the minimum range: the surface cannot be ranged at all.
                    Some((_, false)) => (None, 'U'),
                    Some((d, true)) if d < LIMITS_M[0] => (None, 'C'),
                    Some((d, true)) => (Some(d), 'H'),
                };
                self.scan.ranges_m.push(range);
                self.scan.status.push(status);
            }
            self.column += 1;
        }
        let done = self.scan.clone();
        self.begin(done.scan + 1);
        Some(done)
    }

    fn begin(&mut self, index: u64) {
        self.scan.scan = index;
        self.scan.start_us = index * PERIOD_US;
        self.scan.ranges_m.clear();
        self.scan.status.clear();
        self.column = 0;
    }
}

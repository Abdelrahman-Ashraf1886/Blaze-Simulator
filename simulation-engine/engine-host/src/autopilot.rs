use crate::flight_session::{external_diagnostic, external_plant};
use alamein_contract::frames::{
    flu_to_frd, velocity_enu_to_ned_mps, EnuM, FluToEnu, Rotation, V8_ORIGIN_DEG,
};
use engine_core::aero::BodyDrag;
use engine_core::flight::Flight;
use engine_core::propulsion::Propulsion;
use engine_core::sim::{SimState, Simulation, DEFAULT_DT_S};
use engine_core::vehicle::Vehicle;
use serde::Deserialize;
use serde_json::{json, Value};
use std::error::Error;
use std::ffi::OsString;
use std::fs;
use std::io::ErrorKind;
use std::net::{SocketAddr, TcpListener, UdpSocket};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

mod px4;
mod measurements;
mod custom;
use engine_core::sensors::{lidar, p05};

type Result<T> = std::result::Result<T, Box<dyn Error>>;
const TWIN_DESTINATION: &str = "127.0.0.1:14680";
const UNREAL_DESTINATION: &str = "127.0.0.1:14681";
const SIMULATION_TIMEOUT: Duration = Duration::from_secs(2);
const DEFAULT_MODEL: &str = include_str!("../../../scripts/release/fixtures/self-check.json");
const LIDAR_MODE: &str = "lidar is only available in sensor-stream";
const HELP: &str = "Usage: BlazeUAV.AppImage --autopilot MODE ENDPOINT [MODEL.json]
  custom-sitl    P06 IMU / Quad X TCP listener on loopback, e.g. 127.0.0.1:4570
  custom-hitl    P06 isolated serial bench at 921600 baud. Requires --isolated-bench.
  sensor-stream  Number of physics ticks, then a P05 Alamein model. Motors idle.
                 Add lidar to the model for one extra line per completed scan.
  px4-sitl       TCP simulator listen address, e.g. 127.0.0.1:4560
  px4-hitl       Serial device and baud, e.g. /dev/ttyACM0:921600
  ardupilot-sitl UDP listen address, e.g. 127.0.0.1:9002
  ardupilot-hitl UDP listen address for Simulation on Hardware JSON firmware
  ardupilot-params MODEL.json  Print the matching ArduPilot parameter file
  Add --sensor-profile-applied to ArduPilot runs after loading the parameter file.
  Add --aux-sensors for the negotiated custom v1 slow sensor extension.
  Add --pace-px4 to limit PX4 SITL to at most four times real time.
  Add --emit-trace for SITL evaluation on stdout (separate from sensor output).
  Add --emit-sensors to mirror P05 px4-sitl measurements to stdout as NDJSON.
  Add --practice-failures to ardupilot-sitl to read motor CHANNEL on|off lines on stdin.
  Add --unreal-view to forward digital twin poses to the local Unreal renderer.
MODEL.json defines the virtual vehicle, environment, motor channels, and sensor availability.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Model {
    vehicle_load: VehicleLoad,
    flight_start: Value,
    motor_channels: Vec<usize>,
    home: Option<Home>,
    pwm_range: Option<[u16; 2]>,
    sensor_profile: Option<SensorProfile>,
    #[serde(default, deserialize_with = "sensor_suite")]
    sensor_suite: Option<p05::Config>,
    #[serde(default, deserialize_with = "lidar_config")]
    lidar: Option<lidar::Config>,
    gnss_outage_ms: Option<[u64; 3]>,
    twin_project_id: Option<String>,
    twin_world_id: Option<TwinWorldId>,
    #[serde(rename = "visualization")]
    _visualization: Option<Value>,
}

// Only omission selects the legacy truth path. An explicit null is a bad profile.
fn sensor_suite<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Option<p05::Config>, D::Error> {
    p05::Config::deserialize(d).map(Some)
}

fn lidar_config<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Option<lidar::Config>, D::Error> {
    lidar::Config::deserialize(d).map(Some)
}

#[derive(Clone, Copy, Deserialize, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
enum TwinWorldId {
    Warehouse,
    Forest,
    CityStreet,
    Alamein,
    #[serde(rename = "alamein-v9")]
    AlameinV9,
    #[serde(rename = "pine-valley")]
    PineValley,
    #[serde(rename = "old-town")]
    OldTown,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SensorProfile {
    imu: bool,
    compass: bool,
    barometer: bool,
    gps: bool,
    position_estimator: bool,
}

impl Default for SensorProfile {
    fn default() -> Self {
        Self {
            imu: true,
            compass: true,
            barometer: true,
            gps: true,
            position_estimator: true,
        }
    }
}

impl SensorProfile {
    // This profile models a single-heading, GPS-based airframe.
    fn waypoint_aiding(self) -> bool {
        self.imu && self.compass && self.gps && self.position_estimator
    }

    fn ardupilot_params(self) -> String {
        let mut params = String::from("# Blaze UAV simulated vehicle. Use on SITL or dedicated Simulation on Hardware firmware.\n");
        let gps_position = if self.waypoint_aiding() { 3 } else { 0 };
        let height = if self.barometer { 1 } else { gps_position };
        let heading = i32::from(self.compass && self.imu);
        let entries = [
            ("AHRS_EKF_TYPE", 3),
            ("EK3_ENABLE", 1),
            ("EK3_SRC_OPTIONS", 0),
            ("SIM_IMU_COUNT", i32::from(self.imu)),
            ("SIM_BARO_COUNT", i32::from(self.barometer)),
            ("SIM_GPS1_ENABLE", i32::from(self.gps)),
            ("SIM_GPS2_ENABLE", 0),
            ("COMPASS_ENABLE", i32::from(self.compass)),
            ("COMPASS_USE", heading),
            ("COMPASS_USE2", 0),
            ("COMPASS_USE3", 0),
        ];
        for (name, value) in entries {
            params.push_str(&format!("{name},{value}\n"));
        }
        for source in 1..=3 {
            for (key, value) in [
                ("POSXY", gps_position),
                ("VELXY", gps_position),
                ("POSZ", height),
                ("VELZ", gps_position),
                ("YAW", heading),
            ] {
                params.push_str(&format!("EK3_SRC{source}_{key},{value}\n"));
            }
        }
        params
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VehicleLoad {
    vehicle: Value,
    propulsion: Value,
    aero: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Home {
    latitude_deg: f64,
    longitude_deg: f64,
    /// Altitude above mean sea level of the local zero plane.
    altitude_m: f64,
    /// Opt-in vertical datum: the world Z at which `altitude_m` applies.
    #[serde(default)]
    local_zero_up_m: f64,
    /// Opt-in geoid undulation N at the origin. Ellipsoid height = AMSL + N.
    /// Only the sidecar measurement mirror (ROS) uses it. MAVLink stays AMSL.
    #[serde(default)]
    geoid_undulation_m: Option<f64>,
}

impl Home {
    /// AMSL altitude of world Z = 0.
    fn origin_amsl_m(&self) -> f64 {
        self.altitude_m - self.local_zero_up_m
    }
}

struct Plant {
    sim: Simulation,
    flight: Flight,
    channels: Vec<usize>,
    home: Home,
    map_is_enu: bool,
    pwm_range: [u16; 2],
    sensors: SensorProfile,
    suite: Option<p05::Suite>,
    events: Vec<p05::Event>,
    lidar: Option<lidar::Scanner>,
    scans: Vec<lidar::Scan>,
    emit_sensors: bool,
    emit_trace: bool,
    pace_px4: bool,
    started: Instant,
    density_kg_m3: f64,
    twin: Option<TwinStream>,
    /// One bit per output channel whose motor has failed.
    failed_channels: Arc<AtomicU32>,
}

impl Plant {
    fn new(model: Model) -> Result<Self> {
        let describe = |errors| serde_json::to_string_pretty(&errors).unwrap_or_default();
        let vehicle = Vehicle::from_json(model.vehicle_load.vehicle).map_err(describe)?;
        let propulsion = Propulsion::from_json(model.vehicle_load.propulsion, &vehicle.definition)
            .map_err(describe)?;
        let aero = model
            .vehicle_load
            .aero
            .map(BodyDrag::from_json)
            .transpose()
            .map_err(describe)?;
        let (sim, flight, density_kg_m3) =
            external_plant(model.flight_start, &vehicle, &propulsion, aero)?;
        let mut unique = model.motor_channels.clone();
        unique.sort_unstable();
        unique.dedup();
        if model.motor_channels.len() != flight.motor_count()
            || unique.len() != flight.motor_count()
            || unique.iter().any(|channel| !(1..=32).contains(channel))
        {
            return Err(
                "motorChannels must specify one distinct, 1-based output channel per motor".into(),
            );
        }
        // Alamein geometry stays ENU in the physics world, including headless runs.
        let map_is_enu = matches!(model.twin_world_id, Some(TwinWorldId::Alamein | TwinWorldId::AlameinV9));
        if map_is_enu && model.home.is_none() {
            eprintln!("Alamein home altitude is a placeholder of 0 m AMSL. Set \"home\" for absolute heights. SRTM gives about 11 m at the origin.");
        }
        let home = model.home.unwrap_or(if map_is_enu {
            Home {
                latitude_deg: V8_ORIGIN_DEG[0],
                longitude_deg: V8_ORIGIN_DEG[1],
                altitude_m: 0.0, // Unsurveyed V8 placeholder. An explicit home takes precedence.
                local_zero_up_m: 0.0,
                geoid_undulation_m: None,
            }
        } else {
            Home {
                latitude_deg: 47.397742,
                longitude_deg: 8.545594,
                altitude_m: 488.0,
                local_zero_up_m: 0.0,
                geoid_undulation_m: None,
            }
        });
        if !(-89.0..=89.0).contains(&home.latitude_deg)
            || !(-180.0..=180.0).contains(&home.longitude_deg)
            || !(-1000.0..=10000.0).contains(&home.altitude_m)
        {
            return Err("home must contain valid latitude, longitude and AMSL altitude".into());
        }
        if !(-10000.0..=10000.0).contains(&home.local_zero_up_m)
            // Earth's geoid lies within about -110 m and +90 m of the ellipsoid.
            || home.geoid_undulation_m.is_some_and(|n| !(-120.0..=100.0).contains(&n))
        {
            return Err("home datum needs a finite localZeroUpM and a plausible geoidUndulationM".into());
        }
        let pwm_range = model.pwm_range.unwrap_or([1000, 2000]);
        if pwm_range[0] < 500 || pwm_range[0] >= pwm_range[1] || pwm_range[1] > 2500 {
            return Err(
                "pwmRange must contain increasing servo pulse endpoints in microseconds".into(),
            );
        }
        if model.sensor_suite.is_some() && (!map_is_enu || sim.config().dt_s != DEFAULT_DT_S) {
            return Err("sensorSuite requires the 1 kHz Alamein ENU plant".into());
        }
        if model.lidar.is_some() && model.sensor_suite.is_none() {
            return Err("lidar requires sensorSuite".into());
        }
        let mut suite = model.sensor_suite.map(|c| p05::Suite::new(c, home.origin_amsl_m()));
        if let Some(schedule) = model.gnss_outage_ms {
            suite.as_mut().ok_or("gnssOutageMs needs sensorSuite")?.set_gnss_outage(schedule)?;
        }
        Ok(Self {
            suite,
            emit_trace: false,
            pace_px4: false,
            events: Vec::new(),
            lidar: model.lidar.map(lidar::Scanner::new),
            scans: Vec::new(),
            emit_sensors: false,
            started: Instant::now(),
            sim,
            flight,
            channels: model.motor_channels,
            home,
            map_is_enu,
            pwm_range,
            sensors: model.sensor_profile.unwrap_or_default(),
            density_kg_m3,
            twin: None,
            failed_channels: Arc::default(),
        })
    }

    fn advance(&mut self, throttle: &[f64], steps: usize) -> Result<Sample> {
        let failed = self.failed_channels.load(Ordering::Relaxed);
        let working: Vec<_> = throttle.iter().zip(&self.channels)
            .map(|(&value, &channel)| if failed & (1 << (channel - 1)) == 0 { value } else { 0.0 })
            .collect();
        let throttle = working.as_slice();
        let before = self.sim.state();
        self.events.clear();
        self.scans.clear();
        for _ in 0..steps {
            let prior = self.suite.as_ref().map(|_| self.sim.state());
            self.flight.step(&mut self.sim, throttle);
            if let (Some(suite), Some(prior)) = (&mut self.suite, prior) {
                suite.tick(prior, &self.sim, self.flight.battery().current_a);
                if let Some(lidar) = &mut self.lidar {
                    self.scans.extend(lidar.tick(&prior, &self.sim.state(), &self.sim));
                }
            }
        }
        if let Some(reason) = self.flight.ended() {
            return Err(format!("virtual battery cutoff: {reason:?}").into());
        }
        let after = self.sim.state();
        if let Some(suite) = &mut self.suite {
            suite.drain(after.steps, &mut self.events);
            self.events.retain(|event| self.sensors.enabled(event.reading));
            if self.emit_sensors && !(self.events.is_empty() && self.scans.is_empty()) {
                self.write_measurements(std::io::stdout().lock(), after.steps)?;
            }
        }
        let dt = after.time_s - before.time_s;
        let gravity = self.sim.config().gravity_mps2;
        let world_accel = std::array::from_fn(|axis| {
            let difference = after.linear_velocity_mps[axis] - before.linear_velocity_mps[axis];
            if dt > 0.0 {
                difference / dt
            } else {
                0.0
            }
        });
        let [ax, ay, az] = world_accel;
        let [x, y, z, w] = after.quaternion;
        let specific_force = rotate([-x, -y, -z, w], [ax, ay, az + gravity]);
        // Rotate world vectors and body-to-world attitude only at the autopilot
        // boundary. Body rates and specific force always use FLU -> FRD.
        let (position, velocity, quaternion) = if self.map_is_enu {
            let orientation = Rotation::from_xyzw(after.quaternion)
                .ok_or("invalid Alamein vehicle orientation")?;
            (
                EnuM(after.com_m).ned().0,
                velocity_enu_to_ned_mps(after.linear_velocity_mps),
                FluToEnu(orientation).ned().0.wxyz(),
            )
        } else {
            (
                change_axes(after.com_m),
                change_axes(after.linear_velocity_mps),
                [w, x, -y, -z],
            )
        };
        let sample = Sample {
            state: after,
            gyro: flu_to_frd(after.angular_velocity_body_radps),
            accel: flu_to_frd(specific_force),
            position,
            velocity,
            quaternion,
        };
        if sample
            .gyro
            .iter()
            .chain(&sample.accel)
            .chain(&sample.position)
            .chain(&sample.velocity)
            .chain(&sample.quaternion)
            .any(|value| !value.is_finite())
        {
            return Err("non-finite virtual sensor sample".into());
        }
        if let Some(twin) = &mut self.twin {
            twin.publish(&self.sim, &self.flight, self.density_kg_m3);
        }
        Ok(sample)
    }

    // Never send truth or the scoring reference to the firmware.
    fn trace(&self, sample: &Sample, motors: &[f64], actuator_us: Option<u64>) -> Result<()> {
        if self.emit_trace {
            use std::io::Write;
            let gps = self.events.iter().find_map(|e| match e.reading {
                p05::Reading::Gnss { satellites, fix } => Some(json!({
                    "ms": e.sample_ms, "satellites": satellites, "valid": fix.is_some()
                })),
                _ => None,
            });
            let record = json!({
                "ms":sample.state.steps, "ned":sample.position, "velocity":sample.velocity,
                "motors":motors, "actuator_us":actuator_us, "gps":gps,
                "host_us":self.started.elapsed().as_micros() as u64
            });
            writeln!(std::io::stdout().lock(), "{record}")?;
        }
        Ok(())
    }

    fn validate_channels(&self, count: usize) -> Result<()> {
        if self.channels.iter().any(|&channel| channel > count) {
            return Err(format!(
                "motorChannels references an output beyond the {count} available channels"
            )
            .into());
        }
        Ok(())
    }
}

// Visualization runs on a separate, best-effort loopback channel. A closed or
// slow desktop must never stall the simulator and autopilot exchange.
struct TwinStream {
    socket: UdpSocket,
    destination: SocketAddr,
    unreal_destination: Option<SocketAddr>,
    project_id: String,
    mode: String,
    session_id: String,
    world_id: Option<TwinWorldId>,
    last_sent: Option<Instant>,
}

impl TwinStream {
    fn new(
        project_id: String,
        mode: &str,
        destination: SocketAddr,
        world_id: Option<TwinWorldId>,
    ) -> Result<Self> {
        if !(1..=100).contains(&project_id.len())
            || !project_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        {
            return Err("invalid twinProjectId".into());
        }
        let socket = UdpSocket::bind("127.0.0.1:0")?;
        socket.set_nonblocking(true)?;
        let started = SystemTime::now().duration_since(UNIX_EPOCH)?.as_micros();
        let session_id = format!("{started}-{}", std::process::id());
        Ok(Self {
            socket,
            destination,
            unreal_destination: None,
            project_id,
            mode: mode.to_owned(),
            session_id,
            world_id,
            last_sent: None,
        })
    }

    fn publish(&mut self, sim: &Simulation, flight: &Flight, density_kg_m3: f64) {
        let now = Instant::now();
        if self
            .last_sent
            .is_some_and(|last| now.duration_since(last) < Duration::from_millis(33))
        {
            return;
        }
        self.last_sent = Some(now);
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Packet<'a, T> {
            version: u8,
            project_id: &'a str,
            mode: &'a str,
            session_id: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            world_id: Option<TwinWorldId>,
            diagnostic: T,
            #[serde(skip_serializing_if = "Option::is_none")]
            lidar: Option<Value>,
        }
        let lidar = self.unreal_destination.map(|_| {
            const BEAMS: usize = 36;
            const MAX_RANGE_M: f64 = 40.0;
            let angular_step = std::f64::consts::TAU / BEAMS as f64;
            let ranges_m: [Option<f64>; BEAMS] = std::array::from_fn(|index| {
                let (left, forward) = (index as f64 * angular_step).sin_cos();
                sim.external_range_m([forward, left, 0.0], MAX_RANGE_M)
            });
            json!({
                "originBodyM": [0.0, 0.0, 0.0],
                "startAngleRad": 0.0,
                "angleIncrementRad": angular_step,
                "maxRangeM": MAX_RANGE_M,
                "rangesM": ranges_m.as_slice(),
            })
        });
        let packet = Packet {
            version: 1,
            project_id: &self.project_id,
            mode: &self.mode,
            session_id: &self.session_id,
            world_id: self.world_id,
            diagnostic: external_diagnostic(sim.state(), flight, density_kg_m3),
            lidar,
        };
        if let Ok(bytes) = serde_json::to_vec(&packet) {
            let _ = self.socket.send_to(&bytes, self.destination);
            if let Some(destination) = self.unreal_destination {
                let _ = self.socket.send_to(&bytes, destination);
            }
        }
    }
}

#[derive(Clone, Copy)]
struct Sample {
    state: SimState,
    gyro: [f64; 3],
    accel: [f64; 3],
    position: [f64; 3],
    velocity: [f64; 3],
    quaternion: [f64; 4],
}

fn change_axes([x, y, z]: [f64; 3]) -> [f64; 3] {
    [x, -y, -z]
}

fn rotate([x, y, z, w]: [f64; 4], v: [f64; 3]) -> [f64; 3] {
    let u = [x, y, z];
    let cross =
        |[a, b, c]: [f64; 3], [d, e, f]: [f64; 3]| [b * f - c * e, c * d - a * f, a * e - b * d];
    let uv = cross(u, v);
    let uuv = cross(u, uv);
    std::array::from_fn(|axis| v[axis] + 2.0 * (w * uv[axis] + uuv[axis]))
}

pub(super) fn run(args: impl Iterator<Item = OsString>) -> Result<()> {
    let mut args: Vec<_> = args.collect();
    if let [mode, path] = args.as_slice() {
        if mode == "ardupilot-params" {
            let model: Model = serde_json::from_slice(&fs::read(path)?)?;
            if model.sensor_suite.is_some() {
                return Err("sensorSuite is not available on ArduPilot JSON".into());
            }
            if model.lidar.is_some() {
                return Err(LIDAR_MODE.into());
            }
            print!(
                "{}",
                model.sensor_profile.unwrap_or_default().ardupilot_params()
            );
            return Ok(());
        }
    }
    let mut profile_applied = false;
    let mut unreal_view = false;
    let mut emit_sensors = false;
    let mut emit_trace = false;
    let mut pace_px4 = false;
    let mut isolated_bench = false;
    let mut auxiliary = false;
    let mut practice_failures = false;
    args.retain(|arg| {
        if arg == "--practice-failures" {
            practice_failures = true;
            return false;
        }
        if arg == "--sensor-profile-applied" {
            profile_applied = true;
            false
        } else if arg == "--aux-sensors" {
            auxiliary = true;
            false
        } else if arg == "--isolated-bench" {
            isolated_bench = true;
            false
        } else if arg == "--pace-px4" {
            pace_px4 = true;
            false
        } else if arg == "--emit-trace" {
            emit_trace = true;
            false
        } else if arg == "--emit-sensors" {
            emit_sensors = true;
            false
        } else if arg == "--unreal-view" {
            unreal_view = true;
            false
        } else {
            true
        }
    });
    if args.is_empty() || args == ["--help"] {
        println!("{HELP}");
        return Ok(());
    }
    let [mode, endpoint, model @ ..] = args.as_slice() else {
        return Err(HELP.into());
    };
    if model.len() > 1 {
        return Err(HELP.into());
    }
    let mode = mode.to_str().ok_or("invalid mode")?;
    let endpoint = endpoint.to_str().ok_or("invalid endpoint")?;
    let model = if let Some(path) = model.first() {
        serde_json::from_slice(&fs::read(path)?)?
    } else {
        demo_model()?
    };
    if pace_px4 && mode != "px4-sitl" {
        return Err("--pace-px4 requires px4-sitl".into());
    }
    if emit_trace && (emit_sensors || !matches!(mode, "px4-sitl" | "ardupilot-sitl" | "custom-sitl")) {
        return Err("--emit-trace requires SITL without --emit-sensors".into());
    }
    if auxiliary && !matches!(mode, "custom-sitl" | "custom-hitl") {
        return Err("--aux-sensors requires a custom adapter".into());
    }
    if model.gnss_outage_ms.is_some() && !auxiliary && !matches!(mode, "px4-sitl" | "sensor-stream") {
        return Err("GNSS scenarios require px4-sitl, sensor-stream or --aux-sensors".into());
    }
    if model.lidar.is_some() && mode != "sensor-stream" {
        return Err(LIDAR_MODE.into());
    }
    if practice_failures && mode != "ardupilot-sitl" {
        return Err("--practice-failures requires ardupilot-sitl".into());
    }
    if isolated_bench != (mode == "custom-hitl") {
        return Err("--isolated-bench is required exclusively for custom-hitl".into());
    }
    if matches!(mode, "custom-sitl" | "custom-hitl") {
        if emit_sensors || profile_applied {
            return Err("custom firmware v1 does not take a sensor stream or an ArduPilot profile".into());
        }
        let mut model = model;
        let twin = twin_stream(&mut model, mode, unreal_view)?;
        let mut plant = Plant::new(model)?;
        plant.twin = twin;
        plant.emit_trace = emit_trace;
        return custom::run(plant, endpoint, isolated_bench, auxiliary);
    }
    let has_sensor_profile = model.sensor_profile.is_some();
    let mut model = model;
    if model.sensor_suite.is_some() && !matches!(mode, "sensor-stream" | "px4-sitl") {
        return Err("sensorSuite requires px4-sitl, sensor-stream or the custom firmware bridge".into());
    }
    if (emit_sensors || mode == "sensor-stream") && model.sensor_suite.is_none() {
        return Err("measurement output requires sensorSuite".into());
    }
    // A sensor stream has no viewer, so it opens no socket.
    let twin = if mode == "sensor-stream" { None } else { twin_stream(&mut model, mode, unreal_view)? };
    let mut plant = Plant::new(model)?;
    plant.emit_trace = emit_trace;
    plant.pace_px4 = pace_px4;
    plant.emit_sensors = emit_sensors || mode == "sensor-stream";
    if mode == "sensor-stream" {
        let ticks = endpoint.parse::<u64>()?;
        if !(1..=3_600_000).contains(&ticks) {
            return Err("sensor-stream requires 1..=3600000 ticks".into());
        }
        let idle = vec![0.; plant.channels.len()];
        for _ in 0..ticks {
            plant.advance(&idle, 1)?;
        }
        return Ok(());
    }
    plant.twin = twin;
    if !plant.sensors.waypoint_aiding() {
        eprintln!("Waypoint aiding is unavailable in this sensor profile (requires IMU, compass, GPS and a position estimator).");
    }
    match mode {
        "px4-sitl" => {
            plant.validate_channels(16)?;
            let address: SocketAddr = endpoint.parse()?;
            if !address.ip().is_loopback() {
                return Err("PX4 SITL simulator socket must use loopback".into());
            }
            let listener = TcpListener::bind(address)?;
            eprintln!("Waiting for PX4 SITL at {}", listener.local_addr()?);
            let (stream, _) = listener.accept()?;
            stream.set_read_timeout(Some(Duration::from_millis(1)))?;
            stream.set_write_timeout(Some(Duration::from_millis(200)))?;
            stream.set_nodelay(true)?;
            px4::run(plant, stream.try_clone()?, stream, false)
        }
        "px4-hitl" => {
            plant.validate_channels(16)?;
            let (device, baud) = endpoint.rsplit_once(':').ok_or("expected DEVICE:BAUD")?;
            let port = serialport::new(device, baud.parse::<u32>()?)
                .timeout(Duration::from_millis(1))
                .open()?;
            px4::run(plant, port.try_clone()?, port, true)
        }
        "ardupilot-sitl" | "ardupilot-hitl" => {
            if has_sensor_profile && !profile_applied {
                return Err("generate the settings with ardupilot-params, apply them to the simulation firmware, then pass --sensor-profile-applied".into());
            }
            let address: SocketAddr = endpoint.parse()?;
            if mode == "ardupilot-sitl" && !address.ip().is_loopback() {
                return Err("ArduPilot SITL simulator socket must use loopback".into());
            }
            if practice_failures {
                let failed = Arc::clone(&plant.failed_channels);
                std::thread::spawn(move || read_failures(std::io::stdin().lock(), &failed));
            }
            ardupilot(plant, UdpSocket::bind(address)?)
        }
        _ => Err(HELP.into()),
    }
}

/// The pose stream for the desktop and the Unreal viewer, when the model comes from a Blaze project.
fn twin_stream(model: &mut Model, mode: &str, unreal_view: bool) -> Result<Option<TwinStream>> {
    let Some(project_id) = model.twin_project_id.take() else {
        return if unreal_view { Err("--unreal-view requires a model exported from a Blaze project".into()) } else { Ok(None) };
    };
    let mut twin = TwinStream::new(project_id, mode, TWIN_DESTINATION.parse()?, model.twin_world_id)?;
    if unreal_view {
        twin.unreal_destination = Some(UNREAL_DESTINATION.parse()?);
    }
    Ok(Some(twin))
}

fn demo_model() -> Result<Model> {
    let mut fixture: Value = serde_json::from_str(DEFAULT_MODEL)?;
    let mut vehicle_load = fixture["vehicleLoad"].take();
    vehicle_load
        .as_object_mut()
        .ok_or("invalid demo vehicle")?
        .remove("type");
    let mut flight_start = fixture["flight"]["requests"][0].take();
    let settings = flight_start
        .as_object_mut()
        .ok_or("invalid demo environment")?;
    for key in [
        "type",
        "controller",
        "sensors",
        "sampleEverySteps",
        "startPositionM",
    ] {
        settings.remove(key);
    }
    settings.insert("startClearanceM".into(), json!(0.0));
    settings.insert(
        "environment".into(),
        json!({"ground":{"friction":0.6,"restitution":0.0},"obstacles":[]}),
    );
    let channels = [1, 2, 3, 4];
    Ok(serde_json::from_value(
        json!({"vehicleLoad":vehicle_load,"flightStart":flight_start,"motorChannels":channels}),
    )?)
}

/// Applies "motor CHANNEL on|off" lines until the input closes. Anything else is ignored.
fn read_failures(input: impl std::io::BufRead, failed: &AtomicU32) {
    for line in input.lines().map_while(std::result::Result::ok) {
        let words: Vec<_> = line.split_whitespace().collect();
        let ["motor", channel, state] = words[..] else { continue };
        let Some(bit) = channel.parse::<u32>().ok().filter(|n| (1..=32).contains(n)).map(|n| 1 << (n - 1)) else { continue };
        match state {
            "off" => { failed.fetch_or(bit, Ordering::Relaxed); }
            "on" => { failed.fetch_and(!bit, Ordering::Relaxed); }
            _ => {}
        }
    }
}

struct ServoFrame<'a> {
    rate: u16,
    count: u32,
    pwm: &'a [u8],
}

fn servo_frame(bytes: &[u8]) -> Option<ServoFrame<'_>> {
    let magic = u16::from_le_bytes(bytes.get(..2)?.try_into().ok()?);
    if !matches!((magic, bytes.len()), (18458, 40) | (29569, 72)) {
        return None;
    }
    let rate = u16::from_le_bytes(bytes[2..4].try_into().ok()?);
    if !(10..=2000).contains(&rate) {
        return None;
    }
    Some(ServoFrame {
        rate,
        count: u32::from_le_bytes(bytes[4..8].try_into().ok()?),
        pwm: &bytes[8..],
    })
}

fn ardupilot_timestamp_after(previous_s: f64, steps: usize) -> f64 {
    // ArduPilot truncates the difference between consecutive JSON timestamps
    // to whole microseconds. Round up one representable float when needed
    // so a nominal 4 ms frame cannot arrive as 3999 µs.
    let elapsed_us = (steps as f64 * DEFAULT_DT_S * 1e6).round();
    let timestamp = previous_s + elapsed_us / 1e6;
    if (timestamp - previous_s) * 1e6 < elapsed_us {
        timestamp.next_up()
    } else {
        timestamp
    }
}

fn ardupilot(plant: Plant, socket: UdpSocket) -> Result<()> {
    ardupilot_with_timeout(plant, socket, SIMULATION_TIMEOUT)
}

fn ardupilot_with_timeout(mut plant: Plant, socket: UdpSocket, timeout: Duration) -> Result<()> {
    let mut deadline: Option<Instant> = None;
    let expired = || {
        std::io::Error::new(
            ErrorKind::TimedOut,
            format!(
                "ArduPilot JSON timed out after {} ms without a new frame. Restart the virtual vehicle.",
                timeout.as_millis()
            ),
        )
    };
    eprintln!("Waiting for ArduPilot JSON at {}", socket.local_addr()?);
    let mut bytes = [0; 1024];
    let mut peer = None;
    let mut last_count = None;
    let mut last_packet = String::new();
    let mut residual = 0.0;
    let mut wire_timestamp_s = 0.0;
    loop {
        // Wait for the first pilot. Once connected, only a fresh valid frame
        // renews the deadline, even when retries or malformed packets arrive.
        if let Some(end) = deadline {
            let remaining = end.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(expired().into());
            }
            socket.set_read_timeout(Some(remaining))?;
        }
        let (len, from) = match socket.recv_from(&mut bytes) {
            Err(error) if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                continue;
            }
            result => result?,
        };
        if deadline.is_some_and(|end| Instant::now() >= end) {
            return Err(expired().into());
        }
        if peer.is_some_and(|address| address != from) {
            continue;
        }
        let Some(frame) = servo_frame(&bytes[..len]) else {
            continue;
        };
        plant.validate_channels(frame.pwm.len() / 2)?;
        if peer.is_none() {
            eprintln!("ArduPilot JSON connected from {from}");
            socket.connect(from)?;
            peer = Some(from);
        }
        if last_count == Some(frame.count) {
            socket.send(last_packet.as_bytes())?;
            continue;
        }
        if let Some(count) = last_count {
            if frame.count.wrapping_sub(count) > u32::MAX / 2 {
                return Err("ArduPilot frame counter reset; restart the virtual vehicle".into());
            }
        }
        last_count = Some(frame.count);
        deadline = Some(Instant::now() + timeout);
        let [min, max] = plant.pwm_range;
        let throttle: Vec<_> = plant
            .channels
            .iter()
            .map(|channel| {
                let index = (channel - 1) * 2;
                let pulse = u16::from_le_bytes([frame.pwm[index], frame.pwm[index + 1]]);
                f64::from(pulse.clamp(min, max) - min) / f64::from(max - min)
            })
            .collect();
        residual += 1.0 / (f64::from(frame.rate) * DEFAULT_DT_S);
        // ArduCopter can start at 1200 Hz before applying its configured rate.
        // Send a first physics step immediately, then carry the time debt forward.
        let steps = (residual.floor() as usize).max(usize::from(last_packet.is_empty()));
        residual -= steps as f64;
        if steps == 0 {
            socket.send(last_packet.as_bytes())?;
            continue;
        }
        let sample = plant.advance(&throttle, steps)?;
        plant.trace(&sample, &throttle, None)?;
        let battery = plant.flight.battery();
        wire_timestamp_s = ardupilot_timestamp_after(wire_timestamp_s, steps);
        let packet = json!({
            "timestamp":wire_timestamp_s,
            "imu":{"gyro":sample.gyro,"accel_body":sample.accel},
            "position":sample.position,"velocity":sample.velocity,"quaternion":sample.quaternion,
            "battery":{"voltage":battery.voltage_v,"current":battery.current_a}
        });
        last_packet = format!("\n{packet}\n");
        socket.send(last_packet.as_bytes())?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mavlink::common::{
        MavAutopilot, MavMessage, MavModeFlag, HEARTBEAT_DATA, HIL_ACTUATOR_CONTROLS_DATA,
    };
    use mavlink::{peek_reader::PeekReader, MavHeader};
    use std::net::TcpStream;
    use std::thread;

    #[test]
    fn alamein_stair_reaches_the_autopilot_in_ned_without_rotating_the_twin() {
        let mut model = demo_model().unwrap();
        let campus: TwinWorldId = serde_json::from_str(r#""alamein""#).unwrap();
        assert_eq!(json!(campus), "alamein");
        let v9: TwinWorldId = serde_json::from_str(r#""alamein-v9""#).unwrap();
        assert_eq!(json!(v9), "alamein-v9");
        let valley: TwinWorldId = serde_json::from_str(r#""pine-valley""#).unwrap();
        assert_eq!(json!(valley), "pine-valley");
        let town: TwinWorldId = serde_json::from_str(r#""old-town""#).unwrap();
        assert_eq!(json!(town), "old-town");
        model.twin_world_id = Some(campus);
        model.flight_start["startPositionM"] = json!([429.1924, 105.1165, 0.0]);
        let mut plant = Plant::new(model).unwrap();
        assert_eq!(plant.home.latitude_deg, 30.828385);
        assert_eq!(plant.home.longitude_deg, 28.880146);
        assert_eq!(plant.home.altitude_m, 0.0);
        let sample = plant.advance(&[0.0; 4], 0).unwrap();
        assert_eq!(sample.state.com_m[..2], [429.1924, 105.1165]);
        assert_eq!(sample.position[..2], [105.1165, 429.1924]);
        let h = std::f64::consts::FRAC_1_SQRT_2;
        assert_eq!(sample.quaternion, [h, 0., 0., h]);
        assert_eq!(sample.accel, [0., 0., -plant.sim.config().gravity_mps2]);
    }

    #[test]
    fn a_failed_motor_stops_until_it_is_restored() {
        let failed = AtomicU32::new(0);
        read_failures(&b"motor 2 off\nmotor 0 off\nmotor 33 off\nmotor x off\nstop\nmotor 3 off\nmotor 3 on\n"[..], &failed);
        assert_eq!(failed.load(Ordering::Relaxed), 0b10);
        let spin = |mask| {
            let mut plant = Plant::new(demo_model().unwrap()).unwrap();
            plant.failed_channels.store(mask, Ordering::Relaxed);
            plant.advance(&[0.5; 4], 200).unwrap().state.linear_velocity_mps[2]
        };
        assert_eq!(spin(0), spin(0b1_0000));
        assert!(spin(0b10) < spin(0));
    }

    fn lidar_json(lidar: Value) -> Value {
        let fixture: Value = serde_json::from_str(DEFAULT_MODEL).unwrap();
        let mut load = fixture["vehicleLoad"].clone();
        load.as_object_mut().unwrap().remove("type");
        json!({
            "vehicleLoad": load, "flightStart": demo_model().unwrap().flight_start,
            "motorChannels": [1, 2, 3, 4], "twinWorldId": "alamein",
            "sensorSuite": {"mode": "ideal", "seed": 42}, "lidar": lidar
        })
    }

    #[test]
    fn lidar_model_field_is_strict_and_only_streams() {
        let parse = |v| serde_json::from_value::<Model>(v);
        for bad in [json!(null), json!({}), json!({"profile": "scan-32"}), json!({"profile": "scan-16", "rate": 1})] {
            assert!(parse(lidar_json(bad.clone())).is_err(), "{bad}");
        }
        let good = lidar_json(json!({"profile": "scan-16"}));
        let mut bare = good.clone();
        bare.as_object_mut().unwrap().remove("sensorSuite");
        let error = Plant::new(parse(bare.clone()).unwrap()).err().unwrap();
        assert_eq!(error.to_string(), "lidar requires sensorSuite");
        // Every other mode refuses before it opens a socket or a port.
        let path = std::env::temp_dir().join(format!("blaze-lidar-{}.json", std::process::id()));
        let attempt = |model: &Value, args: &[&str]| {
            fs::write(&path, model.to_string()).unwrap();
            let args = args.iter().map(OsString::from).chain([path.clone().into_os_string()]);
            run(args).unwrap_err().to_string()
        };
        for mode in ["px4-sitl", "px4-hitl", "ardupilot-sitl", "ardupilot-hitl", "custom-sitl"] {
            assert_eq!(attempt(&good, &[mode, "none"]), LIDAR_MODE, "{mode}");
        }
        assert_eq!(attempt(&good, &["--emit-sensors", "px4-sitl", "none"]), LIDAR_MODE);
        assert_eq!(attempt(&bare, &["ardupilot-params"]), LIDAR_MODE);
        fs::remove_file(&path).unwrap();
    }

    #[test]
    fn lidar_lines_follow_the_events_and_leave_them_unchanged() {
        let stream = |lidar: bool| {
            let mut value = lidar_json(json!({"profile": "reference-36"}));
            if !lidar {
                value.as_object_mut().unwrap().remove("lidar");
            }
            let mut plant = Plant::new(serde_json::from_value(value).unwrap()).unwrap();
            let (mut events, mut scans) = (Vec::new(), Vec::new());
            for tick in 1..=250 {
                plant.advance(&[0.; 4], 1).unwrap();
                let mut out = Vec::new();
                plant.write_measurements(&mut out, tick).unwrap();
                for line in std::str::from_utf8(&out).unwrap().lines() {
                    let mut row: Value = serde_json::from_str(line).unwrap();
                    if row.get("lidar").is_some() {
                        assert_eq!(row.as_object().unwrap().len(), 1);
                        assert!(line.starts_with(r#"{"lidar":{"version":1,"scan":"#));
                        scans.push((tick, row["lidar"]["start_us"].as_u64().unwrap()));
                    } else {
                        row.as_object_mut().unwrap().remove("host_receipt_us").unwrap();
                        events.push(row.to_string());
                    }
                }
            }
            (events, scans)
        };
        let (events, scans) = stream(true);
        assert_eq!(scans, [(1, 0), (101, 100_000), (201, 200_000)]);
        assert!(events.len() > 60); // The 250 Hz IMU alone gives 62.
        assert_eq!(stream(false), (events, vec![]));
    }

    #[test]
    fn alamein_honours_custom_home_and_preserves_body_measurements() {
        let mut model = demo_model().unwrap();
        model.twin_world_id = Some(TwinWorldId::Alamein);
        model.home = Some(Home {
            latitude_deg: 31.,
            longitude_deg: 29.,
            altitude_m: 22.,
            local_zero_up_m: 0.,
            geoid_undulation_m: None,
        });
        let mut campus = Plant::new(model).unwrap();
        assert_eq!(campus.home.latitude_deg, 31.);
        assert_eq!(campus.home.longitude_deg, 29.);
        assert_eq!(campus.home.altitude_m, 22.);
        let mut old = Plant::new(demo_model().unwrap()).unwrap();
        assert_eq!(old.home.latitude_deg, 47.397742);
        assert_eq!(old.home.longitude_deg, 8.545594);
        assert_eq!(old.home.altitude_m, 488.);
        let motors = [0.8, 0.2, 0.4, 0.1];
        let a = campus.advance(&motors, 4).unwrap();
        let b = old.advance(&motors, 4).unwrap();
        assert_eq!(a.gyro, b.gyro);
        assert_eq!(a.accel, b.accel);
        assert_eq!(a.velocity, [-b.velocity[1], b.velocity[0], b.velocity[2]]);
        assert_eq!(a.position, [-b.position[1], b.position[0], b.position[2]]);
        assert_eq!(campus.sim.state_hash(), old.sim.state_hash());
    }

    #[test]
    fn digital_twin_receives_pose_and_motor_states_from_the_same_plant() {
        let receiver = UdpSocket::bind("127.0.0.1:0").unwrap();
        receiver.set_read_timeout(Some(SIMULATION_TIMEOUT)).unwrap();
        let unreal = UdpSocket::bind("127.0.0.1:0").unwrap();
        unreal.set_read_timeout(Some(SIMULATION_TIMEOUT)).unwrap();
        let make_plant = || {
            let mut model = demo_model().unwrap();
            model.flight_start["environment"]["obstacles"] = json!([{
                "type": "box", "id": "lidar-wall", "center": [5.0, 0.0, 1.0],
                "halfExtents": [1.0, 1.0, 1.0], "quaternion": [0.0, 0.0, 0.0, 1.0],
                "friction": 0.6, "restitution": 0.0,
            }]);
            Plant::new(model).unwrap()
        };
        let mut plant = make_plant();
        plant.twin = Some(
            TwinStream::new(
                "project-123".into(),
                "px4-sitl",
                receiver.local_addr().unwrap(),
                Some(TwinWorldId::Forest),
            )
            .unwrap(),
        );
        plant.twin.as_mut().unwrap().unreal_destination = Some(unreal.local_addr().unwrap());
        let sample = plant.advance(&[0.2; 4], 4).unwrap();
        let mut headless = make_plant();
        headless.advance(&[0.2; 4], 4).unwrap();
        assert_eq!(headless.sim.state_hash(), plant.sim.state_hash());
        let mut bytes = [0; 16_384];
        let len = receiver.recv(&mut bytes).unwrap();
        let mut unreal_bytes = [0; 16_384];
        let unreal_len = unreal.recv(&mut unreal_bytes).unwrap();
        assert_eq!(&bytes[..len], &unreal_bytes[..unreal_len]);
        let packet: Value = serde_json::from_slice(&bytes[..len]).unwrap();
        assert_eq!(packet["projectId"], "project-123");
        assert_eq!(packet["mode"], "px4-sitl");
        assert_eq!(packet["worldId"], "forest");
        let ranges = packet["lidar"]["rangesM"].as_array().unwrap();
        assert_eq!(ranges.len(), 36);
        assert!((ranges[0].as_f64().unwrap() - 4.0).abs() < 1e-6);
        assert!(ranges[18].is_null(), "The rearward beam misses the wall");
        let height = plant.sim.state().position_m[2];
        let ground_range = plant.sim.external_range_m([0.0, 0.0, -1.0], 40.0).unwrap();
        assert!((ground_range - height).abs() < 1e-9);
        let state = &packet["diagnostic"]["state"];
        let position = serde_json::from_value::<[f64; 3]>(state["positionM"].clone()).unwrap();
        let quaternion = serde_json::from_value::<[f64; 4]>(state["quaternion"].clone()).unwrap();
        for (actual, expected) in position
            .into_iter()
            .zip(sample.state.position_m)
            .chain(quaternion.into_iter().zip(sample.state.quaternion))
        {
            assert!((actual - expected).abs() < 1e-12);
        }
        assert_eq!(packet["diagnostic"]["motors"].as_array().unwrap().len(), 4);
        assert_eq!(packet["diagnostic"]["motors"][0]["throttle"], 0.2);
    }

    #[test]
    fn ardupilot_removes_horizontal_aiding_for_missing_heading_or_estimator() {
        let complete = SensorProfile::default();
        for profile in [
            SensorProfile {
                compass: false,
                ..complete
            },
            SensorProfile {
                gps: false,
                ..complete
            },
            SensorProfile {
                position_estimator: false,
                ..complete
            },
            SensorProfile {
                imu: false,
                ..complete
            },
        ] {
            assert!(!profile.waypoint_aiding());
            let params = profile.ardupilot_params();
            assert!(params.contains("AHRS_EKF_TYPE,3\n"));
            assert!(params.contains("EK3_SRC1_POSZ,1\n"));
            for source in 1..=3 {
                assert!(params.contains(&format!("EK3_SRC{source}_POSXY,0\n")));
                assert!(params.contains(&format!("EK3_SRC{source}_VELXY,0\n")));
            }
        }
        assert!(complete.ardupilot_params().contains("EK3_SRC1_POSXY,3\n"));
        assert!(SensorProfile {
            barometer: false,
            ..complete
        }
        .ardupilot_params()
        .contains("SIM_BARO_COUNT,0\n"));
    }

    #[test]
    fn ardupilot_four_millisecond_frames_survive_firmware_clock_conversion() {
        let mut wire_s = 0.0;
        let mut firmware_us = 0;
        for _ in 0..15_000 {
            let next_s = ardupilot_timestamp_after(wire_s, 4);
            firmware_us = (firmware_us as f64 + (next_s - wire_s) * 1e6) as u64;
            wire_s = next_s;
        }
        assert_eq!(firmware_us, 60_000_000);
        assert!((wire_s - 60.0).abs() < 1e-8);
    }

    #[test]
    fn ardupilot_retries_and_bad_packets_cannot_extend_a_stalled_session() {
        let plant = Plant::new(demo_model().unwrap()).unwrap();
        let server = UdpSocket::bind("127.0.0.1:0").unwrap();
        let client = UdpSocket::bind("127.0.0.1:0").unwrap();
        client.set_read_timeout(Some(SIMULATION_TIMEOUT)).unwrap();
        client.connect(server.local_addr().unwrap()).unwrap();
        let worker = thread::spawn(move || {
            ardupilot_with_timeout(plant, server, Duration::from_millis(120))
                .unwrap_err()
                .to_string()
        });
        let mut request = [0_u8; 40];
        request[0..2].copy_from_slice(&18458_u16.to_le_bytes());
        request[2..4].copy_from_slice(&500_u16.to_le_bytes());
        client.send(&request).unwrap();
        client.recv(&mut [0_u8; 1024]).unwrap();
        let start = Instant::now();
        while !worker.is_finished() && start.elapsed() < Duration::from_millis(600) {
            // A connected UDP socket may report ICMP refusal during teardown.
            let _ = client.send(&request);
            let _ = client.send(b"partial");
            thread::sleep(Duration::from_millis(5));
        }
        let stopped_during_retries = worker.is_finished();
        assert!(worker.join().unwrap().contains("timed out after 120 ms"));
        assert!(stopped_during_retries);
    }

    #[test]
    fn ardupilot_json_replies_to_virtual_outputs_and_repeats_duplicate_frames() {
        let plant = Plant::new(demo_model().unwrap()).unwrap();
        let server = UdpSocket::bind("127.0.0.1:0").unwrap();
        let client = UdpSocket::bind("127.0.0.1:0").unwrap();
        client.set_read_timeout(Some(SIMULATION_TIMEOUT)).unwrap();
        client.connect(server.local_addr().unwrap()).unwrap();
        let worker = thread::spawn(move || ardupilot(plant, server).unwrap_err().to_string());
        let mut request = [0_u8; 40];
        request[0..2].copy_from_slice(&18458_u16.to_le_bytes());
        request[2..4].copy_from_slice(&400_u16.to_le_bytes());
        for output in request[8..].chunks_exact_mut(2) {
            output.copy_from_slice(&1000_u16.to_le_bytes());
        }
        let exchange = |request: &[u8]| {
            client.send(request).unwrap();
            let mut response = [0_u8; 1024];
            let len = client.recv(&mut response).unwrap();
            serde_json::from_slice::<Value>(&response[..len]).unwrap()
        };
        let first = exchange(&request);
        assert_eq!(first["timestamp"], 0.002);
        assert_eq!(first["quaternion"].as_array().unwrap().len(), 4);
        assert_eq!(exchange(&request), first);
        request[4..8].copy_from_slice(&1_u32.to_le_bytes());
        let second = exchange(&request)["timestamp"].as_f64().unwrap();
        assert!((second - 0.005).abs() < 1e-14);
        request[2..4].copy_from_slice(&1200_u16.to_le_bytes());
        request[4..8].copy_from_slice(&2_u32.to_le_bytes());
        assert_eq!(exchange(&request)["timestamp"], second);
        request[4..8].copy_from_slice(&3_u32.to_le_bytes());
        assert!((exchange(&request)["timestamp"].as_f64().unwrap() - 0.006).abs() < 1e-14);
        request[4..8].copy_from_slice(&0_u32.to_le_bytes());
        client.send(&request).unwrap();
        assert!(worker.join().unwrap().contains("counter reset"));
    }

    #[test]
    fn px4_mavlink_provides_virtual_imu_and_accepts_actuator_frames() {
        let plant = Plant::new(demo_model().unwrap()).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        client.set_read_timeout(Some(SIMULATION_TIMEOUT)).unwrap();
        let (server, _) = listener.accept().unwrap();
        server
            .set_read_timeout(Some(Duration::from_millis(1)))
            .unwrap();
        let worker = thread::spawn(move || {
            assert!(px4::run(plant, server.try_clone().unwrap(), server, false).is_err());
        });
        let header = MavHeader {
            system_id: 1,
            component_id: 1,
            sequence: 0,
        };
        let heartbeat = HEARTBEAT_DATA {
            autopilot: MavAutopilot::MAV_AUTOPILOT_PX4,
            mavlink_version: 3,
            ..Default::default()
        };
        mavlink::write_v2_msg(&mut client, header, &MavMessage::HEARTBEAT(heartbeat)).unwrap();
        let controls = HIL_ACTUATOR_CONTROLS_DATA {
            time_usec: 1,
            mode: MavModeFlag::MAV_MODE_FLAG_SAFETY_ARMED,
            controls: [0.2; 16],
            ..Default::default()
        };
        mavlink::write_v2_msg(
            &mut client,
            header,
            &MavMessage::HIL_ACTUATOR_CONTROLS(controls),
        )
        .unwrap();
        let mut reader = PeekReader::new(client);
        let (_, MavMessage::HIL_SENSOR(sensor)) =
            mavlink::read_v2_msg::<MavMessage, _>(&mut reader).unwrap()
        else {
            panic!("expected simulated IMU");
        };
        assert!(sensor.time_usec > 0);
        assert!(sensor.zacc < 0.0);
        drop(reader);
        worker.join().unwrap();
    }
}

//! Experimental P06 IMU/Quad X adapter. The only actuator sink is Plant.
//! No board flashing, RC link, physical PWM output or access to truth.
use super::{Plant, Result};
use engine_core::sensors::p05::Reading;
use engine_core::sim::SimState;
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::{SocketAddr, TcpListener},
    thread::sleep,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const STEP_MS: u32 = 4;
const PERIOD: Duration = Duration::from_millis(STEP_MS as u64);
const SOFTWARE_TIMEOUT: Duration = Duration::from_secs(2);
const ISOLATED: u16 = 0x80;
type Frame = [u8; 44];

fn checksum(bytes: &[u8]) -> u16 {
    let mut crc = 0xffffu16;
    for &byte in bytes {
        crc ^= u16::from(byte) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 == 0 {
                crc << 1
            } else {
                (crc << 1) ^ 0x1021
            };
        }
    }
    crc
}

fn frame(kind: u8, session: u64, tick: u32, values: [f32; 6], flags: u16) -> Frame {
    let mut buf = [0u8; 44];
    buf[..4].copy_from_slice(&[b'B', b'Z', 1, kind]);
    buf[4..12].copy_from_slice(&session.to_le_bytes());
    buf[12..16].copy_from_slice(&tick.to_le_bytes());
    for (slot, v) in buf[16..40].chunks_exact_mut(4).zip(values) {
        slot.copy_from_slice(&v.to_le_bytes());
    }
    buf[40..42].copy_from_slice(&flags.to_le_bytes());
    let crc = checksum(&buf[..42]);
    buf[42..].copy_from_slice(&crc.to_le_bytes());
    buf
}

fn exchange(link: &mut (impl Read + Write), request: &[u8], deadline: Instant) -> Result<Frame> {
    if Instant::now() >= deadline {
        return Err("custom firmware request overdue".into());
    }
    let mut reply = [0; 44];
    link.write_all(request)?;
    let mut pending = &mut reply[..];
    while !pending.is_empty() {
        if Instant::now() >= deadline {
            return Err("custom firmware response overdue".into());
        }
        let n = link.read(pending)?;
        if n == 0 {
            return Err("custom firmware disconnected".into());
        }
        pending = &mut pending[n..];
    }
    if Instant::now() >= deadline {
        return Err("custom firmware response overdue".into());
    }
    Ok(reply)
}

// No holding an old command across a missing, invalid or repeated response.
// The controller numbers channels from 1. Plant consumes them in motor order.
fn command(reply: &Frame, session: u64, tick: u32, channels: &[usize]) -> Result<Option<[f64; 4]>> {
    let flags = u16::from_le_bytes(reply[40..42].try_into()?);
    let mut values = [0f32; 6];
    for (slot, v) in reply[16..40].chunks_exact(4).zip(&mut values) {
        *v = f32::from_le_bytes(slot.try_into()?);
    }
    if reply != &frame(b'M', session, tick, values, flags) {
        return Err("bad motor frame, session, tick or checksum".into());
    }
    if flags > 2 || values[4..] != [0., 0.] || values.iter().any(|x| !(0.0..=1.0).contains(x)) {
        return Err("invalid custom motor data".into());
    }
    if flags != 1 && values.iter().any(|&x| x != 0.) {
        return Err("disarmed or final frame must be zero".into());
    }
    match flags {
        2 => Ok(None),
        1 if tick == STEP_MS => Err("first motor reply must be disarmed".into()),
        _ => Ok(Some(std::array::from_fn(|i| {
            f64::from(values[channels[i] - 1])
        }))),
    }
}

// A negotiated batch carries each slow acquisition immediately before its IMU.
fn append_auxiliary(plant: &Plant, session: u64, batch: &mut Vec<u8>) -> Result<u16> {
    let mut mask = 0;
    for event in &plant.events {
        let mut values = [0.; 6];
        let (kind, bit, status) = match event.reading {
            // Camera triggers are for a perception client. The controller protocol has no field for them.
            Reading::Imu { .. } | Reading::Camera { .. } => continue,
            Reading::Mag { field_ut } => {
                values[..3].copy_from_slice(&field_ut);
                (b'C', 1, 1)
            }
            Reading::Baro { pressure_pa, altitude_m } => {
                values[0] = pressure_pa;
                values[1] = altitude_m;
                (b'P', 2, 1)
            }
            Reading::Range { distance_m, limits_m } => {
                values[0] = distance_m.unwrap_or(0.);
                values[1..3].copy_from_slice(&limits_m);
                (b'D', 4, u16::from(distance_m.is_some()))
            }
            Reading::Gnss { satellites, fix } => {
                if let Some(f) = fix {
                    values[..3].copy_from_slice(&f.position_enu_m);
                    values[3..].copy_from_slice(&f.velocity_enu_mps);
                }
                (b'G', 8, u16::from(fix.is_some()) | (u16::from(satellites) << 8))
            }
        };
        let values = values.map(|x| x as f32);
        if mask & bit != 0 || !values.iter().all(|x| x.is_finite()) {
            return Err("bad auxiliary acquisition".into());
        }
        mask |= bit;
        batch.extend(frame(kind, session, event.sample_ms.try_into()?, values, status));
    }
    Ok(mask)
}

fn handshake(link: &mut (impl Read + Write), hardware: bool, auxiliary: bool) -> Result<u64> {
    let session = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos() as u64;
    let mode = u16::from(hardware) | (u16::from(auxiliary) << 1);
    let hello = frame(b'H', session, 0, [0.; 6], mode);
    let ready = exchange(link, &hello, Instant::now() + SOFTWARE_TIMEOUT)?;
    if ready != frame(b'R', session, 0, [0.; 6], mode | ISOLATED) {
        return Err("expected v1 virtual-output handshake".into());
    }
    Ok(session)
}

fn drive(
    mut plant: Plant,
    mut link: impl Read + Write,
    hardware: bool,
    session: u64,
    auxiliary: bool,
) -> Result<()> {
    // Prime Rapier's query structures at zero command. Start the wall clock
    // with the first measurement. No board command advances this initial step.
    plant.advance(&[0.; 4], STEP_MS as usize)?;
    let mut tick = STEP_MS;
    let mut start = Instant::now();
    let mut worst = Duration::ZERO;
    let mut batch = Vec::with_capacity(5 * 44);
    loop {
        let deadline = if hardware {
            start + PERIOD
        } else {
            Instant::now() + SOFTWARE_TIMEOUT
        };
        if hardware && Instant::now() >= deadline {
            return Err("serial bench missed its physics period".into());
        }
        let mut imu = plant.events.iter().filter_map(|e| match e.reading {
            Reading::Imu {
                accel_mps2,
                gyro_radps,
            } if e.sample_ms == u64::from(tick) => {
                let [ax, ay, az] = accel_mps2;
                let [gx, gy, gz] = gyro_radps;
                Some([ax, ay, az, gx, gy, gz].map(|x| x as f32))
            }
            _ => None,
        });
        let values = imu.next().ok_or("expected fresh P05 IMU at 250 Hz")?;
        if imu.next().is_some() || values.iter().any(|v| !v.is_finite()) {
            return Err("invalid IMU sample".into());
        }
        let now = Instant::now();
        batch.clear();
        let mask = if auxiliary { append_auxiliary(&plant, session, &mut batch)? } else { 0 };
        batch.extend(frame(b'I', session, tick, values, mask));
        let reply = exchange(&mut link, &batch, deadline)?;
        worst = worst.max(now.elapsed());
        let Some(duties) = command(&reply, session, tick, &plant.channels)? else {
            eprintln!("Custom simulation stopped at {tick} ms, maximum round trip {worst:?}");
            return Ok(());
        };
        tick = tick
            .checked_add(STEP_MS)
            .ok_or("custom session tick exhausted")?;
        if hardware {
            start = deadline;
            sleep(start.saturating_duration_since(Instant::now()));
            if Instant::now() >= start + PERIOD {
                return Err("serial bench missed its physics period".into());
            }
        }
        let sample = plant.advance(&duties, STEP_MS as usize)?;
        if plant.emit_trace {
            writeln!(std::io::stdout().lock(), "{}", truth_record(&sample.state, &duties))?;
        }
    }
}

// Scorer evidence only, on stdout. The controller link carries IMU frames and nothing else.
// ENU position and velocity, body-to-ENU quaternion [x, y, z, w], FLU body rates.
// `motors` are the duties applied over the 4 ms that ended at `ms`, in vehicle motor order.
fn truth_record(state: &SimState, motors: &[f64; 4]) -> Value {
    json!({
        "ms": state.steps,
        "position_enu_m": state.com_m,
        "velocity_enu_mps": state.linear_velocity_mps,
        "quaternion_xyzw": state.quaternion,
        "rates_flu_radps": state.angular_velocity_body_radps,
        "motors": motors,
    })
}

pub(super) fn run(plant: Plant, endpoint: &str, hardware: bool, auxiliary: bool) -> Result<()> {
    if plant.suite.is_none() || !plant.sensors.imu || plant.channels.len() != 4 {
        return Err("custom v1 needs sensorSuite, IMU and four virtual motors".into());
    }
    plant.validate_channels(4)?;
    if hardware {
        let mut port = serialport::new(endpoint, 921600)
            .dtr_on_open(false)
            .timeout(SOFTWARE_TIMEOUT)
            .open()?;
        // Give boards that reset on open time to boot before sending HELLO.
        sleep(Duration::from_secs(2));
        port.clear(serialport::ClearBuffer::All)?;
        let session = handshake(&mut port, true, auxiliary)?;
        port.set_timeout(PERIOD)?;
        drive(plant, port, true, session, auxiliary)
    } else {
        let address: SocketAddr = endpoint.parse()?;
        if !address.ip().is_loopback() {
            return Err("custom SITL requires loopback".into());
        }
        let listener = TcpListener::bind(address)?;
        eprintln!("Waiting for custom SITL at {}", listener.local_addr()?);
        let (mut link, _) = listener.accept()?;
        link.set_nodelay(true)?;
        link.set_read_timeout(Some(SOFTWARE_TIMEOUT))?;
        link.set_write_timeout(Some(SOFTWARE_TIMEOUT))?;
        let session = handshake(&mut link, false, auxiliary)?;
        drive(plant, link, false, session, auxiliary)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn p06_channel_map_virtual_arm_and_stop() {
        let map = [3, 1, 4, 2];
        let f = |t, v, flag| command(&frame(b'M', 55, t, v, flag), 55, t, &map);
        let duty = [0.25, 0.5, 0.75, 1., 0., 0.];
        assert_eq!(f(4, [0.; 6], 0).unwrap(), Some([0.; 4]));
        assert!(f(4, duty, 1).is_err());
        assert_eq!(f(8, duty, 1).unwrap(), Some([0.75, 0.25, 1., 0.5]));
        assert!(f(12, duty, 0).is_err());
        assert!(f(12, duty, 2).is_err());
        assert_eq!(f(12, [0.; 6], 2).unwrap(), None);
    }

    #[test]
    fn p06_reject_bad_frames_and_stale_commands() {
        let map = [1, 2, 3, 4];
        let valid = frame(b'M', 123, 8, [0.; 6], 1);
        assert!(command(&valid, 124, 8, &map).is_err());
        assert!(command(&valid, 123, 12, &map).is_err());
        for i in 0..valid.len() {
            let mut corrupt = valid;
            corrupt[i] ^= 1;
            assert!(command(&corrupt, 123, 8, &map).is_err());
        }
        for bad in [f32::NAN, f32::INFINITY, -0.1, 1.1] {
            let packet = frame(b'M', 123, 8, [0., bad, 0., 0., 0., 0.], 1);
            assert!(command(&packet, 123, 8, &map).is_err());
        }
        for packet in [
            frame(b'M', 123, 8, [0.; 6], 4),
            frame(b'M', 123, 8, [0., 0., 0., 0., 0.1, 0.], 1),
        ] {
            assert!(command(&packet, 123, 8, &map).is_err());
        }
    }
}

use super::{rotate, Home, Plant, Result, Sample, SensorProfile, SIMULATION_TIMEOUT};
use mavlink::common::{
    HilSensorUpdatedFlags, MavAutopilot, MavMessage, MavModeFlag, HIL_ACTUATOR_CONTROLS_DATA,
    HIL_GPS_DATA, HIL_SENSOR_DATA, HIL_STATE_QUATERNION_DATA,
};
use mavlink::{error::MessageReadError, peek_reader::PeekReader, MavHeader};
use std::io::{ErrorKind, Read, Write};
use std::time::{Duration, Instant};

pub(super) fn run(
    mut plant: Plant,
    reader: impl Read,
    writer: impl Write,
    hardware: bool,
) -> Result<()> {
    let mut reader = PeekReader::new(reader);
    let mut writer = SimulatorLink {
        writer,
        sequence: 0,
    };
    let steps = if hardware { 10 } else { 4 };
    let period = Duration::from_millis(steps as u64);
    let mut next_tick = Instant::now();
    let opened = next_tick;
    let mut last_actuator = None;
    let mut autopilot = None;
    let mut thrust = vec![0.0; plant.channels.len()];
    let mut previous_time = None;
    let mut tick = 0_u32;
    loop {
        let mut actuated = false;
        match mavlink::read_v2_msg::<MavMessage, _>(&mut reader) {
            Ok((header, MavMessage::HEARTBEAT(heartbeat))) => {
                if heartbeat.autopilot == MavAutopilot::MAV_AUTOPILOT_PX4
                    && (!hardware
                        || heartbeat
                            .base_mode
                            .contains(MavModeFlag::MAV_MODE_FLAG_HIL_ENABLED))
                {
                    let source = (header.system_id, header.component_id);
                    if autopilot.is_none() {
                        eprintln!("PX4 simulation connected to system {}", source.0);
                        autopilot = Some(source);
                    }
                }
            }
            Ok((header, MavMessage::HIL_ACTUATOR_CONTROLS(controls))) => {
                let source = (header.system_id, header.component_id);
                if autopilot == Some(source)
                    && previous_time.is_none_or(|time| controls.time_usec > time)
                {
                    apply_controls(&plant, &controls, &mut thrust)?;
                    previous_time = Some(controls.time_usec);
                    last_actuator = Some(Instant::now());
                    actuated = true;
                }
            }
            Ok(_) | Err(MessageReadError::Parse(_)) => {}
            Err(MessageReadError::Io(error))
                if matches!(
                    error.kind(),
                    ErrorKind::TimedOut | ErrorKind::WouldBlock | ErrorKind::Interrupted
                ) => {}
            Err(error) => return Err(error.into()),
        }
        let now = Instant::now();
        if hardware && autopilot.is_none() {
            if now.duration_since(opened) > Duration::from_secs(10) {
                return Err("no PX4 heartbeat with HIL enabled on the serial link".into());
            }
            continue;
        }
        if last_actuator.is_some_and(|last| now.duration_since(last) > SIMULATION_TIMEOUT) {
            return Err("PX4 actuator stream timed out; restart the virtual vehicle".into());
        }
        let priming = last_actuator.is_none();
        if priming && now.duration_since(opened) > Duration::from_secs(30) {
            return Err("PX4 did not send simulator actuator data".into());
        }
        if (hardware || priming) && now < next_tick || !hardware && !priming && !actuated {
            continue;
        }
        // Keep the first exchanges from outrunning the host firmware startup.
        // A delayed reply never advances the clock on its own or generates catch-up ticks.
        if plant.pace_px4 && !priming {
            std::thread::sleep(next_tick.saturating_duration_since(now));
            next_tick = Instant::now() + period / 4;
        } else {
            next_tick = now + period;
        }
        tick = tick.wrapping_add(1);
        if hardware
            && last_actuator
                .is_some_and(|last| now.duration_since(last) > Duration::from_millis(100))
        {
            thrust.fill(0.0);
        }
        let sample = plant.advance(&thrust, steps)?;
        plant.trace(&sample, &thrust, previous_time)?;
        if plant.suite.is_some() {
            writer.send_measurements(&plant.events, &plant.home)?;
        } else {
            writer.send_sensors(sample, &plant.home, plant.sensors, tick, steps)?;
        }
    }
}

fn apply_controls(
    plant: &Plant,
    controls: &HIL_ACTUATOR_CONTROLS_DATA,
    thrust: &mut [f64],
) -> Result<()> {
    if !controls
        .mode
        .contains(MavModeFlag::MAV_MODE_FLAG_SAFETY_ARMED)
    {
        thrust.fill(0.0);
        return Ok(());
    }
    for (output, &channel) in thrust.iter_mut().zip(&plant.channels) {
        let command = f64::from(controls.controls[channel - 1]);
        if !command.is_finite() {
            return Err("PX4 sent a non-finite motor output".into());
        }
        *output = command.clamp(0.0, 1.0);
    }
    Ok(())
}

struct SimulatorLink<W> {
    writer: W,
    sequence: u8,
}

impl<W: Write> SimulatorLink<W> {
    fn send(&mut self, message: MavMessage) -> Result<()> {
        let header = MavHeader {
            system_id: 255,
            component_id: 51,
            sequence: self.sequence,
        };
        self.sequence = self.sequence.wrapping_add(1);
        mavlink::write_v2_msg(&mut self.writer, header, &message)?;
        Ok(())
    }

    fn send_sensors(
        &mut self,
        sample: Sample,
        home: &Home,
        profile: SensorProfile,
        tick: u32,
        steps: usize,
    ) -> Result<()> {
        let time_usec = sample.state.steps * 1000;
        let [north, east, down] = sample.position;
        let altitude = home.origin_amsl_m() - down;
        let latitude = home.latitude_deg + (north / 6_378_137.0).to_degrees();
        let longitude = (home.longitude_deg
            + (east / (6_378_137.0 * home.latitude_deg.to_radians().cos())).to_degrees()
            + 180.0)
            .rem_euclid(360.0)
            - 180.0;
        let [lat, lon] = [latitude, longitude].map(|angle| (angle * 1e7).round() as i32);
        let alt = (altitude * 1000.0).round() as i32;
        let [xacc, yacc, zacc] = sample.accel.map(|value| value as f32);
        let [xgyro, ygyro, zgyro] = sample.gyro.map(|value| value as f32);
        let [w, x, y, z] = sample.quaternion;
        let [xmag, ymag, zmag] =
            rotate([-x, -y, -z, w], [0.215, 0.0, 0.427]).map(|value| value as f32);
        let atmospheric_ratio = (1.0 - altitude * 2.25577e-5).max(0.1);
        self.send(MavMessage::HIL_SENSOR(HIL_SENSOR_DATA {
            time_usec,
            xacc,
            yacc,
            zacc,
            xgyro,
            ygyro,
            zgyro,
            xmag,
            ymag,
            zmag,
            abs_pressure: (1013.25 * atmospheric_ratio.powf(5.25588)) as f32,
            diff_pressure: 0.0,
            pressure_alt: altitude as f32,
            temperature: (15.0 - altitude * 0.0065) as f32,
            // IMU, magnetometer and barometer readings; no differential pressure sensor.
            fields_updated: HilSensorUpdatedFlags::from_bits_retain(
                (if profile.imu { 0x003f } else { 0 })
                    | (if profile.compass { 0x01c0 } else { 0 })
                    | (if profile.barometer { 0x1a00 } else { 0 }),
            ),
            ..Default::default()
        }))?;
        let [vn, ve, vd] = sample.velocity.map(|value| (value * 100.0).round() as i16);
        if profile.waypoint_aiding() && (tick as usize * steps).is_multiple_of(100) {
            let speed = sample.velocity[0].hypot(sample.velocity[1]);
            let bearing = sample.velocity[1]
                .atan2(sample.velocity[0])
                .to_degrees()
                .rem_euclid(360.0);
            self.send(MavMessage::HIL_GPS(HIL_GPS_DATA {
                time_usec,
                lat,
                lon,
                alt,
                vn,
                ve,
                vd,
                eph: 100,
                epv: 150,
                vel: (speed * 100.0).round() as u16,
                cog: if speed < 0.1 {
                    u16::MAX
                } else {
                    ((bearing * 100.0).round() as u16) % 36000
                },
                fix_type: 3,
                satellites_visible: 12,
                ..Default::default()
            }))?;
        }
        if profile.waypoint_aiding() && (tick as usize * steps).is_multiple_of(20) {
            self.send(MavMessage::HIL_STATE_QUATERNION(
                HIL_STATE_QUATERNION_DATA {
                    time_usec,
                    lat,
                    lon,
                    alt,
                    attitude_quaternion: sample.quaternion.map(|value| value as f32),
                    rollspeed: xgyro,
                    pitchspeed: ygyro,
                    yawspeed: zgyro,
                    vx: vn,
                    vy: ve,
                    vz: vd,
                    xacc: (f64::from(xacc) * 1000.0 / 9.80665).round() as i16,
                    yacc: (f64::from(yacc) * 1000.0 / 9.80665).round() as i16,
                    zacc: (f64::from(zacc) * 1000.0 / 9.80665).round() as i16,
                    ..Default::default()
                },
            ))?;
        }
        self.writer.flush()?;
        Ok(())
    }
}

mod measurements;

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn px4_missing_compass_masks_it_and_withholds_navigation() {
        let mut plant = Plant::new(super::super::demo_model().unwrap()).unwrap();
        let sample = plant.advance(&[0.0; 4], 4).unwrap();
        let complete = SensorProfile::default();
        for (profile, mask, navigation) in [
            (complete, 0x1bff, true),
            (
                SensorProfile {
                    compass: false,
                    ..complete
                },
                0x1a3f,
                false,
            ),
            (
                SensorProfile {
                    gps: false,
                    ..complete
                },
                0x1bff,
                false,
            ),
            (
                SensorProfile {
                    position_estimator: false,
                    ..complete
                },
                0x1bff,
                false,
            ),
            (
                SensorProfile {
                    imu: false,
                    ..complete
                },
                0x1bc0,
                false,
            ),
            (
                SensorProfile {
                    barometer: false,
                    ..complete
                },
                0x01ff,
                true,
            ),
        ] {
            let mut link = SimulatorLink {
                writer: Vec::new(),
                sequence: 0,
            };
            link.send_sensors(sample, &plant.home, profile, 25, 4)
                .unwrap();
            let mut reader = PeekReader::new(Cursor::new(link.writer));
            let (_, MavMessage::HIL_SENSOR(imu)) =
                mavlink::read_v2_msg::<MavMessage, _>(&mut reader).unwrap()
            else {
                panic!("expected HIL_SENSOR");
            };
            assert_eq!(imu.fields_updated.bits(), mask);
            if navigation {
                assert!(matches!(
                    mavlink::read_v2_msg::<MavMessage, _>(&mut reader),
                    Ok((_, MavMessage::HIL_GPS(_)))
                ));
                assert!(matches!(
                    mavlink::read_v2_msg::<MavMessage, _>(&mut reader),
                    Ok((_, MavMessage::HIL_STATE_QUATERNION(_)))
                ));
            }
            assert!(mavlink::read_v2_msg::<MavMessage, _>(&mut reader).is_err());
        }
    }
}

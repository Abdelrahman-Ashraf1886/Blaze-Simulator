//! One combined HIL_SENSOR per acquisition tick. Mag and pressure align
//! with IMU in the shipped profiles. GNSS and range carry their own times.
use super::{
    HilSensorUpdatedFlags, Home, MavMessage, Result, SimulatorLink, Write, HIL_GPS_DATA,
    HIL_SENSOR_DATA,
};
use alamein_contract::frames::{flu_to_frd, velocity_enu_to_ned_mps};
use engine_core::sensors::p05::{Event, Reading};
use mavlink::common::{MavDistanceSensor, MavSensorOrientation, DISTANCE_SENSOR_DATA};

impl<W: Write> SimulatorLink<W> {
    pub(in crate::autopilot) fn send_measurements(
        &mut self,
        events: &[Event],
        home: &Home,
    ) -> Result<()> {
        for group in events.chunk_by(|a, b| (a.sample_ms, a.delivery_ms) == (b.sample_ms, b.delivery_ms)) {
            let time_usec = group[0].sample_ms * 1000;
            let mut data = HIL_SENSOR_DATA {
                time_usec,
                ..Default::default()
            };
            let mut mask = 0;
            for event in group {
                match event.reading {
                    Reading::Imu {
                        accel_mps2,
                        gyro_radps,
                    } => {
                        [data.xacc, data.yacc, data.zacc] =
                            flu_to_frd(accel_mps2).map(|x| x as f32);
                        [data.xgyro, data.ygyro, data.zgyro] =
                            flu_to_frd(gyro_radps).map(|x| x as f32);
                        mask |= 0x003f;
                    }
                    Reading::Mag { field_ut } => {
                        [data.xmag, data.ymag, data.zmag] =
                            flu_to_frd(field_ut).map(|x| (x / 100.) as f32);
                        mask |= 0x01c0;
                    }
                    Reading::Baro {
                        pressure_pa,
                        altitude_m,
                    } => {
                        data.abs_pressure = (pressure_pa / 100.) as f32;
                        data.pressure_alt = altitude_m as f32;
                        data.temperature = (15. - 0.0065 * altitude_m) as f32;
                        mask |= 0x1a00;
                    }
                    _ => {}
                }
            }
            if mask != 0 {
                data.fields_updated = HilSensorUpdatedFlags::from_bits_retain(mask);
                self.send(MavMessage::HIL_SENSOR(data))?;
            }
            for event in group {
                match event.reading {
                    Reading::Gnss { satellites, fix } => {
                        let mut gps = HIL_GPS_DATA {
                            time_usec,
                            fix_type: 1,
                            satellites_visible: satellites,
                            eph: u16::MAX,
                            epv: u16::MAX,
                            vel: u16::MAX,
                            cog: u16::MAX,
                            ..Default::default()
                        };
                        if let Some(f) = fix {
                            let [lat, lon, alt] = home.geodetic(f.position_enu_m);
                            gps.lat = (lat * 1e7).round() as i32;
                            gps.lon = (lon * 1e7).round() as i32;
                            gps.alt = (alt * 1000.).round() as i32;
                            let vel = velocity_enu_to_ned_mps(f.velocity_enu_mps);
                            [gps.vn, gps.ve, gps.vd] = vel.map(|v| (v * 100.).round() as i16);
                            let speed = vel[0].hypot(vel[1]);
                            gps.vel = (speed * 100.).round() as u16;
                            if speed >= 0.1 {
                                gps.cog = ((vel[1].atan2(vel[0]).to_degrees().rem_euclid(360.)
                                    * 100.)
                                    .round() as u16)
                                    % 36000;
                            }
                            // MAVLink calls these DOP, but PX4's simulator module reads them as
                            // accuracy in cm and weighs the fix by it. Sending DOP claimed 1 m.
                            let cm = |variance: f64| (variance.sqrt() * 100.).round().clamp(1., 65534.) as u16;
                            gps.eph = cm(f.variance_m2[0] + f.variance_m2[1]);
                            gps.epv = cm(f.variance_m2[2]);
                            gps.fix_type = 3;
                        }
                        self.send(MavMessage::HIL_GPS(gps))?;
                    }
                    Reading::Range {
                        distance_m: Some(d),
                        limits_m,
                    } => {
                        let [min_distance, max_distance] =
                            limits_m.map(|v| (v * 100.).round() as u16);
                        self.send(MavMessage::DISTANCE_SENSOR(DISTANCE_SENSOR_DATA {
                            time_boot_ms: event.sample_ms as u32,
                            min_distance,
                            max_distance,
                            current_distance: (d * 100.).round() as u16,
                            mavtype: MavDistanceSensor::MAV_DISTANCE_SENSOR_LASER,
                            orientation: MavSensorOrientation::MAV_SENSOR_ROTATION_PITCH_270,
                            covariance: u8::MAX,
                            ..Default::default()
                        }))?;
                    }
                    // No valid range return means no distance packet.
                    _ => {}
                }
            }
        }
        self.writer.flush()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::autopilot::{demo_model, Plant, TwinWorldId};
    use engine_core::sensors::p05::{Config, Fix, Mode};
    use mavlink::peek_reader::PeekReader;
    use std::io::Cursor;

    fn decode(events: &[Event], home: &Home) -> Vec<MavMessage> {
        let mut link = SimulatorLink {
            writer: Vec::new(),
            sequence: 0,
        };
        link.send_measurements(events, home).unwrap();
        let mut reader = PeekReader::new(Cursor::new(link.writer));
        let mut packets = Vec::new();
        while let Ok((header, message)) = mavlink::read_v2_msg::<MavMessage, _>(&mut reader) {
            assert_eq!(header.sequence, packets.len() as u8);
            packets.push(message);
        }
        packets
    }

    #[test]
    fn p05_wire_units_no_stale_fix_or_truth() {
        let home = Home {
            latitude_deg: 30.,
            longitude_deg: 29.,
            altitude_m: 10.,
            local_zero_up_m: 0.,
            geoid_undulation_m: None,
        };
        let fix = Fix {
            position_enu_m: [0., 0., 3.],
            velocity_enu_mps: [1., 2., 3.],
            variance_m2: [9., 16., 6.25],
            velocity_variance_m2ps2: 0.01,
            hdop: 3.25,
            vdop: 4.75,
        };
        let readings = [
            Reading::Imu {
                accel_mps2: [1., 2., 3.],
                gyro_radps: [4., 5., 6.],
            },
            Reading::Mag {
                field_ut: [20., 30., -45.],
            },
            Reading::Baro {
                pressure_pa: 101325.,
                altitude_m: 0.,
            },
            Reading::Range {
                distance_m: Some(1.57),
                limits_m: [0.1, 12.],
            },
            Reading::Gnss {
                satellites: 7,
                fix: Some(fix),
            },
            Reading::Gnss {
                satellites: 0,
                fix: None,
            },
            Reading::Range {
                distance_m: None,
                limits_m: [0.1, 12.],
            },
            Reading::Gnss {
                satellites: 5,
                fix: Some(fix),
            },
        ];
        let events: Vec<_> = readings
            .into_iter()
            .enumerate()
            .map(|(i, reading)| {
                let t = [100, 100, 100, 100, 100, 200, 200, 300][i];
                Event {
                    id: i as u64 + 1,
                    sample_ms: t,
                    device_us: t as i64 * 1000 + 2000,
                    delivery_ms: t + 80,
                    reading,
                }
            })
            .collect();
        let packets = decode(&events, &home);
        let [MavMessage::HIL_SENSOR(s), MavMessage::DISTANCE_SENSOR(d), MavMessage::HIL_GPS(g), MavMessage::HIL_GPS(lost), MavMessage::HIL_GPS(exit)] =
            packets.as_slice()
        else {
            panic!("unexpected extra or missing packets")
        };
        assert_eq!(s.fields_updated.bits(), 0x1bff);
        assert_eq!(
            [s.xacc, s.yacc, s.zacc, s.xgyro, s.ygyro, s.zgyro],
            [1., -2., -3., 4., -5., -6.]
        );
        assert_eq!(
            [s.xmag, s.ymag, s.zmag, s.abs_pressure],
            [0.2, -0.3, 0.45, 1013.25]
        );
        assert_eq!(
            (
                d.min_distance,
                d.current_distance,
                d.max_distance,
                d.time_boot_ms
            ),
            (10, 157, 1200, 100)
        );
        assert_eq!(
            (g.time_usec, g.lat, g.lon, g.alt),
            (100000, 300000000, 290000000, 13000)
        );
        assert_eq!((g.vn, g.ve, g.vd, g.eph, g.epv), (200, 100, -300, 500, 250));
        assert_eq!(
            (
                lost.fix_type,
                lost.satellites_visible,
                lost.lat,
                lost.lon,
                lost.alt
            ),
            (1, 0, 0, 0, 0)
        );
        assert_eq!(
            (lost.vel, lost.eph, lost.epv),
            (u16::MAX, u16::MAX, u16::MAX)
        );
        assert_eq!(
            (exit.fix_type, exit.satellites_visible, exit.time_usec),
            (3, 5, 300000)
        );
    }

    #[test]
    fn held_samples_keep_their_timestamp_and_drops_leave_wire_gaps() {
        let home = Home {
            latitude_deg: 30., longitude_deg: 29., altitude_m: 10.,
            local_zero_up_m: 0., geoid_undulation_m: None,
        };
        let event = Event {
            id: 1, sample_ms: 20, device_us: 20000, delivery_ms: 20,
            reading: Reading::Mag { field_ut: [1., 2., 3.] },
        };
        let held = Event { id: 2, delivery_ms: 40, ..event };
        let recovered = Event { id: 4, sample_ms: 80, device_us: 80000, delivery_ms: 80, ..event };
        let packets = decode(&[event, held, recovered], &home);
        let times: Vec<_> = packets.iter().map(|p| match p {
            MavMessage::HIL_SENSOR(s) => {
                assert_eq!(s.fields_updated.bits(), 0x01c0);
                s.time_usec
            }
            _ => panic!("expected HIL_SENSOR"),
        }).collect();
        assert_eq!(times, [20000, 20000, 80000]);
    }

    // A01.2. Hand arithmetic only: antenna AMSL = home AMSL - local zero +
    // body-origin world Z + the gnss.json mount height. Ellipsoid = AMSL + N.
    #[test]
    fn a01_2_datum_and_antenna_height_reach_mavlink_and_the_sidecar_mirror() {
        let profile: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../engine-core/profiles/p05/gnss.json"
        ))
        .unwrap();
        let mount_z = profile["mount"]["position_m"][2].as_f64().unwrap();
        assert_eq!(mount_z, 0.08);
        let fly = |home: serde_json::Value| {
            let mut model = demo_model().unwrap();
            model.twin_world_id = Some(TwinWorldId::Alamein);
            model.sensor_suite = Some(Config::new(Mode::Ideal, 1));
            model.flight_start["startPositionM"] = serde_json::json!([0.0, 0.0, 5.0]);
            model.home = serde_json::from_value(home).unwrap();
            let mut plant = Plant::new(model).unwrap();
            plant.advance(&[0.; 4], 100).unwrap();
            let mut link = SimulatorLink { writer: Vec::new(), sequence: 0 };
            link.send_measurements(&plant.events, &plant.home).unwrap();
            let mut reader = PeekReader::new(Cursor::new(link.writer));
            let (mut alt_mm, mut pressure_alt) = (None, None);
            while let Ok((_, message)) = mavlink::read_v2_msg::<MavMessage, _>(&mut reader) {
                match message {
                    MavMessage::HIL_GPS(g) => alt_mm = Some(g.alt),
                    MavMessage::HIL_SENSOR(s) if s.fields_updated.bits() & 0x1000 != 0 => {
                        pressure_alt = Some(f64::from(s.pressure_alt));
                    }
                    _ => {}
                }
            }
            let mut out = Vec::new();
            plant.write_measurements(&mut out, 100).unwrap();
            let row = std::str::from_utf8(&out)
                .unwrap()
                .lines()
                .map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap())
                .find(|r| r["event"]["sensor"] == "gnss")
                .unwrap();
            let com_up = plant.sim.state().com_m[2];
            (alt_mm.unwrap(), pressure_alt.unwrap(), row, com_up, plant.sim.state_hash())
        };
        let base = serde_json::json!({"latitudeDeg": 30.828385, "longitudeDeg": 28.880146, "altitudeM": 100.0});
        let mut datum = base.clone();
        datum["localZeroUpM"] = serde_json::json!(2.0);
        datum["geoidUndulationM"] = serde_json::json!(15.0);
        let (alt0, baro0, row0, com0, hash0) = fly(base);
        let (alt1, baro1, row1, com1, hash1) = fly(datum);
        // The datum is a label on heights. The physics is untouched.
        assert_eq!((com0, hash0), (com1, hash1));
        // The demo quad has its CoM at the body origin, so antenna = CoM + mount.
        let antenna_up = com0 + mount_z;
        let expected = |zero: f64| 100.0 - zero + antenna_up;
        assert!((f64::from(alt0) / 1000. - expected(0.0)).abs() < 0.001, "{alt0}");
        assert!((f64::from(alt1) / 1000. - expected(2.0)).abs() < 0.001, "{alt1}");
        assert!((f64::from(alt1) / 1000. - (100.0 - 2.0 + com1) - mount_z).abs() < 0.001);
        // The barometer (mounted at its own height) shifts by the same local zero.
        assert!((baro0 - baro1 - 2.0).abs() < 0.001, "{baro0} {baro1}");
        assert!((row1["lla_deg_deg_amsl_m"][2].as_f64().unwrap() - expected(2.0)).abs() < 0.001);
        assert_eq!(row1["geoid_undulation_m"], 15.0);
        assert!(row0.get("geoid_undulation_m").is_none());
    }

    #[test]
    fn a01_2_implausible_datum_is_refused_and_the_legacy_bridge_honours_the_local_zero() {
        let home = |extra: serde_json::Value| {
            let mut value = serde_json::json!({"latitudeDeg": 30., "longitudeDeg": 29., "altitudeM": 100.});
            value.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            value
        };
        for bad in [serde_json::json!({"geoidUndulationM": 500.}), serde_json::json!({"localZeroUpM": 1e6})] {
            let mut model = demo_model().unwrap();
            model.home = serde_json::from_value(home(bad)).unwrap();
            assert!(Plant::new(model).is_err());
        }
        let mut model = demo_model().unwrap();
        model.home = serde_json::from_value(home(serde_json::json!({"localZeroUpM": 3.}))).unwrap();
        let mut plant = Plant::new(model).unwrap();
        // 100 steps: the legacy bridge sends HIL_GPS at 10 Hz.
        let sample = plant.advance(&[0.; 4], 100).unwrap();
        let mut link = SimulatorLink { writer: Vec::new(), sequence: 0 };
        link.send_sensors(sample, &plant.home, plant.sensors, 100, 1).unwrap();
        let mut reader = PeekReader::new(Cursor::new(link.writer));
        let mut alt_mm = None;
        while let Ok((_, message)) = mavlink::read_v2_msg::<MavMessage, _>(&mut reader) {
            if let MavMessage::HIL_GPS(g) = message {
                alt_mm = Some(g.alt);
            }
        }
        // Legacy truth path reports the CoM, no antenna offset.
        let expected = 100. - 3. + plant.sim.state().com_m[2];
        assert!((f64::from(alt_mm.unwrap()) / 1000. - expected).abs() < 0.001);
    }

    #[test]
    fn p05_live_plant_masks_and_source_clocks() {
        let mut model = demo_model().unwrap();
        model.sensor_suite = Some(Config::new(Mode::Faulted, 42));
        assert!(Plant::new(model).is_err());
        let mut model = demo_model().unwrap();
        model.sensor_suite = Some(Config::new(Mode::Faulted, 42));
        model.twin_world_id = Some(TwinWorldId::Alamein);
        let mut plant = Plant::new(model).unwrap();
        for tick in 1..=45 {
            plant.advance(&[0.; 4], 4).unwrap();
            let packets = decode(&plant.events, &plant.home);
            let sensor = packets
                .iter()
                .filter_map(|p| match p {
                    MavMessage::HIL_SENSOR(s) => Some(s),
                    _ => None,
                })
                .collect::<Vec<_>>();
            assert_eq!(sensor.len(), 1);
            assert_eq!(sensor[0].time_usec, tick * 4000);
            let expected = if tick % 10 == 0 {
                0x1bff
            } else if tick % 5 == 0 {
                0x01ff
            } else {
                0x003f
            };
            assert_eq!(sensor[0].fields_updated.bits(), expected);
            assert!(!packets
                .iter()
                .any(|m| matches!(m, MavMessage::HIL_STATE_QUATERNION(_))));
            let gps = packets.iter().find_map(|p| match p {
                MavMessage::HIL_GPS(g) => Some(g),
                _ => None,
            });
            assert_eq!(gps.is_some(), tick == 45);
            if let Some(g) = gps {
                assert_eq!(g.time_usec, 100000);
                let mut out = Vec::new();
                plant.write_measurements(&mut out, 180).unwrap();
                let row = std::str::from_utf8(&out)
                    .unwrap()
                    .lines()
                    .map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap())
                    .find(|r| r["event"]["sensor"] == "gnss")
                    .unwrap();
                let lla = &row["lla_deg_deg_amsl_m"];
                assert_eq!(g.lat, (lla[0].as_f64().unwrap() * 1e7).round() as i32);
                assert_eq!(g.lon, (lla[1].as_f64().unwrap() * 1e7).round() as i32);
                assert_eq!(row["receipt_ms"], 180);
                assert_eq!(row["event"]["device_us"], 102000);
            }
        }
        plant.sensors.compass = false;
        plant.advance(&[0.; 4], 100).unwrap();
        assert!(!plant
            .events
            .iter()
            .any(|e| matches!(e.reading, Reading::Mag { .. } | Reading::Gnss { .. })));
    }
}

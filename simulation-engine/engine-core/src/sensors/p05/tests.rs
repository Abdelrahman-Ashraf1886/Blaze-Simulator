use super::*;
use crate::math::STANDARD_GRAVITY as G;
use std::f64::consts::{FRAC_PI_2, PI};

fn new(mode: Mode) -> Suite {
    Suite::new(Config::new(mode, 42), 0.)
}
fn state(t: u64) -> SimState {
    SimState {
        steps: t,
        time_s: t as f64 / 1000.,
        position_m: [0.; 3],
        com_m: [0.; 3],
        quaternion: Rotation::IDENTITY.to_array(),
        linear_velocity_mps: [0.; 3],
        angular_velocity_radps: [0.; 3],
        angular_velocity_body_radps: [0.; 3],
    }
}
fn imu(mut suite: Suite, b: SimState, s: SimState, amps: f64) -> (Vector, Vector) {
    suite.observe(b, s, SimConfig::default(), amps, None);
    let Reading::Imu {
        accel_mps2,
        gyro_radps,
    } = suite.queue[0].reading
    else {
        panic!()
    };
    (
        Vector::from_array(accel_mps2),
        Vector::from_array(gyro_radps),
    )
}

#[test]
fn six_faces_free_fall_and_angular_rate() {
    for (q, axis) in [
        (Rotation::IDENTITY, Vector::Z),
        (Rotation::from_rotation_x(PI), -Vector::Z),
        (Rotation::from_rotation_x(FRAC_PI_2), Vector::Y),
        (Rotation::from_rotation_x(-FRAC_PI_2), -Vector::Y),
        (Rotation::from_rotation_y(-FRAC_PI_2), Vector::X),
        (Rotation::from_rotation_y(FRAC_PI_2), -Vector::X),
    ] {
        let mut s = state(4);
        s.quaternion = q.to_array();
        let (f, w) = imu(new(Mode::Ideal), s, s, 0.);
        assert!((f - axis * G).length() < 1e-11 && w == Vector::ZERO);
    }
    let mut s = state(4);
    s.linear_velocity_mps[2] = -G * DEFAULT_DT_S;
    assert!(imu(new(Mode::Ideal), state(3), s, 0.).0.length() < 1e-11);
    s.linear_velocity_mps[2] = 0.;
    s.angular_velocity_radps = [0., 0., 3.];
    s.angular_velocity_body_radps = s.angular_velocity_radps;
    let (f, w) = imu(new(Mode::Ideal), s, s, 0.);
    assert_eq!(w, 3. * Vector::Z);
    assert!((f - Vector::new(-0.36, 0., G)).length() < 1e-11);
    let mut b = s;
    b.angular_velocity_radps[2] -= 0.002;
    assert!((imu(new(Mode::Ideal), b, s, 0.).0.y - 0.08).abs() < 1e-11);
}

#[test]
fn clipping_resolution_rate_and_vibration() {
    let mut s = state(4);
    s.angular_velocity_body_radps = [0., 0., 100.];
    s.angular_velocity_radps = s.angular_velocity_body_radps;
    let (a, w) = imu(new(Mode::Calibrated), s, s, 0.);
    assert_eq!((a.x, w.z), (-S.imu.accel.limit, S.imu.gyro.limit));
    let s = state(4);
    let plain = imu(new(Mode::Calibrated), s, s, 0.);
    let powered = imu(new(Mode::Calibrated), s, s, 20.);
    assert_ne!(plain, powered);
    let counts = powered.0.x / S.imu.accel.resolution;
    assert!((counts - counts.round()).abs() < 1e-10);
    let rms = |rate| {
        let mut rng = SplitMix64(55);
        let mut drift = [0.; 3];
        ((0..10000)
            .map(|_| {
                (instrument(&S.imu.accel, rate, &mut rng, &mut drift, Vector::ZERO, 0.).x
                    - S.imu.accel.bias[0])
                    .powi(2)
            })
            .sum::<f64>()
            / 10000.)
            .sqrt()
    };
    assert!((rms(1000.) / rms(250.) - 2.).abs() < 0.08);
}

#[test]
fn two_minutes_stationary() {
    for mode in [Mode::Ideal, Mode::Calibrated] {
        let mut suite = new(mode);
        let mut values = Vec::new();
        let mut events = Vec::new();
        for t in 1..=120000 {
            suite.observe(state(t - 1), state(t), SimConfig::default(), 0., None);
            suite.drain(t, &mut events);
            for e in events.drain(..) {
                if let Reading::Imu {
                    accel_mps2: a,
                    gyro_radps: g,
                } = e.reading
                {
                    if t <= 1000 {
                        println!("P05_NOISE,{mode:?},{t},{},{}", a[0], g[0]);
                    }
                    values.push([a[0], a[1], a[2] - G, g[0], g[1], g[2]]);
                }
            }
        }
        assert_eq!(values.len(), 30000);
        for i in 0..6 {
            let p = if i < 3 { &S.imu.accel } else { &S.imu.gyro };
            let avg = values.iter().map(|x| x[i]).sum::<f64>() / 30000.;
            let variance = values.iter().map(|x| (x[i] - avg).powi(2)).sum::<f64>() / 29999.;
            let expected = p.density.powi(2) * 125. + p.resolution.powi(2) / 12.;
            if mode == Mode::Ideal {
                assert_eq!((avg, variance), (0., 0.));
            } else {
                println!("P05_STATS,{i},{avg},{variance},{expected}");
                assert!((avg - p.bias[i % 3]).abs() < 0.15 * expected.sqrt());
                assert!((variance / expected - 1.).abs() < 0.08);
            }
        }
        for n in [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500] {
            let adev = |axis: usize| {
                let a: Vec<_> = values
                    .chunks_exact(n)
                    .map(|chunk| chunk.iter().map(|v| v[axis]).sum::<f64>() / n as f64)
                    .collect();
                (a.windows(2).map(|w| (w[1] - w[0]).powi(2)).sum::<f64>()
                    / (2. * (a.len() - 1) as f64))
                    .sqrt()
            };
            println!("P05_ALLAN,{mode:?},{},{},{}", 4 * n, adev(0), adev(3));
        }
    }
}

#[test]
fn timing_drop_and_batched_receipt() {
    for mode in [Mode::Ideal, Mode::Faulted] {
        let mut suite = new(mode);
        let mut events = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut arrivals = Vec::new();
        for t in 1..=40040 {
            if t <= 40000 {
                suite.observe(state(t - 1), state(t), SimConfig::default(), 0., Some(2.));
            }
            if t % 13 != 0 && t != 40040 {
                continue;
            }
            suite.drain(t, &mut events);
            for e in events.drain(..) {
                assert!(seen.insert(e.id));
                assert!(t >= e.delivery_ms && t - e.delivery_ms < 13);
                if let Reading::Range { distance_m, .. } = e.reading {
                    assert!(distance_m.is_some());
                    assert_eq!(e.device_us, e.sample_ms as i64 * 1000);
                    assert_eq!(
                        e.delivery_ms - e.sample_ms,
                        if mode == Mode::Ideal { 0 } else { 40 }
                    );
                    arrivals.push(e.sample_ms);
                    if e.sample_ms <= 1600 {
                        println!(
                            "P05_TIMING,{mode:?},{},{},{},{}",
                            e.id, e.sample_ms, e.delivery_ms, t
                        );
                    }
                }
            }
        }
        let expected: Vec<u64> = (1..=1000)
            .filter(|i| mode == Mode::Ideal || i % 10 != 0)
            .map(|i| 40 * i)
            .collect();
        assert_eq!(arrivals, expected);
        println!("P05_COUNT,{mode:?},1000,{}", arrivals.len());
    }
}

#[test]
fn courtyard_door_hall_and_reacquisition() {
    for mode in [Mode::Ideal, Mode::Faulted] {
        let mut suite = new(mode);
        let mut events = Vec::new();
        let mut errors = [[0.; 2]; 2];
        let mut recovered = Vec::new();
        for i in 1..=150 {
            let t = i * 100;
            let mut s = state(t);
            let (zone, x, y) = match i {
                1..=30 => ("sky", 437.76407, 99.96612),
                31..=60 => ("door", 425.59231, 107.27964),
                61..=90 => ("hall", 404.33161, 115.38783),
                _ => ("exit", 437.76407, 99.96612),
            };
            s.position_m = [x, y, 1.79];
            s.com_m = s.position_m;
            suite.observe(s, s, SimConfig::default(), 0., None);
            suite.drain(t + 80, &mut events);
            let e = events
                .drain(..)
                .find(|e| matches!(e.reading, Reading::Gnss { .. }))
                .unwrap();
            let Reading::Gnss { satellites, fix } = e.reading else {
                panic!()
            };
            let lost = mode != Mode::Ideal && zone == "hall";
            assert_eq!(fix.is_none(), lost);
            assert_eq!(e.delivery_ms - t, if mode == Mode::Ideal { 0 } else { 80 });
            assert_eq!(
                e.device_us - t as i64 * 1000,
                if mode == Mode::Ideal { 0 } else { 2000 }
            );
            if let Some(f) = fix {
                let [east, north, _] = f.position_enu_m;
                let err = (east - x).hypot(north - y);
                let speed = Vector::from_array(f.velocity_enu_mps).length();
                if i <= 60 {
                    let sum = &mut errors[usize::from(i > 30)];
                    sum[0] += err;
                    sum[1] += speed;
                }
                if i > 90 {
                    recovered.push((f.variance_m2[0], satellites));
                }
                println!(
                    "P05_GNSS,{mode:?},{zone},{t},{},{satellites},{err},{speed},{},{}",
                    e.delivery_ms, f.variance_m2[0], f.velocity_variance_m2ps2
                );
            } else {
                assert_eq!(satellites, 0);
                println!("P05_GNSS,{mode:?},{zone},{t},{},0,,,,", e.delivery_ms);
            }
        }
        if mode == Mode::Faulted {
            assert!(errors[1][0] > 2. * errors[0][0] && errors[1][1] > 2. * errors[0][1]);
            assert_eq!((recovered[0].1, recovered[30].1), (5, 12));
            assert!(recovered[..31]
                .windows(2)
                .all(|w| w[1].0 < w[0].0 && w[1].1 >= w[0].1));
        }
    }
}

#[test]
fn heading_interference_and_pressure_lag() {
    for mode in [Mode::Ideal, Mode::Faulted] {
        let mut suite = new(mode);
        let mut records = Vec::new();
        for i in 1..=100 {
            let mut s = state(i * 40);
            let z = if i <= 25 { 0. } else { 20. };
            let amps = if (26..=50).contains(&i) { 20. } else { 0. };
            let yaw = if i > 75 { 90_f64 } else { 0. };
            s.quaternion = Rotation::from_rotation_z(yaw.to_radians()).to_array();
            s.position_m = if (51..=75).contains(&i) {
                [425.59231, 107.27964, z]
            } else {
                [0., 0., z]
            };
            s.com_m = s.position_m;
            suite.observe(s, s, SimConfig::default(), amps, None);
            let mut data = Vec::new();
            suite.drain(s.steps, &mut data);
            let current = || {
                data.iter()
                    .filter(|e| e.sample_ms == s.steps)
                    .map(|e| e.reading)
            };
            let [x, y, _] = current()
                .find_map(|r| match r {
                    Reading::Mag { field_ut } => Some(field_ut),
                    _ => None,
                })
                .unwrap();
            let (pressure_pa, altitude_m) = current()
                .find_map(|r| match r {
                    Reading::Baro {
                        pressure_pa,
                        altitude_m,
                    } => Some((pressure_pa, altitude_m)),
                    _ => None,
                })
                .unwrap();
            let angle = x.atan2(y).to_degrees();
            records.push((angle, altitude_m));
            println!(
                "P05_RESPONSE,{mode:?},{},{z},{amps},{yaw},{angle},{pressure_pa},{altitude_m}",
                s.steps
            );
        }
        assert!((records[90].0 - 90.).abs() < 2.);
        if mode == Mode::Faulted {
            assert!(records[30].0 > 7. && records[65].0 < -4.);
            assert!((2.0..6.0).contains(&records[25].1));
            assert!((records[99].1 - 20.).abs() < 0.6);
        } else {
            assert!((records[25].1 - 20.).abs() < 1e-7);
        }
    }
}

#[test]
fn moving_receiver_crosses_the_envelope_and_recovers() {
    // Traverse the door normal in both directions at 4 m/s. These poses
    // isolate the receiver from flight control and collision resolution.
    let mut suite = new(Mode::Calibrated);
    let mut events = Vec::new();
    let mut record = Vec::new();
    let normal = Vector::new(2.600541_f64.cos(), 2.600541_f64.sin(), 0.);
    for t in 1..=12080 {
        let seconds = t as f64 / 1000.;
        let d = 6. - 4. * (seconds - 4.5).abs();
        let mut s = state(t);
        s.position_m = (Vector::new(425.59231, 107.27964, 1.79) + normal * d).to_array();
        s.com_m = s.position_m;
        s.linear_velocity_mps = (normal * if seconds <= 4.5 { 4. } else { -4. }).to_array();
        suite.observe(s, s, SimConfig::default(), 0., None);
        suite.drain(t, &mut events);
        for e in events.drain(..) {
            if let Reading::Gnss { satellites, fix } = e.reading {
                assert_eq!(t - e.sample_ms, 80);
                assert_eq!(satellites == 0, fix.is_none());
                if let Some(f) = fix {
                    let along = Vector::from_array(f.velocity_enu_mps).dot(normal);
                    assert!(if e.sample_ms <= 4500 {
                        along > 0.
                    } else {
                        along < 0.
                    });
                }
                record.push(satellites);
            }
        }
    }
    assert_eq!(record.len(), 120);
    let first = record.iter().position(|&n| n == 0).unwrap();
    let last = record.iter().rposition(|&n| n == 0).unwrap();
    assert!(record[first..=last].iter().all(|&n| n == 0));
    assert!(record[..first].windows(2).all(|w| w[0] >= w[1]));
    assert!(record[last + 1..].windows(2).all(|w| w[0] <= w[1]));
    assert_eq!(
        (record[0], record[first - 1], record[last + 1], record[119]),
        (12, 5, 5, 12)
    );
}

/// Digest of every event over a path that passes the Engineering door, the hall,
/// a campus building outside the Engineering proxy and an outage.
fn legacy_digest(mode: Mode) -> u64 {
    let mut suite = new(mode);
    if mode != Mode::Ideal {
        suite.set_gnss_outage([9000, 10000, 11000]).unwrap();
    }
    let places = [
        [437.76407, 99.96612, 1.79],
        [425.59231, 107.27964, 1.79],
        [404.33161, 115.38783, 1.79],
        [135.842434, -62.209589, 1.79],
        [0., 0., 1.79],
    ];
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    let mut events = Vec::new();
    for t in 1..=15000 {
        let mut s = state(t);
        s.position_m = places[((t - 1) / 3000) as usize];
        s.com_m = s.position_m;
        suite.observe(s, s, SimConfig::default(), 3., Some(2.));
        suite.drain(t, &mut events);
        for e in events.drain(..) {
            for byte in serde_json::to_vec(&e).unwrap() {
                hash = (hash ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3);
            }
        }
    }
    hash
}

// Recorded from tag before-p00-p08, before the receiver mode existed.
// libm results differ between platforms, so the pin is for the host that made it.
#[test]
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn existing_modes_are_bit_identical() {
    let digests = [Mode::Ideal, Mode::Calibrated, Mode::Reference, Mode::Faulted].map(legacy_digest);
    assert_eq!(digests, [
        14924069104374679006, 11167555562989435558, 4451767067072135355, 4877466379912892645,
    ]);
}

fn horizontal_errors(seed: u32, fixes: u64, hz_skip: u64) -> Vec<[f64; 3]> {
    let mut suite = Suite::new(Config::new(Mode::Receiver, seed), 0.);
    let open = Vector::new(-150., 100., 0.1);
    (1..=fixes)
        .filter_map(|k| match suite.gnss(k * 100, open, Vector::ZERO) {
            Reading::Gnss { fix: Some(f), .. } => (k % hz_skip == 0)
                .then(|| std::array::from_fn(|i| f.position_enu_m[i] - open[i])),
            _ => panic!("open sky lost the fix"),
        })
        .collect()
}

// Ensemble over independent sessions: one record is far shorter than needed.
#[test]
fn receiver_error_has_the_datasheet_cep_and_the_measured_correlation_time() {
    let (runs, per_run) = (400_u32, 12_600_u64); // 1260 s each
    let (mut radial, mut var, mut lagged) = (Vec::new(), 0., [0.; 2]);
    let mut steps = 0.;
    for seed in 0..runs {
        let e = horizontal_errors(seed, per_run, 1);
        radial.push(e[0][0].hypot(e[0][1]));
        for i in 0..2 {
            var += e[0][i] * e[0][i];
            lagged[0] += e[0][i] * e[6295][i]; // half of τ
            lagged[1] += e[0][i] * e[12_590][i]; // τ
        }
        steps += (1..200).map(|k| (e[k][0] - e[k - 1][0]).powi(2)).sum::<f64>() / 199.;
    }
    let n = 2. * f64::from(runs);
    radial.sort_by(f64::total_cmp);
    let sigma = 2. / (2. * LN_2).sqrt();
    // Three standard errors: √(2/n) of the variance, about 1.25 σ_r/√runs of the median.
    assert!((var / n / (sigma * sigma) - 1.).abs() < 3. * (2. / n).sqrt());
    assert!((radial[radial.len() / 2] - 2.).abs() < 0.25, "CEP {}", radial[radial.len() / 2]);
    for (c, lag) in lagged.iter().zip([0.5_f64, 1.]) {
        let rho = c / n / (sigma * sigma);
        assert!((rho - (-lag).exp()).abs() < 3. * (2. / n).sqrt(), "lag {lag} τ: {rho}");
    }
    // Fix to fix: 2 σ² dt/τ of wander, 2 j² of jitter and the 1 mm quantum.
    let step = (steps / f64::from(runs)).sqrt();
    let expected = (2. * sigma * sigma * 0.1 / 1259. + 2. * 0.02_f64.powi(2)).sqrt();
    assert!((step / expected - 1.).abs() < 0.02, "{step} vs {expected}");
    assert_ne!(horizontal_errors(1, 5, 1), horizontal_errors(2, 5, 1));
}

#[test]
fn receiver_is_shadowed_by_every_registered_building() {
    let read = |mode, p| match new(mode).gnss(100, p, Vector::ZERO) {
        Reading::Gnss { satellites, fix } => (satellites, fix.is_some()),
        _ => unreachable!(),
    };
    // Inside the large hall in the middle of the campus, not Engineering.
    let hall = Vector::new(135.842434, -62.209589, 1.79);
    assert_eq!(read(Mode::Calibrated, hall), (12, true));
    assert_eq!(read(Mode::Receiver, hall), (0, false));
    let engineering = Vector::new(404.33161, 115.38783, 1.79);
    assert_eq!(read(Mode::Receiver, engineering), (0, false));
    // The distance is continuous on a walk through several buildings.
    let mut last = campus_distance_m(Vector::new(-150., -120., 1.79));
    for k in 1..=60_000 {
        let d = campus_distance_m(Vector::new(-150. + 0.01 * f64::from(k), -120. + 0.004 * f64::from(k), 1.79));
        assert!((d - last).abs() <= 0.0108 + 1e-9);
        last = d;
    }
}

#[test]
fn rtk_has_centimetre_error_and_the_same_building_shadow() {
    let open = Vector::new(-150., 100., 0.1);
    let (mut radial, mut vertical) = (Vec::new(), 0.);
    for seed in 0..1000 {
        let mut suite = Suite::new(Config::new(Mode::Rtk, seed), 0.);
        let Reading::Gnss { fix: Some(f), .. } = suite.gnss(100, open, Vector::ZERO) else { panic!("open sky lost the fix") };
        let e: [f64; 3] = std::array::from_fn(|i| f.position_enu_m[i] - open[i]);
        radial.push(e[0].hypot(e[1]));
        vertical += e[2] * e[2] / 1000.;
        assert!(f.variance_m2[0] > 7e-5 && f.variance_m2[0] < 1e-4);
    }
    radial.sort_by(f64::total_cmp);
    // 0.01 m CEP, plus 3 mm of jitter in quadrature and the 1 mm quantum.
    let expected = 0.01 * (1. + (0.003_f64 * (2. * LN_2).sqrt() / 0.01).powi(2)).sqrt();
    assert!((radial[500] / expected - 1.).abs() < 0.1, "CEP {}", radial[500]);
    assert!((vertical.sqrt() / 0.0148_f64.hypot(0.003) - 1.).abs() < 0.08, "{}", vertical.sqrt());
    let hall = Vector::new(135.842434, -62.209589, 1.79);
    assert!(matches!(new(Mode::Rtk).gnss(100, hall, Vector::ZERO), Reading::Gnss { satellites: 0, fix: None }));
}

#[test]
fn camera_frames_follow_cumulative_deadlines_at_rates_that_do_not_divide_a_kilohertz() {
    // (rate, frames in (0, 60] s)
    for (rate, frames) in [([30, 1], 1800), ([30_000, 1001], 1798), ([1000, 1], 60_000), ([1, 7], 8)] {
        let camera = CameraRate::try_from(rate).unwrap();
        let [num, den] = rate.map(u64::from);
        let mut count = 0;
        assert_eq!(camera.due(0), None);
        for step in 1..=60_000 {
            if let Some((frame, late_us)) = camera.due(step) {
                count += 1;
                assert_eq!(frame, count);
                assert_eq!(step, (frame * den * 1000).div_ceil(num), "{rate:?} frame {frame}");
                assert!(late_us < 1000 || (late_us == 1000 && !(frame * den * 1_000_000).is_multiple_of(num)));
            }
        }
        assert_eq!(count, frames, "{rate:?}");
    }
    for bad in [[0, 1], [30, 0], [1001, 1]] {
        assert!(CameraRate::try_from(bad).is_err());
    }
}

#[test]
fn each_entity_has_its_own_noise_and_entity_zero_is_unchanged() {
    let fixes = |entity| {
        let mut suite = Suite::new(Config { entity, ..Config::new(Mode::Calibrated, 42) }, 0.);
        (1..=20).map(|k| match suite.gnss(k * 100, Vector::ZERO, Vector::ZERO) {
            Reading::Gnss { fix: Some(f), .. } => f.position_enu_m,
            _ => panic!("open sky"),
        }).collect::<Vec<_>>()
    };
    let mut plain = Suite::new(Config::new(Mode::Calibrated, 42), 0.);
    let Reading::Gnss { fix: Some(first), .. } = plain.gnss(100, Vector::ZERO, Vector::ZERO) else { panic!() };
    assert_eq!(fixes(0)[0], first.position_enu_m);
    assert_eq!(fixes(1), fixes(1));
    assert!(fixes(0) != fixes(1) && fixes(1) != fixes(2));
}

#[test]
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
fn s04_event_baseline() {
    // Captured before adding fixture handling. Hash the serialized event rows in delivery order.
    let mut hashes = Vec::new();
    for mode in [Mode::Ideal, Mode::Calibrated, Mode::Reference, Mode::Receiver, Mode::Rtk, Mode::Faulted] {
        for (seed, entity) in [(0, 0), (42, 0), (1234, 7)] {
            let mut suite = Suite::new(Config { entity, ..Config::new(mode, seed) }, 12.);
            if mode != Mode::Ideal {
                suite.set_gnss_outage([300, 500, 700]).unwrap();
            }
            let mut hash = 0xcbf29ce484222325u64;
            let mut events = Vec::new();
            let mut before = state(0);
            for t in 1..=1200 {
                let mut after = state(t);
                after.position_m = [-150., 100., 2. + t as f64 / 1000.];
                after.com_m = after.position_m;
                after.quaternion = Rotation::from_rotation_z(t as f64 * 0.001).to_array();
                after.linear_velocity_mps = [0., 0., 1.];
                after.angular_velocity_radps = [0., 0., 1.];
                after.angular_velocity_body_radps = [0., 0., 1.];
                suite.observe(before, after, SimConfig::default(), 9., Some(2.));
                before = after;
                suite.drain(t, &mut events);
                for byte in events.drain(..).flat_map(|e| serde_json::to_vec(&e).unwrap()) {
                    hash = (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3);
                }
            }
            hashes.push(hash);
        }
    }
    assert_eq!(hashes, [
        4206571051414335823, 4206571051414335823, 4206571051414335823,
        6295763978668079091, 12408788019801259514, 5565239811851167505,
        4906806615058191913, 16591334548366714954, 18017016247278204358,
        7252198138635197072, 11176689005137868647, 7380167555109166489,
        11216964072848044681, 8543320519253861803, 18092976277963309162,
        5619724340098477955, 12017725721933490593, 4457432257328795012,
    ]);
}

fn fixture_config(faults: serde_json::Value) -> Config {
    serde_json::from_value(serde_json::json!({"mode":"receiver","seed":42,"entity":8,"faults":faults})).unwrap()
}

#[test]
fn s04_validates_fixture_schema() {
    use serde_json::json;
    let stale = json!({"kind":"stale","sensor":"imu","startMs":5,"endMs":20});
    for (mode, faults, message) in [
        ("ideal", json!([stale]), "non-ideal"),
        ("rtk", json!([stale, stale]), "overlaps"),
        ("rtk", json!([{"kind":"stale","sensor":"imu","startMs":5,"endMs":5}]), "startMs < endMs"),
        ("rtk", json!([{"kind":"stale","sensor":"lidar","startMs":5,"endMs":20}]), "unknown variant"),
        ("rtk", json!([{"kind":"stale","sensor":"imu","startMs":5,"endMs":20,"sigma":1}]), "unknown field"),
        ("rtk", json!([{"kind":"dropout","sensor":"gnss","probability":-0.1,"startMs":5,"endMs":20}]), "invalid parameters"),
        ("rtk", json!([{"kind":"correlatedNoise","sensor":"imu","sigma":1,"tauS":0,"startMs":5,"endMs":20}]), "invalid parameters"),
        ("rtk", json!([{"kind":"imuClipping","accelLimit":200,"gyroLimit":1,"startMs":5,"endMs":20}]), "profile limits"),
    ] {
        let error = serde_json::from_value::<Config>(json!({"mode":mode,"seed":1,"faults":faults})).unwrap_err();
        assert!(error.to_string().contains(message), "{error}");
    }
    let error = serde_json::from_str::<Config>(r#"{"mode":"rtk","seed":1,"faults":[{"kind":"clockSkew","sensor":"imu","startMs":5,"endMs":20,"ppm":1e400}]}"#).unwrap_err();
    assert!(error.to_string().contains("out of range"));
}

fn fixture_stream(config: Config) -> Vec<Event> {
    let mut suite = Suite::new(config, 0.);
    let mut events = Vec::new();
    for t in 1..=1200 {
        let mut a = state(t);
        a.position_m = [-150., 100., 2.];
        a.com_m = a.position_m;
        suite.observe(a, a, SimConfig::default(), 10., Some(2.));
        suite.drain(t, &mut events);
    }
    events
}

#[test]
fn s04_fault_streams_preserve_unaffected_events_and_do_not_depend_on_each_other() {
    use serde_json::json;
    let gps = json!({"kind":"dropout","sensor":"gnss","probability":0.6,"startMs":200,"endMs":800});
    let imu = json!({"kind":"correlatedNoise","sensor":"imu","sigma":1,"tauS":0.2,"startMs":101,"endMs":800});
    let base = fixture_stream(fixture_config(json!([])));
    let drop = fixture_stream(fixture_config(json!([gps])));
    let noise = fixture_stream(fixture_config(json!([imu])));
    let both = fixture_stream(fixture_config(json!([imu, gps])));
    let reversed = fixture_stream(fixture_config(json!([gps, imu])));
    assert_eq!(both, reversed);
    assert_ne!(base, drop);
    assert_ne!(base, noise);
    let select = |events: &[Event], which| events.iter().copied().filter(|e| Sensor::from(e.reading) == which).collect::<Vec<_>>();
    assert_eq!(select(&drop, Sensor::Gnss), select(&both, Sensor::Gnss));
    assert_eq!(select(&noise, Sensor::Imu), select(&both, Sensor::Imu));
    for e in &base {
        let sensor = Sensor::from(e.reading);
        if !((sensor == Sensor::Imu && (101..800).contains(&e.sample_ms))
            || (sensor == Sensor::Gnss && (200..800).contains(&e.sample_ms))) {
            assert!(both.contains(e), "{e:?}");
        }
    }
}

#[test]
fn s04_stale_drop_and_clock_keep_the_acquisition_and_delivery_contract() {
    use serde_json::json;
    let events = fixture_stream(fixture_config(json!([
        {"kind":"stale","sensor":"gnss","startMs":200,"endMs":400},
        {"kind":"dropout","sensor":"gnss","startMs":400,"endMs":600},
        {"kind":"clockSkew","sensor":"gnss","startMs":600,"endMs":800,"ppm":1000,"stepUs":5000}
    ])));
    let gnss: Vec<_> = events.iter().filter(|e| matches!(e.reading, Reading::Gnss { .. })).collect();
    assert_eq!(gnss.iter().take(6).map(|e| (e.sample_ms, e.device_us, e.delivery_ms)).collect::<Vec<_>>(),
               [(100, 102000, 180), (100, 102000, 280), (100, 102000, 380),
                (600, 607000, 680), (700, 707100, 780), (800, 802000, 880)]);
    assert_eq!(gnss[0].reading, gnss[1].reading);
    assert_ne!(gnss[0].id, gnss[1].id);
}

#[test]
fn s04_signal_fixture_units_and_sampled_vibration() {
    use serde_json::json;
    let run = |faults| fixture_stream(fixture_config(faults));
    let base = run(json!([]));
    let signal = run(json!([
        {"kind":"vibration","startMs":200,"endMs":500,"accelAmplitude":2,"gyroAmplitude":1,"frequencyHz":253,"harmonic":0.5},
        {"kind":"imuClipping","startMs":300,"endMs":500,"accelLimit":8,"gyroLimit":0.2},
        {"kind":"magInterference","startMs":200,"endMs":500,"fieldUt":[1,2,3],"perAmpUt":[0.1,0,0]},
        {"kind":"pressureDisturbance","startMs":200,"endMs":500,"pressurePa":100},
        {"kind":"multipath","startMs":200,"endMs":500,"positionEnuM":[4,0,0],"sigma":0,"tauS":0.1,"growAccuracy":true}
    ]));
    let read = |events: &[Event], t, kind| events.iter().find(|e| e.sample_ms == t && Sensor::from(e.reading) == kind).unwrap().reading;
    let Reading::Imu { accel_mps2: a, .. } = read(&signal, 204, Sensor::Imu) else { panic!() };
    let Reading::Imu { accel_mps2: b, .. } = read(&base, 204, Sensor::Imu) else { panic!() };
    let phase = 3. * TAU * 0.004;
    assert!((a[0] - b[0] - 2. * (phase.sin() + 0.5 * (2. * phase).sin())).abs() < 1e-12);
    let Reading::Imu { accel_mps2, gyro_radps } = read(&signal, 304, Sensor::Imu) else { panic!() };
    assert_eq!(accel_mps2[2], 8.);
    assert_eq!(gyro_radps[0], 0.2);
    let Reading::Mag { field_ut: a } = read(&signal, 200, Sensor::Mag) else { panic!() };
    let Reading::Mag { field_ut: b } = read(&base, 200, Sensor::Mag) else { panic!() };
    for i in 0..3 { assert!((a[i] - b[i] - [2., 2., 3.][i]).abs() < 1e-12); }
    let pressure = |events: &[Event], t| match read(events, t, Sensor::Baro) {
        Reading::Baro { pressure_pa, .. } => pressure_pa,
        _ => panic!(),
    };
    let first = pressure(&signal, 200) - pressure(&base, 200);
    assert!((21.8..22.5).contains(&first));
    assert!(pressure(&signal, 520) > pressure(&base, 520));
    let fix = |events: &[Event]| match read(events, 300, Sensor::Gnss) {
        Reading::Gnss { fix: Some(f), .. } => f,
        _ => panic!(),
    };
    let (a, b) = (fix(&signal), fix(&base));
    let bias = 4. * (1. - (-1_f64).exp());
    assert!((a.position_enu_m[0] - b.position_enu_m[0] - bias).abs() < 1e-12);
    assert!((a.variance_m2[0] - b.variance_m2[0] - bias.powi(2)).abs() < 1e-12);
}

use alamein_contract::clock::{sample_word, Clock, Error, SensorCursor, DEFAULT_STEP_NS};
use alamein_contract::frames::*;
use std::f64::consts::FRAC_1_SQRT_2 as H;

const AXES: [[f64; 3]; 3] = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];

fn near(a: [f64; 3], b: [f64; 3]) {
    for (x, y) in a.into_iter().zip(b) {
        assert!((x - y).abs() < 1e-10, "{a:?} vs {b:?}");
    }
}

// Use a separately written direction cosine matrix to test physical orientation,
// rather than relying only on conversions undoing one another.
fn rotate(q: Rotation, [a, b, c]: [f64; 3]) -> [f64; 3] {
    let [x, y, z, w] = q.xyzw();
    [
        a * (1. - 2. * (y * y + z * z)) + b * 2. * (x * y - w * z) + c * 2. * (x * z + w * y),
        a * 2. * (x * y + w * z) + b * (1. - 2. * (x * x + z * z)) + c * 2. * (y * z - w * x),
        a * 2. * (x * z - w * y) + b * 2. * (y * z + w * x) + c * (1. - 2. * (x * x + y * y)),
    ]
}

#[test]
fn t01_1_world_body_and_optical_axes() {
    let cases = [
        ([0.; 3], [0.; 3], [0.; 3], [0.; 3]),
        (
            [10., 0., 0.],
            [0., -10., 0.],
            [0., 10., 0.],
            [1000., 0., 0.],
        ),
        (
            [0., 10., 0.],
            [10., 0., 0.],
            [10., 0., 0.],
            [0., -1000., 0.],
        ),
        (
            [0., 0., 10.],
            [0., 0., 10.],
            [0., 0., -10.],
            [0., 0., 1000.],
        ),
    ];
    for (p, nwu, ned, unreal) in cases {
        let enu = EnuM(p);
        near(enu.nwu().0, nwu);
        near(enu.ned().0, ned);
        near(enu.unreal().0, unreal);
        near(enu.nwu().enu().0, p);
        near(enu.ned().enu().0, p);
        near(enu.unreal().enu().0, p);
        near(velocity_enu_to_ned_mps(p), ned);
        near(velocity_enu_to_unreal_cmps(p), unreal);
    }
    let flu = [2., 3., -5.];
    near(flu_to_frd(flu), [2., -3., 5.]);
    near(camera_flu_to_optical(flu), [-3., 5., 2.]);
    near(optical_to_camera_flu(camera_flu_to_optical(flu)), flu);
    near(axial_to_unreal_si(flu), [-2., 3., 5.]);
}

#[test]
fn t01_1_attitude_direction_and_rotation_roundtrip() {
    assert!(Rotation::from_xyzw([0.; 4]).is_none());
    assert!(Rotation::from_xyzw([f64::NAN, 0., 0., 1.]).is_none());
    let id = Rotation::from_xyzw([0., 0., 0., 1.]).unwrap();
    assert_eq!(id.wxyz(), [1., 0., 0., 0.]);
    near(rotate(FluToEnu(id).ned().0, AXES[0]), AXES[1]); // east
    for xyzw in [
        id.xyzw(),
        [H, 0., 0., H],
        [-H, 0., 0., H],
        [0., H, 0., H],
        [0., -H, 0., H],
        [0., 0., H, H],
        [0., 0., -H, H],
        [0.24, -0.42, 0.3, 0.71],
    ] {
        let q = FluToEnu(Rotation::from_xyzw(xyzw).unwrap());
        for body in AXES {
            let [f, l, u] = body;
            let world = rotate(q.0, body);
            let [east, north, up] = world;
            near(rotate(q.nwu().0, body), [north, -east, up]);
            near(rotate(q.ned().0, [f, -l, -u]), [north, east, -up]);
            near(rotate(q.unreal().0, [f, -l, u]), [east, -north, up]);
            for output in [q.nwu().enu(), q.ned().enu(), q.unreal().enu()] {
                near(rotate(output.0, body), world);
            }
        }
    }
}

#[test]
fn t01_2_engineering_stair_frame() {
    let stair = EnuM([429.1924, 105.1165, 0.]);
    let target = NedM([105.1165, 429.1924, 0.]);
    near(stair.ned().0, target.0);
    near(stair.nwu().ned().0, target.0);
    near(stair.unreal().0, [42919.24, -10511.65, 0.]);
    // Negative control. Intentional relabeling, never used in the adapter.
    let wrong = NwuM(stair.0).ned().0;
    let miss_m = (wrong[0] - target.0[0]).hypot(wrong[1] - target.0[1]);
    assert!((miss_m - 624.91).abs() < 0.005);
}

#[test]
fn t01_3_deadlines_have_no_cumulative_drift() {
    let mut clock = Clock::new(1, DEFAULT_STEP_NS).unwrap();
    assert_eq!(clock.due(30, 1).unwrap(), None);
    let mut images = 0;
    let mut fractional = 0;
    for _ in 0..60_000 {
        let now = clock.advance().unwrap();
        if let Some(index) = clock.due(30, 1).unwrap() {
            images += 1;
            assert_eq!(index, images);
            let error = now.time_ns * 30 - index * 1_000_000_000;
            assert!(error < DEFAULT_STEP_NS * 30);
        }
        if let Some(index) = clock.due(30_000, 1001).unwrap() {
            fractional += 1;
            assert_eq!(index, fractional);
            let error = now.time_ns * 30_000 - index * 1_001_000_000_000;
            assert!(error < DEFAULT_STEP_NS * 30_000);
        }
    }
    assert_eq!(clock.stamp().tick, 60_000);
    assert_eq!(clock.stamp().time_ns, 60_000_000_000);
    assert_eq!((images, fractional), (1800, 1798));
    assert_eq!(clock.due(1001, 1), Err(Error::RateAboveStepFrequency));
    assert_eq!(clock.due(1, 0), Err(Error::InvalidRate));
}

#[test]
fn t01_4_clock_pause_reset_and_stale_packets() {
    let mut c = Clock::new(4, DEFAULT_STEP_NS).unwrap();
    let start = c.stamp();
    c.accept_command(start).unwrap();
    assert_eq!(c.accept_command(start), Err(Error::DuplicateCommand));
    c.set_paused(true);
    assert_eq!(c.advance(), Err(Error::Paused));
    assert_eq!(c.stamp(), start);
    assert_eq!(c.single_step().unwrap().tick, 1);
    assert_eq!(c.advance(), Err(Error::Paused));
    c.set_paused(false);
    assert_eq!(c.single_step(), Err(Error::NotPaused));
    assert_eq!(c.accept_command(start), Err(Error::WrongTick));
    assert_eq!(c.reset(4), Err(Error::WrongSession));
    c.reset(5).unwrap();
    assert_eq!(c.stamp().tick, 0);
    assert_eq!(c.accept_command(start), Err(Error::WrongSession));
    c.accept_command(c.stamp()).unwrap();
    assert_eq!(c.advance().unwrap().time_ns, DEFAULT_STEP_NS);
}

#[test]
fn t01_4_sensor_cursor_orders_by_acquisition_per_channel() {
    let mut clock = Clock::new(7, 2_000_000).unwrap();
    let mut gps = SensorCursor::default();
    let mut barometer = SensorCursor::default();
    for _ in 0..10 {
        clock.advance().unwrap();
    }

    let (sample, delivery) = gps.accept(&clock, 7, 4, 8).unwrap().unwrap();
    assert_eq!((sample.time_ns, delivery.time_ns), (8_000_000, 16_000_000));
    assert_eq!(gps.accept(&clock, 7, 4, 8), Ok(None));
    assert_eq!(gps.accept(&clock, 7, 3, 9), Ok(None));
    assert_eq!(gps.accept(&clock, 7, 4, 10), Ok(None));
    assert_eq!(
        barometer.accept(&clock, 7, 4, 8),
        Ok(Some((sample, delivery)))
    );
    // Shorter delay, newer reading. Both packets were available at tick 10.
    assert!(gps.accept(&clock, 7, 5, 6).unwrap().is_some());
}

#[test]
fn t01_4_sensor_cursor_validates_before_consuming_and_survives_reset() {
    let mut clock = Clock::new(8, DEFAULT_STEP_NS).unwrap();
    let mut cursor = SensorCursor::default();
    clock.advance().unwrap();
    clock.advance().unwrap();
    assert_eq!(cursor.accept(&clock, 8, 0, 1), Err(Error::WrongTick));
    assert_eq!(cursor.accept(&clock, 8, 2, 1), Err(Error::WrongTick));
    assert_eq!(cursor.accept(&clock, 8, 2, 3), Err(Error::WrongTick));
    assert!(cursor.accept(&clock, 8, 1, 2).unwrap().is_some());
    clock.advance().unwrap();
    assert!(cursor.accept(&clock, 8, 2, 3).unwrap().is_some());
    assert_eq!(cursor.accept(&clock, 8, 1, 4), Err(Error::WrongTick));

    clock.reset(9).unwrap();
    let first = clock.advance().unwrap();
    assert_eq!(cursor.accept(&clock, 8, 1, 1), Err(Error::WrongSession));
    assert_eq!(cursor.accept(&clock, 9, 1, 1), Ok(Some((first, first))));
    assert_eq!(cursor.accept(&clock, 8, 1, 1), Err(Error::WrongSession));
    // Even a retired clock that validates its own session cannot rewind us.
    let mut retired = Clock::new(8, DEFAULT_STEP_NS).unwrap();
    retired.advance().unwrap();
    assert_eq!(cursor.accept(&retired, 8, 1, 1), Err(Error::WrongSession));
    assert_eq!(cursor.accept(&clock, 9, 1, 1), Ok(None));
}

#[test]
fn clock_overflow_does_not_partially_advance() {
    assert_eq!(Clock::new(0, 0).unwrap_err(), Error::ZeroStep);
    let mut c = Clock::new(1, u64::MAX).unwrap();
    let last = c.advance().unwrap();
    assert_eq!(c.advance(), Err(Error::Overflow));
    assert_eq!(last, c.stamp());
}

#[test]
fn t01_4_render_sampling_does_not_change_sensor_replay() {
    // A deterministic test integrator in integer units, not a flight model.
    fn run(fps: u32, seed: u64) -> Vec<(u64, i64, u64)> {
        let mut c = Clock::new(1, DEFAULT_STEP_NS).unwrap();
        let mut trace = Vec::new();
        let mut x = 0;
        let mut v = 0;
        for tick in 1..=2000 {
            c.accept_command(c.stamp()).unwrap();
            v += if tick <= 1000 { 1 } else { -1 };
            x += v;
            let stamp = c.advance().unwrap();
            if let Some(frame) = c.due(fps, 1).unwrap() {
                let _ = sample_word(seed, 4, 9, frame, 0);
            }
            if let Some(imu) = c.due(250, 1).unwrap() {
                trace.push((stamp.time_ns, x, sample_word(seed, 4, 3, imu, 0)));
            }
        }
        trace
    }
    let reference = run(30, 101);
    assert_eq!(reference.len(), 500);
    assert_eq!(reference[0].2, 0xbdc8_6f56_9678_205f);
    assert_eq!(reference, run(60, 101));
    assert_ne!(reference, run(60, 102));
}

fn cross([a, b, c]: [f64; 3], [d, e, f]: [f64; 3]) -> [f64; 3] {
    [b * f - c * e, c * d - a * f, a * e - b * d]
}

fn multiply(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    let [ax, ay, az, aw] = a;
    let [bx, by, bz, bw] = b;
    [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]
}

/// Angle of the rotation between two unit quaternions, degrees. q and -q agree.
fn angle_deg(a: Rotation, b: Rotation) -> f64 {
    let [x, y, z, w] = a.xyzw();
    let [dx, dy, dz, dw] = multiply([-x, -y, -z, w], b.xyzw());
    (2.0 * dx.hypot(dy).hypot(dz).atan2(dw.abs())).to_degrees()
}

// T01.1 limits stated in the plan: 1 mm and 0.05 degrees, at the origin and
// 10 m along each axis, for +-90 degrees about each axis and a compound turn.
#[test]
fn t01_1_every_boundary_round_trips_within_1_mm_and_0_05_deg() {
    const MM: f64 = 0.001;
    let miss = |a: [f64; 3], b: [f64; 3]| (0..3).map(|i| (a[i] - b[i]).powi(2)).sum::<f64>().sqrt();
    let points = [[0.; 3], [10., 0., 0.], [0., 10., 0.], [0., 0., 10.], [-10., 10., -10.]];
    let quarter = |axis: usize, sign: f64| {
        let mut q = [0., 0., 0., H];
        q[axis] = sign * H;
        q
    };
    let mut turns = vec![[0., 0., 0., 1.]];
    for axis in 0..3 {
        turns.push(quarter(axis, 1.));
        turns.push(quarter(axis, -1.));
    }
    turns.push(multiply(quarter(2, 1.), multiply(quarter(1, -1.), quarter(0, 1.))));
    turns.push(multiply(quarter(0, -1.), [0.24, -0.42, 0.3, 0.71]));
    for xyzw in turns {
        let q = FluToEnu(Rotation::from_xyzw(xyzw).unwrap());
        for back in [q.nwu().enu(), q.ned().enu(), q.unreal().enu(), q.nwu().ned().enu()] {
            assert!(angle_deg(q.0, back.0) < 0.05);
        }
        for point in points {
            for back in [
                EnuM(point).nwu().enu().0,
                EnuM(point).ned().enu().0,
                EnuM(point).unreal().enu().0,
            ] {
                assert!(miss(back, point) < MM);
            }
            // Camera optical: a point given in the optical frame of a camera
            // aligned with the body goes to the world and back.
            let optical = camera_flu_to_optical(point);
            let world = rotate(q.0, optical_to_camera_flu(optical));
            let [x, y, z, w] = q.0.xyzw();
            let local = rotate(Rotation::from_xyzw([-x, -y, -z, w]).unwrap(), world);
            assert!(miss(camera_flu_to_optical(local), optical) < MM);
            assert!(miss(optical_to_camera_flu(optical), point) < MM);
        }
    }
    // The optical frame is right, down, forward: z out of the lens, x cross y = z.
    near(optical_to_camera_flu([0., 0., 1.]), [1., 0., 0.]);
    near(optical_to_camera_flu(cross([1., 0., 0.], [0., 1., 0.])), [1., 0., 0.]);
}

// Angular velocity and torque are cross products. Under a mirrored basis they
// must equal the cross product of the mirrored polar vectors.
#[test]
fn t01_1_axial_vectors_keep_their_meaning_under_every_basis_change() {
    let mirror = |p: [f64; 3]| {
        let [x, y, z] = EnuM(p).unreal().0;
        [x / 100., y / 100., z / 100.]
    };
    for (r, f) in [([0.3, 0., 0.], [0., 2., 0.]), ([0., 0.2, 0.], [0., 0., 3.]), ([1., -2., 3.], [-4., 5., 6.])] {
        near(axial_to_unreal_si(cross(r, f)), cross(mirror(r), mirror(f)));
        // Proper changes of basis treat axial and polar vectors alike.
        near(flu_to_frd(cross(r, f)), cross(flu_to_frd(r), flu_to_frd(f)));
        near(camera_flu_to_optical(cross(r, f)), cross(camera_flu_to_optical(r), camera_flu_to_optical(f)));
        near(EnuM(cross(r, f)).ned().0, cross(EnuM(r).ned().0, EnuM(f).ned().0));
        near(EnuM(cross(r, f)).nwu().0, cross(EnuM(r).nwu().0, EnuM(f).nwu().0));
    }
    // Positive yaw (counter-clockwise from above) is positive in ENU and must
    // turn the nose from +X toward Unreal -Y, a negative rotation there.
    near(axial_to_unreal_si([0., 0., 1.]), [0., 0., -1.]);
}

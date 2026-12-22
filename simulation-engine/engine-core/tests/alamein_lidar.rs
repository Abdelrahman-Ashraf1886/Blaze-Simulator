//! P10 scanning LiDAR against a synthetic measurement room and the V8 stations.
//! Every room answer comes from an independent ray and box intersection below.
use engine_core::{
    environment::{Environment, Obstacle, ObstacleShape, Surface},
    sensors::{
        lidar::{Config, Profile, Scan, Scanner},
        p05,
    },
    sim::{BodyInput, SimConfig, SimState, Simulation},
    vehicle::{recompute_totals, CollisionShape, PartBody, ShapePose, Vehicle, VehicleDefinition},
};
use rapier3d_f64::math::{Rotation, Vector};
use serde::Deserialize;
use std::f64::consts::TAU;

const IDENTITY: [f64; 4] = [0., 0., 0., 1.];
const TILE: Surface = Surface { friction: 0.65, restitution: 0.05 };
const ZERO_G: SimConfig = SimConfig { dt_s: 0.001, gravity_mps2: 0. };
const MAX_M: f64 = 40.;

fn body() -> Vehicle {
    let half_extents: [f64; 3] = [0.12, 0.09, 0.03];
    let [x, y, z] = half_extents.map(|h| h * h / 3.);
    let part = PartBody {
        part_id: "body".into(),
        mass_kg: 1.,
        com: [0.; 3],
        inertia: [y + z, x + z, x + y, 0., 0., 0.],
        pose: ShapePose { position: [0.; 3], quaternion: IDENTITY },
        shape: CollisionShape::Box { half_extents },
    };
    let totals = recompute_totals(std::slice::from_ref(&part));
    Vehicle::from_definition(VehicleDefinition {
        version: 1,
        parts: vec![part],
        motors: vec![],
        total_mass_kg: totals.mass_kg,
        com: totals.com,
        inertia: totals.inertia,
        missing_mass: vec![],
    })
    .unwrap()
}

/// Id, lowest corner and highest corner of an axis-aligned box in ENU metres.
type Block = (&'static str, [f64; 3], [f64; 3]);

/// Walls 5 m ahead, 2 m left and 10 m right of the origin. Open behind.
const ROOM: [Block; 8] = [
    ("front-left", [5., -1., 0.], [5.2, 2.2, 6.]),
    ("front-right", [5., -10.2, 0.], [5.2, -2., 6.]),
    ("lintel", [5., -2., 2.], [5.2, -1., 6.]), // Over a 1 m wide, 2 m high aperture.
    ("left", [-3., 2., 0.], [5., 2.2, 6.]),
    ("right", [-3., -10.2, 0.], [5., -10., 6.]),
    // 2 cm square, on the 30 degree column at 1.5 m.
    ("post", [1.289, 0.74, 0.], [1.309, 0.76, 6.]),
    ("glass:panel", [1.5, -4.02, 0.], [2.5, -4., 6.]),
    ("overhang", [-2., -0.5, 2.], [-1., 0.5, 2.2]),
];
const EYE: [f64; 3] = [0., 0., 1.5];

fn world(blocks: &[Block], start: [f64; 3]) -> Simulation {
    let env = Environment {
        ground: Some(TILE),
        obstacles: blocks
            .iter()
            .map(|(id, lo, hi)| Obstacle {
                id: (*id).into(),
                center: std::array::from_fn(|i| (lo[i] + hi[i]) / 2.),
                shape: ObstacleShape::Box {
                    half_extents: std::array::from_fn(|i| (hi[i] - lo[i]) / 2.),
                },
                quaternion: IDENTITY,
                surface: TILE,
            })
            .collect(),
        ..Default::default()
    };
    ready(&env, start)
}

/// The zero-load tick populates the query pipeline.
fn ready(env: &Environment, start: [f64; 3]) -> Simulation {
    let mut sim = Simulation::with_environment(&body(), ZERO_G, env, start).unwrap();
    sim.step(&BodyInput::default());
    assert_eq!(sim.state().position_m, start);
    sim
}

/// Slab intersection with the floor and the boxes, without Rapier.
fn oracle(blocks: &[Block], origin: Vector, d: Vector) -> (char, Option<f64>) {
    let mut best = (MAX_M, "");
    let mut near = |t: f64, id| {
        if t >= 0. && t <= best.0 {
            best = (t, id);
        }
    };
    if d.z < 0. {
        near(-origin.z / d.z, "ground");
    }
    for (id, lo, hi) in blocks {
        let (mut enter, mut exit) = (f64::NEG_INFINITY, f64::INFINITY);
        for i in 0..3 {
            if d[i] == 0. {
                if origin[i] < lo[i] || origin[i] > hi[i] {
                    exit = f64::NEG_INFINITY;
                }
                continue;
            }
            let (a, b) = ((lo[i] - origin[i]) / d[i], (hi[i] - origin[i]) / d[i]);
            enter = enter.max(a.min(b));
            exit = exit.min(a.max(b));
        }
        if enter <= exit {
            near(enter, id);
        }
    }
    match best {
        (_, "") => ('N', None),
        (_, id) if id.starts_with("glass:") || id.starts_with("mesh:") => ('U', None),
        (t, _) if t < 0.1 => ('C', None),
        (t, _) => ('H', Some(t)),
    }
}

fn beam(scan: &Scan, column: usize, channel: usize) -> (char, Option<f64>) {
    let i = column * scan.elevations_rad.len() + channel;
    (scan.status.as_bytes()[i] as char, scan.ranges_m[i])
}

fn direction(scan: &Scan, column: usize, channel: usize) -> Vector {
    let (sa, ca) = scan.azimuths_rad[column].sin_cos();
    let (se, ce) = scan.elevations_rad[channel].sin_cos();
    Vector::new(ce * ca, ce * sa, se)
}

fn check(scan: &Scan) {
    let beams = scan.elevations_rad.len() * scan.azimuths_rad.len();
    assert_eq!(scan.column_offset_us.len(), scan.azimuths_rad.len());
    assert_eq!((scan.ranges_m.len(), scan.status.len()), (beams, beams));
    for (range, status) in scan.ranges_m.iter().zip(scan.status.chars()) {
        assert!("HNUC".contains(status));
        assert_eq!(range.is_some(), status == 'H');
        assert!(range.is_none_or(|r| (0.1..=MAX_M).contains(&r)));
    }
}

/// Compare every beam with the oracle for the sensor pose at its column time.
/// Beams that graze an edge within rounding may differ in status, so count them.
fn compare(blocks: &[Block], scan: &Scan, pose: impl Fn(u64) -> (Vector, Rotation)) -> (f64, usize) {
    let (mut worst, mut other) = (0_f64, 0);
    for (column, offset) in scan.column_offset_us.iter().enumerate() {
        let (origin, attitude) = pose(scan.start_us + offset);
        for channel in 0..scan.elevations_rad.len() {
            let expected = oracle(blocks, origin, attitude * direction(scan, column, channel));
            match (expected, beam(scan, column, channel)) {
                ((a, Some(x)), (b, Some(y))) if a == b => worst = worst.max((x - y).abs()),
                (a, b) if a == b => {}
                _ => other += 1,
            }
        }
    }
    (worst, other)
}

/// One scan from a fixed pose, without moving the vehicle in the solver.
fn still(sim: &Simulation, profile: Profile, position_m: [f64; 3], yaw: f64) -> Scan {
    let mut scanner = Scanner::new(Config { profile });
    let quaternion = Rotation::from_rotation_z(yaw).to_array();
    let at = |steps| SimState { steps, position_m, quaternion, ..sim.state() };
    let scan = (0..100).find_map(|k| scanner.tick(&at(k), &at(k + 1), sim)).unwrap();
    check(&scan);
    scan
}

fn below(profile: Profile) -> [f64; 3] {
    let mount = Scanner::new(Config { profile }).mount().position_m;
    std::array::from_fn(|i| EYE[i] - mount[i])
}

#[test]
fn room_ranges_match_the_closed_form_answers() {
    let sim = world(&ROOM, below(Profile::Reference36));
    let ring = still(&sim, Profile::Reference36, EYE, 0.);
    assert!(ring.column_offset_us.iter().all(|&t| t == 0));
    assert_eq!(ring.elevations_rad, [0.]);
    // Ahead, left, right and the open side. Azimuth grows to the left.
    for (column, expected) in [(0, 5.), (9, 2.), (27, 10.)] {
        let (status, range) = beam(&ring, column, 0);
        assert_eq!(status, 'H');
        assert!((range.unwrap() - expected).abs() < 1e-9);
        // 20 degrees off the normal, where the same wall is still first.
        let oblique = if column == 27 { column + 1 } else { column + 2 };
        let turn = (ring.azimuths_rad[oblique] - ring.azimuths_rad[column]).cos();
        assert!((beam(&ring, oblique, 0).1.unwrap() - expected / turn).abs() < 1e-9);
    }
    assert_eq!(beam(&ring, 18, 0), ('N', None));
    let (worst, other) = compare(&ROOM, &ring, |_| (Vector::from_array(EYE), Rotation::IDENTITY));
    assert!(worst < 1e-9 && other == 0, "{worst} {other}");

    let scan = still(&sim, Profile::Scan16, below(Profile::Scan16), 0.);
    let (worst, other) = compare(&ROOM, &scan, |_| (Vector::from_array(EYE), Rotation::IDENTITY));
    println!("P10_ROOM,worst_m,{worst:e},other,{other}");
    assert!(worst < 1e-9 && other == 0, "{worst} {other}");
    // Channel 7 is 1 degree down and channel 8 is 1 degree up.
    let level = 1_f64.to_radians().cos();
    // The 2 cm post fills one column. Its neighbours pass it.
    let post = |column| beam(&scan, column, 8).1.unwrap() * level;
    assert!((post(30) - 1.289 / 30_f64.to_radians().cos()).abs() < 1e-9);
    assert!(post(29) > 3. && post(31) > 3.);
    // Through the aperture nothing is in range, but the lintel is seen above it.
    assert_eq!(beam(&scan, 343, 8), ('N', None));
    assert_eq!(beam(&scan, 343, 12).0, 'H');
    // Glass hides the opaque wall 10 m to the right. It must not leak through.
    assert_eq!(beam(&scan, 297, 8), ('U', None));
    assert!((beam(&scan, 270, 8).1.unwrap() * level - 10.).abs() < 1e-9);
    // Straight behind, the level ring sees nothing. Channels find the floor and overhang.
    let steep = 15_f64.to_radians();
    assert!((beam(&scan, 180, 0).1.unwrap() - 1.5 / steep.sin()).abs() < 1e-9);
    assert!((beam(&scan, 180, 15).1.unwrap() - 0.5 / steep.sin()).abs() < 1e-9);
}

#[test]
fn limits_and_tags_never_look_like_free_space() {
    // Blocks just above the deck of the drone, in front of the mount.
    let near = |id, x: f64| world(&[(id, [x, -0.05, 1.49], [x + 0.02, 0.05, 1.6])], below(Profile::Scan16));
    let ahead = |sim: &Simulation| beam(&still(sim, Profile::Scan16, below(Profile::Scan16), 0.), 0, 8);
    let slant = 1_f64.to_radians().cos();
    assert_eq!(ahead(&near("block", 0.05)), ('C', None));
    let (status, range) = ahead(&near("block", 0.2));
    assert!(status == 'H' && (range.unwrap() - 0.2 / slant).abs() < 1e-9);
    for id in ["glass:near", "mesh:near"] {
        assert_eq!(ahead(&near(id, 0.2)), ('U', None));
        assert_eq!(ahead(&near(id, 0.05)), ('U', None));
    }
    // The maximum range ends between a wall at 39.9 m and one at 40.1 m.
    for (x, expected) in [(39.9, 'H'), (40.1, 'N')] {
        let sim = world(&[("far", [x, -1., 0.], [x + 1., 1., 9.])], below(Profile::Reference36));
        let ring = still(&sim, Profile::Reference36, EYE, 0.);
        assert_eq!(beam(&ring, 0, 0).0, expected);
        // The body-centred ring starts inside the drone's own hull.
        assert_eq!(ring.status.matches('N').count(), if expected == 'H' { 35 } else { 36 });
    }
}

/// Spin at 3 rad/s and translate. Returns the scans, the state at 100 ms and
/// the final state hash.
fn moving() -> (Vec<Scan>, SimState, u64) {
    let vehicle = body();
    let mut sim = world(&ROOM, below(Profile::Scan16));
    let izz = vehicle.totals.inertia[2];
    let mut scanner = Scanner::new(Config { profile: Profile::Scan16 });
    let (mut scans, mut start) = (Vec::new(), sim.state());
    let kick = BodyInput {
        force_body_n: Vector::new(1500., -800., 200.),
        torque_body_nm: Vector::Z * (3. * izz / 0.001),
    };
    for tick in 0..220 {
        let before = sim.state();
        sim.step(&if tick == 0 { kick } else { BodyInput::default() });
        let after = sim.state();
        if after.steps == 100 {
            start = after;
        }
        scans.extend(scanner.tick(&before, &after, &sim));
    }
    (scans, start, sim.state_hash())
}

#[test]
fn moving_columns_use_the_pose_at_their_own_time() {
    let (scans, start, hash) = moving();
    // The scanner starts one tick into the first period and waits for the next.
    assert_eq!(scans.len(), 1);
    let scan = &scans[0];
    check(scan);
    assert_eq!((scan.scan, scan.start_us, scan.period_us), (1, 100_000, 100_000));
    // Evenly spread, to the whole microsecond, and inside one period.
    assert_eq!(scan.column_offset_us.len(), 360);
    for (column, &offset) in scan.column_offset_us.iter().enumerate() {
        let even = column as f64 * 100_000. / 360.;
        assert!((0. ..1.).contains(&(even - offset as f64)), "{column}");
    }
    let v = Vector::from_array;
    let velocity = v(start.linear_velocity_mps);
    let rate = start.angular_velocity_radps[2];
    assert!((rate - 3.).abs() < 1e-9 && velocity.length() > 1.5);
    let [_, _, z, w] = start.quaternion;
    let yaw = 2. * z.atan2(w);
    // Constant velocity and yaw rate give the exact pose at each column.
    let pose = |time_us: u64| {
        let t = (time_us - scan.start_us) as f64 * 1e-6;
        let attitude = Rotation::from_rotation_z(yaw + rate * t);
        (v(start.position_m) + velocity * t + attitude * v(scan.mount.position_m), attitude)
    };
    let (worst, other) = compare(&ROOM, scan, pose);
    let (frozen, moved) = compare(&ROOM, scan, |_| pose(scan.start_us));
    println!("P10_MOTION,worst_m,{worst:e},other,{other},frozen_worst_m,{frozen:.3},frozen_other,{moved}");
    // Steep beams amplify the interpolation error, which stays microscopic.
    assert!(worst < 1e-5 && other <= 2, "{worst} {other}");
    assert!(frozen > 0.1 && moved > 50, "{frozen} {moved}");
    let (again, _, same) = moving();
    assert_eq!((again, same), (scans, hash));
}

#[test]
fn p05_measurements_do_not_change_with_a_lidar() {
    for mode in [p05::Mode::Ideal, p05::Mode::Calibrated, p05::Mode::Reference, p05::Mode::Faulted] {
        let run = |lidar: Option<Profile>| {
            let mut sim = world(&ROOM, below(Profile::Scan16));
            let mut suite = p05::Suite::new(p05::Config { mode, seed: 42 }, 0.);
            let mut scanner = lidar.map(|profile| Scanner::new(Config { profile }));
            let (mut events, mut scans) = (Vec::new(), 0);
            for _ in 0..310 {
                let before = sim.state();
                sim.step(&BodyInput::default());
                suite.tick(before, &sim, 3.);
                if let Some(scanner) = &mut scanner {
                    scans += usize::from(scanner.tick(&before, &sim.state(), &sim).is_some());
                }
                suite.drain(sim.state().steps, &mut events);
            }
            (serde_json::to_string(&events).unwrap(), sim.state_hash(), scans)
        };
        let (events, hash, none) = run(None);
        assert_eq!(none, 0);
        for (profile, count) in [(Profile::Reference36, 3), (Profile::Scan16, 2)] {
            assert_eq!(run(Some(profile)), (events.clone(), hash, count));
        }
    }
}

#[test]
fn stream_record_and_strict_config() {
    let parse = |s| serde_json::from_str::<Config>(s);
    assert_eq!(parse(r#"{"profile":"scan-16"}"#).unwrap().profile, Profile::Scan16);
    for bad in ["{}", "null", r#"{"profile":"scan-32"}"#, r#"{"profile":"scan-16","rate":10}"#] {
        assert!(parse(bad).is_err(), "{bad}");
    }
    let sim = world(&ROOM, below(Profile::Scan16));
    let scan = still(&sim, Profile::Scan16, below(Profile::Scan16), 0.);
    let text = serde_json::to_string(&scan).unwrap();
    let head = r#"{"version":1,"scan":0,"profile":"scan-16","frame":"lidar_link","start_us":0,"period_us":100000,"mount":{"position_m":[0.0,0.0,0.05],"sensor_to_flu_xyzw":[0.0,0.0,0.0,1.0]},"limits_m":[0.1,40.0],"elevations_rad":[-0.261799387"#;
    assert!(text.starts_with(head), "{}", &text[..400]);
    let degrees: Vec<f64> = scan.elevations_rad.iter().map(|e| e.to_degrees().round()).collect();
    assert_eq!(degrees, (0..16).map(|i| f64::from(2 * i - 15)).collect::<Vec<_>>());
}

// V8 Engineering stations. The colliders and the expected ranges are frozen.
#[derive(Deserialize)]
struct Fixture {
    id: String,
    center: [f64; 3],
    #[serde(flatten)]
    shape: Shape,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Shape {
    Box { size: [f64; 3], yaw: f64 },
    Cylinder { radius: f64, height: f64 },
}

fn campus() -> Environment {
    let fixtures: Vec<Fixture> =
        serde_json::from_str(include_str!("../../../src/domain/alamein-colliders.json")).unwrap();
    assert_eq!(fixtures.len(), 1240, "Check the fixture version before changing V8 goldens");
    Environment {
        ground: Some(TILE),
        obstacles: fixtures
            .into_iter()
            .map(|f| {
                let (shape, quaternion) = match f.shape {
                    Shape::Box { size, yaw } => (
                        ObstacleShape::Box { half_extents: size.map(|d| d / 2.) },
                        Rotation::from_rotation_z(yaw).to_array(),
                    ),
                    Shape::Cylinder { radius, height } => {
                        (ObstacleShape::Cylinder { radius, height }, IDENTITY)
                    }
                };
                Obstacle { id: f.id, center: f.center, shape, quaternion, surface: TILE }
            })
            .collect(),
        ..Default::default()
    }
}

fn shortest(scan: &Scan) -> f64 {
    scan.ranges_m.iter().flatten().fold(f64::INFINITY, |a, &b| a.min(b))
}

#[test]
fn v8_engineering_stations() {
    // Copied from scripts/alamein/viewer/Engineering_route.csv, which the
    // desktop test workspace does not include.
    let stations = [
        ("Landing", 426.70663, 106.6101, 2.600541, 1.540),
        ("Door", 425.59231, 107.27964, 2.600541, 3.000),
        ("Reception", 418.90641, 111.29694, 3.542541, 5.836),
        ("Turn", 413.27117, 108.9081, 2.600541, 3.260),
        ("Passage", 408.64246, 111.68931, 2.192909, 2.463),
        ("Exhibits", 407.24598, 113.6367, 2.600541, 2.490),
        ("Hall", 404.33161, 115.38783, 1.029744, 2.655),
    ];
    let env = campus();
    let near = |actual: f64, value: f64, what: &str| {
        println!("P10_V8,{what},{actual:.6},expected,{value}");
        assert!((actual - value).abs() <= 0.01, "{what}: {actual} vs {value}");
    };
    for (name, x, y, yaw, range) in stations {
        let at = [x, y, 1.79];
        let sim = ready(&env, at);
        let ring = |z, yaw| still(&sim, Profile::Reference36, [x, y, z], yaw);
        near(shortest(&ring(1.79, yaw)), range, name);
        if name == "Door" {
            // Two interleaved rings, 5 degrees apart, make the 72-beam scan.
            let both = shortest(&ring(1.79, yaw)).min(shortest(&ring(1.79, yaw + TAU / 72.)));
            near(both, 0.994, "Door 72");
        }
        if name == "Hall" {
            // The wing's collision box tops out at 1.78 m, under the 1.79 m ring.
            near(shortest(&ring(1.70, yaw)), 0.895, "Hall 1.70 m");
            let scan = still(&sim, Profile::Scan16, at, yaw);
            let eye = Vector::from_array(at) + Vector::from_array(scan.mount.position_m);
            let wing = env.obstacles.iter().find(|o| o.id == "alm-Engineering_Exhibits-448").unwrap();
            let ObstacleShape::Box { half_extents } = wing.shape else { panic!("wing is a box") };
            assert!((wing.center[2] + half_extents[2] - 1.78).abs() < 1e-9);
            let to_wing = Rotation::from_array(wing.quaternion).inverse();
            let hits: Vec<f64> = (0..360)
                .flat_map(|c| (0..16).map(move |e| (c, e)))
                .filter_map(|(c, e)| {
                    let hit = direction(&scan, c, e) * beam(&scan, c, e).1?;
                    let point = eye + Rotation::from_rotation_z(yaw) * hit;
                    let local = to_wing * (point - Vector::from_array(wing.center));
                    (0..3).all(|i| local[i].abs() < half_extents[i] + 1e-6).then(|| hit.x.hypot(hit.y))
                })
                .collect();
            let closest = hits.iter().copied().fold(f64::INFINITY, f64::min);
            println!("P10_V8,Hall scan-16 wing beams,{},closest_horizontal_m,{closest:.6}", hits.len());
            assert!(hits.len() > 100 && closest < 0.9, "{} {closest}", hits.len());
        }
    }
}

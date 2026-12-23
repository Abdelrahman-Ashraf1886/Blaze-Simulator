use super::*;
use serde_json::Value;

const V1: Airflow = Airflow { profile: Profile::AlameinV1, gust_seed: None };
const V2: Airflow = Airflow { profile: Profile::AlameinV2, gust_seed: None };

/// Local wind fraction with the height layers divided out.
fn shelter(field: Airflow, point: Vector, bearing: f64) -> f64 {
    let (sin, cos) = bearing.to_radians().sin_cos();
    field.factors(point, 30.0, 0.0, Vector::new(cos, sin, 0.0)).0
}

/// Re-derives the footprints from the colliders, independently of the generator.
#[test]
fn campus_footprints_match_the_registered_colliders() {
    let load = |text: &str| serde_json::from_str::<Value>(text).unwrap();
    let register = load(include_str!("../../../../scripts/alamein/world/register.json"));
    let colliders = load(include_str!("../../../../src/domain/alamein-colliders.json"));
    let text = |v: &Value| v.as_str().unwrap().to_owned();
    let mut groups: Vec<(String, Vec<String>)> = register["buildings"].as_array().unwrap().iter()
        .filter(|b| b["id"] != "B1")
        .map(|b| (text(&b["id"]), b["zones"].as_array().unwrap().iter().map(text).collect()))
        .collect();
    groups.extend(register["areas"].as_array().unwrap().iter()
        .filter(|a| a["kind"] == "unconfirmed-structure")
        .map(|a| (text(&a["zone"]), vec![text(&a["zone"])])));
    let mut expected = Vec::new();
    for (name, zones) in groups {
        let parts: Vec<&Value> = colliders.as_array().unwrap().iter()
            .filter(|c| zones.contains(&text(&c["zone"])) && c["type"] == "box")
            .filter(|c| {
                let (size, z) = (&c["size"], c["center"][2].as_f64().unwrap());
                let [w, d, h] = [0, 1, 2].map(|i| size[i].as_f64().unwrap());
                w.min(d) >= 5.0 && h >= 4.0 && z - h / 2.0 <= 5.0
            })
            .collect();
        if !parts.is_empty() {
            expected.push((name, parts));
        }
    }
    let campus = &*CAMPUS;
    assert_eq!(campus.buildings.len(), expected.len());
    for (building, (name, parts)) in campus.buildings.iter().zip(expected) {
        assert_eq!(building.id, name);
        assert_eq!(building.parts.len(), parts.len(), "{name}");
        for (s, c) in building.parts.iter().zip(parts) {
            let n = |v: &Value| v.as_f64().unwrap();
            assert_eq!(s.floor, text(&c["id"]));
            assert_eq!(s.center_m, [n(&c["center"][0]), n(&c["center"][1])]);
            assert_eq!(s.half_extents_m, [n(&c["size"][0]) / 2.0, n(&c["size"][1]) / 2.0]);
            assert_eq!(s.yaw_rad, n(&c["yaw"]));
            assert!((s.roof_m - n(&c["center"][2]) - n(&c["size"][2]) / 2.0).abs() < 1e-6);
            let base = &FIELD.shelters[0];
            assert_eq!(
                (s.blend_m, s.inside_fraction, s.lee_fraction, s.lee_length_m),
                (base.blend_m, base.inside_fraction, base.lee_fraction, base.lee_length_m)
            );
        }
    }
}

#[test]
fn campus_buildings_shelter_only_the_v2_profile() {
    let logistics = Vector::new(376.91, 142.36, 3.0);
    let s1 = Vector::new(-78.48, -175.35, 3.0);
    for point in [s1, logistics] {
        assert!(shelter(V2, point, 31.0) < 0.2);
    }
    assert_eq!(shelter(V1, s1, 31.0), 1.0);
    // Inside Engineering the two profiles agree where no other wake reaches.
    let hall = Vector::new(404.33161, 115.38783, 3.0);
    assert_eq!(shelter(V2, hall, 180.0 + 31.0), shelter(V1, hall, 180.0 + 31.0));
}

#[test]
fn early_rejection_never_drops_a_wake() {
    let parts: Vec<_> = CAMPUS.buildings.iter().flat_map(|b| &b.parts).collect();
    let mut rng = SplitMix64(4);
    let mut unit = || (rng.next() >> 11) as f64 / (1_u64 << 53) as f64;
    let mut rejected = 0;
    for _ in 0..200_000 {
        let point = Vector::new(-200.0 + 700.0 * unit(), -350.0 + 650.0 * unit(), 30.0 * unit());
        let (sin, cos) = (std::f64::consts::TAU * unit()).sin_cos();
        for part in &parts {
            if !part.reaches(point) {
                assert_eq!(part.factor(point, Vector::new(cos, sin, 0.0)), 1.0, "{}", part.floor);
                rejected += 1;
            }
        }
    }
    assert!(rejected > 1_000_000, "{rejected}");
}

/// Stated bound: the shelter fraction changes by at most 1.5 per metre.
#[test]
fn campus_field_is_bounded_and_has_no_steps() {
    // Across LOG and Engineering, the two medicine wings, the AI block, the
    // south row S1–S3, the D blocks, and one vertical cut through a roof.
    let transects = [
        ([340.0, 165.0, 3.0], [460.0, 85.0, 3.0]),
        ([150.0, 120.0, 3.0], [280.0, 240.0, 3.0]),
        ([270.0, 190.0, 1.0], [360.0, 140.0, 1.0]),
        ([-120.0, -175.0, 3.0], [100.0, -270.0, 3.0]),
        ([30.0, -90.0, 3.0], [240.0, -50.0, 3.0]),
        ([196.8, 175.93, 0.0], [196.8, 175.93, 30.0]),
        ([200.0, 70.0, 12.0], [200.0, 260.0, 12.0]),
    ];
    let step = 0.05;
    let mut worst: f64 = 0.0;
    for (a, b) in transects {
        let [a, b] = [a, b].map(|p: [f64; 3]| Vector::new(p[0], p[1], p[2]));
        let n = ((b - a).length() / step).ceil() as usize;
        for bearing in (0..360).step_by(45) {
            let mut last = None;
            for i in 0..=n {
                let value = shelter(V2, a.lerp(b, i as f64 / n as f64), f64::from(bearing));
                assert!((0.0..=1.0).contains(&value), "{value}");
                if let Some(last) = last {
                    worst = worst.max((value - last as f64).abs() / step);
                }
                last = Some(value);
            }
        }
    }
    println!("P04_STEP,worst_per_m,{worst}");
    assert!(worst <= 1.5 && worst > 0.3, "{worst}");
}

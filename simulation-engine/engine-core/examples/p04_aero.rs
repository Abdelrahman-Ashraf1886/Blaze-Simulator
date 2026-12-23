//! P04 evidence from the engine's own functions, as CSV on stdout.
//! `grid`: local wind fraction at 3 m AGL for both profiles.
//! `curve J...`: C_T and C_P ratios of the advance-ratio table.
//! `cost`: time per shelter lookup for both profiles.

use engine_core::airflow::{Airflow, Profile};
use engine_core::rotor_aero::PropData;
use rapier3d_f64::math::Vector;
use std::{hint::black_box, time::Instant};

/// Wind bearing as `wind.fromDeg`: the engine blows toward (−cos, sin).
const BEARING_DEG: f64 = 31.0;
const HEIGHT_M: f64 = 3.0;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (sin, cos) = BEARING_DEG.to_radians().sin_cos();
    let direction = Vector::new(-cos, sin, 0.0);
    let field = |profile| Airflow { profile, gust_seed: None };
    let (v1, v2) = (field(Profile::AlameinV1), field(Profile::AlameinV2));
    // Far from every building the fraction is the height layer alone.
    let open = v1.factors(Vector::new(-2000.0, -2000.0, HEIGHT_M), HEIGHT_M, 0.0, direction).0;
    match args.first().map(String::as_str) {
        Some("grid") => {
            println!("x_m,y_m,v1,v2");
            for j in 0..=310 {
                for i in 0..=300 {
                    let (x, y) = (-150.0 + 2.0 * f64::from(i), -320.0 + 2.0 * f64::from(j));
                    let at = |f: Airflow| f.factors(Vector::new(x, y, HEIGHT_M), HEIGHT_M, 0.0, direction).0 / open;
                    println!("{x},{y},{:.5},{:.5}", at(v1), at(v2));
                }
            }
        }
        Some("curve") => {
            let data = PropData::ApcSf10x47;
            println!("J,ct,cp");
            for j in args[1..].iter().map(|a| a.parse::<f64>().expect("advance ratio")) {
                let (ct, cp) = data.coefficients(j);
                println!("{j},{ct},{cp}");
            }
        }
        Some("cost") => {
            println!("profile,lookups,ns_per_lookup");
            for (name, f) in [("alamein-v1", v1), ("alamein-v2", v2)] {
                let start = Instant::now();
                let count = 2_000_000;
                for i in 0..count {
                    // A walk over the campus, so most parts are rejected, some not.
                    let t = f64::from(i % 10_000) / 10_000.0;
                    let point = Vector::new(150.0 + 260.0 * t, 90.0 + 130.0 * t, HEIGHT_M);
                    black_box(f.factors(black_box(point), HEIGHT_M, 0.0, direction));
                }
                println!("{name},{count},{:.1}", start.elapsed().as_nanos() as f64 / f64::from(count));
            }
        }
        _ => panic!("give grid, curve J... or cost"),
    }
}

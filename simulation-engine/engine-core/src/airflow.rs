//! Opt-in, synthetic Engineering wind field. All locations use Blaze world metres.
//! Configuration is the JSON subset of YAML. No runtime I/O or per-sample RNG.
use crate::turbulence::SplitMix64;
use rapier3d_f64::math::Vector;
use serde::Deserialize;
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub enum Profile {
    #[serde(rename = "alamein-v1")]
    AlameinV1,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Airflow {
    pub profile: Profile,
    /// Omit for no additional gusts. Independent of the Dryden seed.
    #[serde(default, deserialize_with = "seed")]
    pub gust_seed: Option<u32>,
}

// Only an absent property disables gusts. Reject null just like the IPC schema.
fn seed<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<u32>, D::Error> {
    u32::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Field {
    profile: Profile,
    layers_agl_m: Vec<[f64; 2]>,
    gust_interval_s: f64,
    gust_fraction: f64,
    shelters: Vec<Shelter>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Shelter {
    floor: String,
    center_m: [f64; 2],
    half_extents_m: [f64; 2],
    yaw_rad: f64,
    roof_m: f64,
    blend_m: f64,
    inside_fraction: f64,
    lee_fraction: f64,
    lee_length_m: f64,
}

static FIELD: LazyLock<Field> = LazyLock::new(|| {
    let field: Field = serde_json::from_str(include_str!(
        "../../../documentation/alamein/wind-field.yaml"
    ))
    .expect("invalid wind-field.yaml");
    assert_eq!(field.profile, Profile::AlameinV1);
    assert!(field.gust_interval_s > 0.0 && (0.0..=1.0).contains(&field.gust_fraction));
    let layers = &field.layers_agl_m;
    assert!(!layers.is_empty() && layers.windows(2).all(|w| w[0][0] < w[1][0]));
    assert!(layers.iter().all(|k| (0.0..=1.0).contains(&k[1])));
    for s in &field.shelters {
        assert!(!s.floor.is_empty() && s.blend_m > 0.0 && s.lee_length_m > 0.0);
        assert!(s.half_extents_m.iter().all(|&v| v > 0.0));
        assert!((0.0..=1.0).contains(&s.inside_fraction) && (0.0..=1.0).contains(&s.lee_fraction));
    }
    field
});

fn smooth(x: f64) -> f64 {
    let u = x.clamp(0.0, 1.0);
    u * u * (3.0 - 2.0 * u)
}

/// Signed distance to the V8 building envelope. The sensor suite shares
/// the registered footprint even when aerodynamic shelter is disabled.
pub(crate) fn engineering_distance_m(point: Vector) -> f64 {
    let s = FIELD.shelters.iter().find(|s| s.floor == "alm-B1-346").unwrap();
    let (sin, cos) = s.yaw_rad.sin_cos();
    let [dx, dy] = [point.x - s.center_m[0], point.y - s.center_m[1]];
    let x = (cos * dx + sin * dy).abs() - s.half_extents_m[0];
    let y = (cos * dy - sin * dx).abs() - s.half_extents_m[1];
    let z = point.z - s.roof_m;
    x.max(0.).hypot(y.max(0.)).hypot(z.max(0.)) + x.max(y).max(z).min(0.)
}

impl Shelter {
    fn factor(&self, point: Vector, dir: Vector) -> f64 {
        let [cx, cy] = self.center_m;
        let [a, b] = self.half_extents_m;
        let (sin, cos) = self.yaw_rad.sin_cos();
        let local = |x: f64, y: f64| (cos * x + sin * y, -sin * x + cos * y);
        let (x, y) = local(point.x - cx, point.y - cy);
        let (dx, dy) = local(dir.x, dir.y);
        let edge = |margin| smooth(0.5 + margin / self.blend_m);
        let inside = edge(a - x.abs()) * edge(b - y.abs());
        // Project the footprint onto the along-wind and crosswind axes. The
        // wake is a smooth, finite rectangle starting at the leeward extent.
        let down = x * dx + y * dy - (a * dx.abs() + b * dy.abs());
        let across = (x * dy - y * dx).abs();
        let lee = edge(down)
            * (1.0 - smooth(down / self.lee_length_m))
            * edge(a * dy.abs() + b * dx.abs() - across);
        let reduction = inside * (1.0 - self.inside_fraction)
            + (1.0 - inside) * lee * (1.0 - self.lee_fraction);
        1.0 - edge(self.roof_m - point.z) * reduction
    }
}

impl Airflow {
    /// Multipliers for the local mean (also used for distance integration)
    /// and for the local base wind including the optional gust train.
    pub(crate) fn factors(
        self,
        point: Vector,
        agl: f64,
        time_s: f64,
        direction: Vector,
    ) -> (f64, f64) {
        let field = &*FIELD;
        let layers = &field.layers_agl_m;
        let mut exposure = layers[0][1];
        for pair in layers.windows(2) {
            let [[lo, a], [hi, b]] = [pair[0], pair[1]];
            exposure += (b - a) * smooth((agl - lo) / (hi - lo));
        }
        for shelter in &field.shelters {
            exposure *= shelter.factor(point, direction);
        }
        let Some(seed) = self.gust_seed else {
            return (exposure, exposure);
        };
        let phase = time_s / field.gust_interval_s;
        let knot = phase.floor() as u64;
        let sample = |i| {
            let bits = SplitMix64((u64::from(seed) << 32) ^ i).next() >> 11;
            bits as f64 / (1_u64 << 52) as f64 - 1.0
        };
        let a = sample(knot);
        let gust = a + (sample(knot.wrapping_add(1)) - a) * smooth(phase.fract());
        (exposure, exposure * (1.0 + field.gust_fraction * gust))
    }
}

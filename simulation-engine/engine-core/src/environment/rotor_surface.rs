//! Downward queries over fixed surfaces and movers. Available before tick 1.
//! The horizontal disc approximates a level wake, like the existing thrust law.
use super::{Object, Placed, Terrain};
use crate::ground_effect::{self, GroundEffect, InvalidInput, RotorInput};
use rapier3d_f64::{
    math::Vector,
    parry::{bounding_volume::Aabb, partitioning::Bvh, query::Ray},
    prelude::{ColliderHandle, PhysicsWorld},
};
use std::{f64::consts::TAU, sync::LazyLock};

pub(super) struct SurfaceIndex {
    tree: Bvh,
    handles: Vec<ColliderHandle>,
}

pub(super) fn index(
    world: &PhysicsWorld,
    objects: &[(ColliderHandle, Object, Option<Terrain>)],
) -> SurfaceIndex {
    // Parry 0.31 requires dense zero-based leaf indices for one or two
    // objects. Keep an explicit mapping after removing the ground collider.
    let handles: Vec<_> = objects
        .iter()
        .filter_map(|(h, kind, _)| matches!(kind, Object::Obstacle(_)).then_some(*h))
        .collect();
    let tree = Bvh::from_iter(
        Default::default(),
        handles
            .iter()
            .enumerate()
            .map(|(i, h)| (i, world.colliders[*h].compute_aabb())),
    );
    SurfaceIndex { tree, handles }
}

// Four equal-area annuli × eight sectors. Alternate phase to avoid a spoke
// along a platform edge. The hub ray is diagnostic only, with no area weight.
const N: usize = 32;
static DISC: LazyLock<[Vector; N]> = LazyLock::new(|| {
    std::array::from_fn(|i| {
        let ring = i / 8;
        let r = ((ring as f64 + 0.5) / 4.0).sqrt();
        let phase = if ring % 2 == 0 { 0.25 } else { 0.75 };
        let (s, c) = (TAU * ((i % 8) as f64 + phase) / 8.0).sin_cos();
        Vector::new(r * c, r * s, 0.0)
    })
});

#[derive(Debug, Clone, Copy)]
pub struct RotorFootprint {
    /// Vertical clearance in metres. None means open space.
    pub hub_m: Option<f64>,
    pub disc_m: [Option<f64>; N],
}

impl RotorFootprint {
    /// Integrate gain, never height. Uncovered areas contribute free-air thrust.
    pub fn effect(&self, rotor: &RotorInput) -> Result<Option<GroundEffect>, InvalidInput> {
        let mut extra = 0.0;
        let mut held = false;
        let mut any = false;
        for &hub_height_m in self.disc_m.iter().flatten() {
            let sample = ground_effect::thrust_ratio(&RotorInput {
                hub_height_m,
                ..*rotor
            })?;
            extra += sample.ratio - 1.0;
            held |= sample.below_tested_range;
            any = true;
        }
        Ok(any.then_some(GroundEffect {
            ratio: 1.0 + extra / N as f64,
            below_tested_range: held,
        }))
    }
}

impl Placed {
    /// Distances up to the underside of a fixed obstacle, within `range`, at the
    /// disc samples. Movers and open sky give `None`.
    pub(crate) fn ceiling(&self, world: &PhysicsWorld, hub: Vector, radius: f64, range: f64) -> Option<[Option<f64>; N]> {
        let index = self.rotor_surfaces.as_ref()?;
        Some(std::array::from_fn(|i| {
            let p = hub + DISC[i] * radius;
            let ray = Ray::new(p, Vector::Z);
            let mut nearest = None;
            for leaf in index.tree.intersect_aabb(&Aabb::new(p, p + Vector::Z * range)) {
                let surface = &world.colliders[index.handles[leaf as usize]];
                if let Some(hit) = surface.shape().cast_ray_and_get_normal(
                    surface.position(),
                    &ray,
                    nearest.unwrap_or(range),
                    true,
                ) {
                    if hit.time_of_impact > 0.0 && hit.normal.z <= -std::f64::consts::FRAC_1_SQRT_2 {
                        nearest = Some(hit.time_of_impact);
                    }
                }
            }
            nearest
        }))
    }

    /// Horizontal distances to steep fixed surfaces within `range`, one per
    /// `wall_direction`. Movers and open air give `None`.
    pub(crate) fn walls(&self, world: &PhysicsWorld, hub: Vector, range: f64) -> Option<[Option<f64>; crate::rotor_aero::WALL_RAYS]> {
        let index = self.rotor_surfaces.as_ref()?;
        let reach = Vector::new(range, range, 0.0);
        let near: Vec<_> = index.tree.intersect_aabb(&Aabb::new(hub - reach, hub + reach)).collect();
        Some(std::array::from_fn(|i| {
            let ray = Ray::new(hub, crate::rotor_aero::wall_direction(i));
            let mut nearest = None;
            for &leaf in &near {
                let surface = &world.colliders[index.handles[leaf as usize]];
                if let Some(hit) = surface.shape().cast_ray_and_get_normal(surface.position(), &ray, nearest.unwrap_or(range), true) {
                    if hit.time_of_impact > 0.0 && hit.normal.z.abs() < 0.5 {
                        nearest = Some(hit.time_of_impact);
                    }
                }
            }
            nearest
        }))
    }

    pub(crate) fn footprint(
        &self,
        world: &PhysicsWorld,
        hub: Vector,
        radius: f64,
    ) -> Option<RotorFootprint> {
        let index = self.rotor_surfaces.as_ref()?;
        let clearance = |p: Vector| {
            let mut nearest = self
                .height_with_movers(world, p.x, p.y, p.z)
                .map(|z| p.z - z);
            let range = nearest.unwrap_or(f64::MAX);
            let ray = Ray::new(p, -Vector::Z);
            let bounds = Aabb::new(
                Vector::new(p.x, p.y, nearest.map_or(f64::MIN, |_| p.z - range)),
                p,
            );
            for leaf in index.tree.intersect_aabb(&bounds) {
                let surface = &world.colliders[index.handles[leaf as usize]];
                if let Some(hit) = surface.shape().cast_ray_and_get_normal(
                    surface.position(),
                    &ray,
                    nearest.unwrap_or(range),
                    true,
                ) {
                    // Exclude inside hits, vertical faces and steep walls.
                    if hit.time_of_impact > 0.0 && hit.normal.z >= std::f64::consts::FRAC_1_SQRT_2 {
                        nearest = Some(hit.time_of_impact);
                    }
                }
            }
            nearest
        };
        Some(RotorFootprint {
            hub_m: clearance(hub),
            disc_m: std::array::from_fn(|i| clearance(hub + DISC[i] * radius)),
        })
    }
}

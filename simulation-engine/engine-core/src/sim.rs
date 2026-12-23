//! Deterministic fixed-step rigid-body simulation of one vehicle (ADR 0005).
//!
//! rapier integrates the motion and (from 4.4) resolves contacts. Every force
//! and torque other than gravity comes from our code through [`BodyInput`].
//!
//! - Fixed step: `dt` (default 1 ms) never varies during a run, so a run is
//!   a pure function of the vehicle, the config and the input sequence.
//! - Gravity: (0, 0, −g) in the world frame, g = 9.80665 m/s², the standard
//!   acceleration of gravity (3rd CGPM, 1901; ISO 80000-3:2019, item 3-9.2).
//! - Inputs are body-frame and held constant over a step (zero-order hold):
//!   the force acts at the CoM and is rotated to the world frame with the
//!   attitude at the start of the step, F_w = R·F_b, τ_w = R·τ_b.
//! - Gyroscopic torque −ω×(Iω): rapier applies it itself (enabled by default
//!   for every dynamic body). The spike `spikes::gyroscopic_term_*` checks this
//!   against conservation of angular momentum, so we do not add it again.
//! - rapier integrates with symplectic (semi-implicit) Euler:
//!   v ← v + a·dt, then x ← x + v·dt. The analytical tests below state the
//!   resulting error bounds.

use crate::environment::{BodyStep, ContactEvent, ContactImpulse, Environment, MoverState, Placed, StrikeContacts};
use crate::math::STANDARD_GRAVITY;
use crate::vehicle::{arr, inertia_matrix, recompute_totals, vec, MassTotals, PartBody, Vehicle};
use rapier3d_f64::math::{Matrix, Vector};
use rapier3d_f64::parry::query::RayIntersection;
use rapier3d_f64::prelude::{ColliderHandle, Group, InteractionGroups, InteractionTestMode, PhysicsWorld, QueryFilter, Ray, RigidBodyBuilder, RigidBodyHandle};
use serde::Serialize;

/// Default fixed step, s (plan: rapier at 1 ms, controller at 1 kHz).
pub const DEFAULT_DT_S: f64 = 1e-3;

/// Contact solver: penetration rapier leaves uncorrected, m. rapier's default
/// is 5 mm (`normalized_allowed_linear_error` 0.005 × `length_unit` 1), the
/// scale of a game object; a drone's skids are a few mm, so 0.1 mm is used.
/// A numerical tolerance of the solver, not a physical value; the drop test
/// states the resting error it gives.
pub const ALLOWED_LINEAR_ERROR_M: f64 = 1e-4;

/// A vehicle may start touching the ground or an obstacle, but not inside it
/// by more than this (m): rapier would push it out violently.
pub const START_PENETRATION_TOLERANCE_M: f64 = 1e-9;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SimConfig {
    pub dt_s: f64,
    pub gravity_mps2: f64,
}

impl Default for SimConfig {
    fn default() -> Self {
        Self { dt_s: DEFAULT_DT_S, gravity_mps2: STANDARD_GRAVITY }
    }
}

/// External loads for one step, in body axes.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct BodyInput {
    /// Force through the CoM, N.
    pub force_body_n: Vector,
    /// Torque about the CoM, N·m.
    pub torque_body_nm: Vector,
}

impl BodyInput {
    /// Accumulate a force and its moment once, in body axes. The lever arm
    /// points from the current mass centre to the point of application (m).
    pub fn add_force_at_offset(&mut self, force_n: Vector, offset_from_com_m: Vector) {
        self.force_body_n += force_n;
        self.torque_body_nm += offset_from_com_m.cross(force_n);
    }
}

/// At most this many parts come off the vehicle in one flight (collision-damage plan, global constraints).
pub const MAX_DETACHED_BODIES: usize = 16;

/// Pose of a part that came off, for drawing it. The pose is of the body frame the part was
/// built in, so the part's mesh is placed exactly as on the vehicle (`position_m` is the origin).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetachedPose {
    pub part_id: String,
    pub position_m: [f64; 3],
    /// Body → world, x y z w.
    pub quaternion: [f64; 4],
}

/// Snapshot of the vehicle's motion, world frame unless stated.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimState {
    pub steps: u64,
    /// steps × dt (a product, not a running sum).
    pub time_s: f64,
    /// Body origin (frame centre), m.
    pub position_m: [f64; 3],
    /// Attitude, body → world, x y z w.
    pub quaternion: [f64; 4],
    pub com_m: [f64; 3],
    /// Velocity of the CoM, m/s.
    pub linear_velocity_mps: [f64; 3],
    pub angular_velocity_radps: [f64; 3],
    pub angular_velocity_body_radps: [f64; 3],
}

pub struct Simulation {
    world: PhysicsWorld,
    body: RigidBodyHandle,
    /// Inertia about the CoM in body axes (our recomputation).
    inertia_body: Matrix,
    config: SimConfig,
    steps: u64,
    /// Ground, obstacles and the contact log; None for free space (`Simulation::new`).
    env: Option<Placed>,
    /// Part definitions, for the mass properties of what stays on the vehicle.
    parts: Vec<PartBody>,
    attached: Vec<bool>,
    /// Mass, CoM and inertia of the parts still attached (body axes).
    totals: MassTotals,
    /// Parts that came off, in order, with their bodies.
    detached: Vec<(usize, RigidBodyHandle)>,
    detach_refused: u64,
}

impl Simulation {
    /// Starts from rest at the world origin with identity attitude.
    /// Fails if `dt` or `g` is not a finite positive / non-negative number.
    pub fn new(vehicle: &Vehicle, config: SimConfig) -> Result<Simulation, String> {
        if !(config.dt_s.is_finite() && config.dt_s > 0.0) {
            return Err(format!("dt must be a positive number of seconds (got {})", config.dt_s));
        }
        if !(config.gravity_mps2.is_finite() && config.gravity_mps2 >= 0.0) {
            return Err(format!("gravity must be finite and not negative (got {})", config.gravity_mps2));
        }
        let mut world = PhysicsWorld::new();
        world.gravity = Vector::new(0.0, 0.0, -config.gravity_mps2);
        world.integration_parameters.dt = config.dt_s;
        let body = vehicle.build_body(&mut world.bodies, &mut world.colliders);
        Ok(Simulation {
            world,
            body,
            inertia_body: inertia_matrix(vehicle.totals.inertia),
            config,
            steps: 0,
            env: None,
            parts: vehicle.definition.parts.clone(),
            attached: vec![true; vehicle.definition.parts.len()],
            totals: vehicle.totals,
            detached: Vec::new(),
            detach_refused: 0,
        })
    }

    /// Starts from rest with identity attitude and the body origin at
    /// `start_m` (world frame), in `env` (ground plane or terrain, and
    /// obstacles). Fails if a part starts inside the environment, naming it.
    pub fn with_environment(vehicle: &Vehicle, config: SimConfig, env: &Environment, start_m: [f64; 3]) -> Result<Simulation, String> {
        Self::with_start_clearance(vehicle, config, env, start_m, None)
    }

    /// With a clearance, use the given XY and derive the start Z from the ground.
    pub fn with_start_clearance(
        vehicle: &Vehicle,
        config: SimConfig,
        env: &Environment,
        mut start_m: [f64; 3],
        clearance_m: Option<f64>,
    ) -> Result<Simulation, String> {
        if let Some(clearance) = clearance_m {
            if !clearance.is_finite() || clearance < 0.0 {
                return Err("startClearanceM must be finite and non-negative".into());
            }
            start_m[2] = 0.0;
        }
        if !start_m.iter().all(|x| x.is_finite()) {
            return Err("the start position must be finite".into());
        }
        if env.ground.is_some() && env.terrain.is_some() {
            return Err("environment.terrain cannot be supplied with a ground plane".into());
        }
        let mut sim = Simulation::new(vehicle, config)?;
        sim.world.integration_parameters.normalized_allowed_linear_error = ALLOWED_LINEAR_ERROR_M;
        // Contact distances must be current every step for the contact log (environment.rs).
        sim.world.integration_parameters.contact_recycling = false;
        // P02 contact sweep. These are Rapier integration substeps, separate
        // from restitution passes. Keep the public clock, command hold and
        // sensor schedules unchanged. Additional iterations can destabilize
        // an oblique landing, so only use the two measured presets.
        if sim.config.dt_s == 1.0 / 250.0 {
            sim.world.integration_parameters.num_solver_iterations = 8;
        } else if sim.config.dt_s == 1.0 / 2000.0 {
            sim.world.integration_parameters.num_solver_iterations = 6;
        }
        let rb = &mut sim.world.bodies[sim.body];
        rb.set_translation(Vector::new(start_m[0], start_m[1], start_m[2]), true);
        let ids = vehicle.definition.parts.iter().map(|p| p.part_id.clone()).collect();
        let placed = Placed::insert(env, &mut sim.world, sim.body, ids);
        // Colliders follow their body only after a step; place them now for the start check.
        sim.world.bodies.propagate_modified_body_positions_to_colliders(&mut sim.world.colliders);
        if let Some(clearance) = clearance_m {
            start_m[2] = placed.ground_start_z(&sim.world, sim.body)? + clearance;
            if !start_m[2].is_finite() {
                return Err("startClearanceM yields a non-finite start height".into());
            }
            sim.world.bodies[sim.body].set_translation(Vector::from_array(start_m), true);
            sim.world.bodies.propagate_modified_body_positions_to_colliders(&mut sim.world.colliders);
            if clearance == 0.0 && !placed.initial_ground_contact(&sim.world, sim.body) {
                return Err("startClearanceM could not place the vehicle within the ground contact tolerance".into());
            }
        }
        let inside = placed.initial_penetrations(&sim.world, sim.body, env.terrain.as_ref(), START_PENETRATION_TOLERANCE_M);
        if !inside.is_empty() {
            let list: Vec<String> =
                inside.iter().map(|(p, o, d)| format!("{p} is {:.3} mm inside the {}", d * 1000.0, o.replace(':', " "))).collect();
            return Err(format!("the vehicle starts inside the environment: {}; raise the start position", list.join("; ")));
        }
        sim.env = Some(placed);
        Ok(sim)
    }

    /// Ground plane or terrain height at world (x, y), in metres. Excludes obstacles.
    pub fn height_below(&self, x_m: f64, y_m: f64) -> Option<f64> {
        self.env.as_ref().and_then(|env| env.height_below(x_m, y_m))
    }

    /// Highest ground, terrain or mover top at or below this world point, in metres.
    /// A point under the ground with nothing below it still gets the ground height.
    pub fn support_height_below(&self, x_m: f64, y_m: f64, z_m: f64) -> Option<f64> {
        let env = self.env.as_ref()?;
        env.height_with_movers(&self.world, x_m, y_m, z_m).or_else(|| env.height_below(x_m, y_m))
    }

    fn step_ms(&self, step: u64) -> f64 {
        step as f64 * (self.config.dt_s * 1000.)
    }

    /// Evaluation only. Scene order, world axes, current physics step.
    pub fn mover_states(&self) -> impl Iterator<Item = MoverState<'_>> {
        let ms = self.step_ms(self.steps);
        self.env.iter().flat_map(|env| &env.movers).map(move |m| m.mover.sample(ms))
    }

    pub(crate) fn on_moving_obstacle(&self) -> bool {
        self.env.as_ref().is_some_and(|env| env.moving_contact(&self.world))
    }

    pub fn airflow(&self) -> Option<crate::airflow::Airflow> {
        self.env.as_ref()?.airflow
    }

    /// Opt-in rotor aerodynamics of this world, if any.
    pub fn rotor_aero(&self) -> Option<crate::rotor_aero::RotorAero> {
        self.env.as_ref()?.rotor_aero
    }

    /// Horizontal wall distances from a hub, up to `range_m` (see `rotor_aero`).
    pub(crate) fn rotor_walls(&self, hub: Vector, range_m: f64) -> Option<[Option<f64>; crate::rotor_aero::WALL_RAYS]> {
        if !hub.is_finite() { return None; }
        self.env.as_ref()?.walls(&self.world, hub, range_m)
    }

    /// Ceiling distances over a rotor disc, up to `range_m` (see `rotor_aero`).
    pub(crate) fn rotor_ceiling(&self, hub: Vector, radius_m: f64, range_m: f64) -> Option<[Option<f64>; 32]> {
        if !hub.is_finite() { return None; }
        self.env.as_ref()?.ceiling(&self.world, hub, radius_m, range_m)
    }

    /// Available in a world with local airflow enabled. Excludes all vehicle
    /// parts, including detached debris. Terrain queries remain independent.
    pub fn rotor_footprint(&self, hub: Vector, radius_m: f64) -> Option<crate::environment::RotorFootprint> {
        if !hub.is_finite() || !radius_m.is_finite() || radius_m <= 0.0 { return None; }
        self.env.as_ref()?.footprint(&self.world, hub, radius_m)
    }

    pub(crate) fn initial_ground_contact(&self) -> bool {
        self.env.as_ref().is_some_and(|env| env.initial_ground_contact(&self.world, self.body))
    }

    /// Contacts with the environment so far (open ones have no end), and how
    /// many were dropped beyond `MAX_CONTACT_EVENTS`.
    pub fn contacts(&self) -> (Vec<ContactEvent>, u64) {
        self.env.as_ref().map_or((Vec::new(), 0), Placed::events)
    }

    pub fn touching_ground(&self) -> bool {
        self.env.as_ref().is_some_and(Placed::touching_ground)
    }

    pub(crate) fn apply_body_angular_impulse(&mut self, impulse_body_nms: Vector) {
        let rb = &mut self.world.bodies[self.body];
        rb.apply_torque_impulse(*rb.rotation() * impulse_body_nms, true);
    }

    /// Opt in to Rapier's continuous collision detection for the vehicle.
    /// This covers the colliders still attached to the rigid body. Detached
    /// debris and the discrete blade phase model have their own behaviour.
    pub fn enable_ccd(&mut self) {
        self.world.bodies[self.body].enable_ccd(true);
    }

    pub fn config(&self) -> SimConfig {
        self.config
    }

    /// Mass, CoM and inertia (about the CoM, body axes) of the parts still on the vehicle.
    pub fn totals(&self) -> MassTotals {
        self.totals
    }

    /// Detach requests refused because 16 parts had already come off.
    pub fn detach_refused(&self) -> u64 {
        self.detach_refused
    }

    /// Parts that came off, in order.
    pub fn detached_parts(&self) -> Vec<usize> {
        self.detached.iter().map(|(i, _)| *i).collect()
    }

    pub fn detached_count(&self) -> usize {
        self.detached.len()
    }

    /// Poses of the parts that came off, in the order they came off; empty when none did.
    pub fn detached_poses(&self) -> Vec<DetachedPose> {
        self.detached
            .iter()
            .map(|&(index, handle)| {
                let rb = &self.world.bodies[handle];
                let q = *rb.rotation();
                DetachedPose { part_id: self.parts[index].part_id.clone(), position_m: arr(rb.translation()), quaternion: [q.x, q.y, q.z, q.w] }
            })
            .collect()
    }

    /// The rigid body a detached part now lives on.
    pub fn detached_body(&self, part_index: usize) -> Option<RigidBodyHandle> {
        self.detached.iter().find(|(i, _)| *i == part_index).map(|(_, h)| *h)
    }

    /// Moves a part's collider to a new dynamic body with the part's own mass properties.
    /// Rigid motion is kept: the part gets the velocity of its CoM, v + ω × (p − c), and the
    /// vehicle's ω; the vehicle keeps ω and gets the velocity of its new CoM, v + ω × (c′ − c).
    /// Since m c′ + m_p p = M c, this conserves linear momentum, and by the parallel-axis
    /// theorem (Goldstein, 3rd ed., §5.3) the angular momentum about any point.
    /// The vehicle's mass, CoM and inertia are recomputed from the parts left.
    /// Returns None for an unknown or already detached part, for the last part on the
    /// vehicle, and, counted in `detach_refused`, once 16 parts are off.
    /// The part no longer collides with the vehicle or other detached parts (they overlap in
    /// the model), only with the environment.
    pub fn detach(&mut self, part_index: usize) -> Option<RigidBodyHandle> {
        if !self.attached.get(part_index).copied().unwrap_or(false) || self.attached.iter().filter(|a| **a).count() < 2 {
            return None;
        }
        if self.detached.len() >= MAX_DETACHED_BODIES {
            self.detach_refused += 1;
            return None;
        }
        let user_data = part_index as u128;
        let collider = *self.world.bodies[self.body].colliders().iter().find(|&&h| self.world.colliders[h].user_data == user_data)?;
        let (pose, rotation, origin, c_old, v_old, w) = {
            let rb = &self.world.bodies[self.body];
            (*rb.position(), *rb.rotation(), rb.translation(), rb.center_of_mass(), rb.linvel(), rb.angvel())
        };
        // Vehicle and parts that came off interact only with the environment.
        let vehicle_group = Group::GROUP_1;
        let part_group = Group::GROUP_2;
        if self.detached.is_empty() {
            let groups = InteractionGroups::new(vehicle_group, Group::ALL & !part_group, InteractionTestMode::And);
            for h in self.world.bodies[self.body].colliders().to_vec() {
                self.world.colliders[h].set_collision_groups(groups);
            }
        }
        self.world.colliders[collider]
            .set_collision_groups(InteractionGroups::new(part_group, Group::ALL & !(vehicle_group | part_group), InteractionTestMode::And));
        let p_world = origin + rotation * vec(self.parts[part_index].com);
        let handle = self.world.bodies.insert(RigidBodyBuilder::dynamic().can_sleep(false).pose(pose).build());
        self.world.colliders.set_parent(collider, Some(handle), &mut self.world.bodies);
        self.attached[part_index] = false;
        let remaining: Vec<PartBody> = self.parts.iter().zip(&self.attached).filter(|(_, a)| **a).map(|(p, _)| p.clone()).collect();
        self.totals = recompute_totals(&remaining);
        self.inertia_body = inertia_matrix(self.totals.inertia);
        let world = &mut self.world;
        world.bodies[handle].recompute_mass_properties_from_colliders(&world.colliders);
        world.bodies[self.body].recompute_mass_properties_from_colliders(&world.colliders);
        let c_new = world.bodies[self.body].center_of_mass();
        world.bodies[handle].set_linvel(v_old + w.cross(p_world - c_old), true);
        world.bodies[handle].set_angvel(w, true);
        world.bodies[self.body].set_linvel(v_old + w.cross(c_new - c_old), true);
        self.detached.push((part_index, handle));
        Some(handle)
    }

    /// Advances one fixed step with `input` held constant over it.
    pub fn step(&mut self, input: &BodyInput) {
        self.step_recording(input, None, None);
    }

    /// Advance one step and replace `rows` with its solved normal impulses.
    /// The caller owns history and may reuse the buffer. Ordinary [`Self::step`]
    /// does not allocate this trace. Read [`Self::state`] after the call for
    /// the interval end tick, including steps with no impulses.
    pub fn step_with_contact_impulses(&mut self, input: &BodyInput, rows: &mut Vec<ContactImpulse>) {
        rows.clear();
        self.step_recording(input, None, Some(rows));
    }

    pub(crate) fn step_with_strikes(&mut self, input: &BodyInput, strikes: Option<&mut StrikeContacts>) {
        self.step_recording(input, strikes, None);
    }

    fn step_recording(
        &mut self,
        input: &BodyInput,
        strikes: Option<&mut StrikeContacts>,
        impulses: Option<&mut Vec<ContactImpulse>>,
    ) {
        let before = self.env.is_some().then(|| {
            let ke = self.kinetic_energy();
            let rb = &self.world.bodies[self.body];
            (rb.center_of_mass(), rb.linvel(), rb.angvel(), ke)
        });
        let rb = &mut self.world.bodies[self.body];
        let r = *rb.rotation();
        rb.reset_forces(false);
        rb.reset_torques(false);
        rb.add_force(r * input.force_body_n, true);
        rb.add_torque(r * input.torque_body_nm, true);
        if let Some(env) = &self.env {
            let ms = self.step_ms(self.steps + 1);
            for m in &env.movers {
                self.world.bodies[m.body].set_next_kinematic_position(m.mover.sample(ms).pose());
            }
        }
        self.world.step();
        self.steps += 1;
        if let Some((com_m, linear_velocity_mps, angular_velocity_radps, kinetic_energy_before_j)) = before {
            let kinetic_energy_after_j = self.kinetic_energy();
            if let Some(env) = &mut self.env {
                env.record_step(
                    &self.world,
                    self.body,
                    BodyStep {
                        com_m,
                        linear_velocity_mps,
                        angular_velocity_radps,
                        kinetic_energy_before_j,
                        kinetic_energy_after_j,
                    },
                    (self.steps - 1) as f64 * self.config.dt_s,
                    strikes,
                    impulses,
                );
            }
        }
    }

    pub fn state(&self) -> SimState {
        let rb = &self.world.bodies[self.body];
        let q = *rb.rotation();
        let w = rb.angvel();
        SimState {
            steps: self.steps,
            time_s: self.steps as f64 * self.config.dt_s,
            position_m: arr(rb.translation()),
            quaternion: [q.x, q.y, q.z, q.w],
            com_m: arr(rb.center_of_mass()),
            linear_velocity_mps: arr(rb.linvel()),
            angular_velocity_radps: arr(w),
            angular_velocity_body_radps: arr(q.inverse() * w),
        }
    }

    // Rapier indexes the start of the step. Query each kinematic shape once at
    // the requested instant, including columns between two physics ticks.
    fn timed_ray(&self, ray: &Ray, max: f64, filter: QueryFilter, ms: f64) -> Option<(ColliderHandle, RayIntersection)> {
        let mut best = self.world.cast_ray_and_get_normal(ray, max, true, filter);
        let Some(env) = &self.env else { return best };
        if env.movers.is_empty() { return best; }
        if self.steps == 0 {
            // The broad phase is empty until the first physics step.
            for (h, c) in self.world.colliders.iter() {
                if filter.test(&self.world.bodies, h, c) {
                    let limit = best.as_ref().map_or(max, |(_, hit)| hit.time_of_impact);
                    if let Some(hit) = c.shape().cast_ray_and_get_normal(c.position(), ray, limit, true) {
                        best = Some((h, hit));
                    }
                }
            }
        }
        for m in &env.movers {
            let c = &self.world.colliders[m.collider];
            let pose = m.mover.sample(ms).pose() * *c.position_wrt_parent().unwrap();
            let limit = best.as_ref().map_or(max, |(_, hit)| hit.time_of_impact);
            if let Some(hit) = c.shape().cast_ray_and_get_normal(&pose, ray, limit, true) {
                best = Some((m.collider, hit));
            }
        }
        best
    }

    fn range_at(&self, ray: &Ray, max: f64, ms: f64) -> Option<(ColliderHandle, f64)> {
        if self.env.as_ref().is_none_or(|env| env.movers.is_empty()) {
            return self.world.cast_ray(ray, max, true, QueryFilter::default().exclude_rigid_body(self.body));
        }
        let filter = QueryFilter::exclude_kinematic().exclude_rigid_body(self.body);
        self.timed_ray(ray, max, filter, ms).map(|(h, hit)| (h, hit.time_of_impact))
    }

    /// Ideal range from the vehicle origin along a body-frame unit direction.
    /// Intersects authoritative world colliders and excludes the vehicle itself.
    pub fn external_range_m(&self, direction_body: [f64; 3], max_range_m: f64) -> Option<f64> {
        let body = &self.world.bodies[self.body];
        let [x, y, z] = direction_body;
        let ray = Ray::new(body.translation(), body.rotation() * Vector::new(x, y, z));
        self.range_at(&ray, max_range_m, self.step_ms(self.steps))
            .map(|(_, distance)| distance)
    }

    /// First fixed or kinematic surface along a mounted beam. Explicit material tags
    /// suppress a return at that surface, including anything behind it.
    pub(crate) fn mounted_range_m(
        &self, mount: Vector, direction: Vector, max_m: f64, min_cosine: f64,
    ) -> Option<f64> {
        let body = &self.world.bodies[self.body];
        let ray = Ray::new(body.translation() + body.rotation() * mount, body.rotation() * direction);
        let (handle, hit) = self.timed_ray(&ray, max_m, QueryFilter::only_fixed(), self.step_ms(self.steps))?;
        if let Some(id) = self.env.as_ref()?.obstacle_id(handle) {
            if id.starts_with("glass:") || id.starts_with("mesh:") {
                return None;
            }
        }
        (-hit.normal.dot(ray.dir) >= min_cosine).then_some(hit.time_of_impact)
    }

    /// First surface along a world ray, other than the vehicle itself, and
    /// whether it returns a beam (`glass:` and `mesh:` obstacles do not).
    pub(crate) fn surface_along(&self, origin: Vector, direction: Vector, max_m: f64, time_us: u64) -> Option<(f64, bool)> {
        let (handle, distance) = self.range_at(&Ray::new(origin, direction), max_m, time_us as f64 / 1000.)?;
        let id = self.env.as_ref().and_then(|env| env.obstacle_id(handle));
        Some((distance, !id.is_some_and(|id| id.starts_with("glass:") || id.starts_with("mesh:"))))
    }

    /// Angular momentum about the CoM in the world frame:
    /// L = R I_b Rᵀ ω, with I_b our inertia about the CoM in body axes.
    pub fn angular_momentum_world(&self) -> Vector {
        let rb = &self.world.bodies[self.body];
        let r = Matrix::from_quat(*rb.rotation());
        r * self.inertia_body * r.transpose() * rb.angvel()
    }

    /// Rotational kinetic energy ½ ωᵀ I ω, J.
    pub fn rotational_energy(&self) -> f64 {
        let rb = &self.world.bodies[self.body];
        let wb = rb.rotation().inverse() * rb.angvel();
        0.5 * wb.dot(self.inertia_body * wb)
    }

    /// Total kinetic energy ½ m |v|² + ½ ωᵀ I ω, J (König's theorem about the CoM;
    /// Goldstein, *Classical Mechanics*, 3rd ed., §5.1).
    pub fn kinetic_energy(&self) -> f64 {
        let rb = &self.world.bodies[self.body];
        0.5 * rb.mass() * rb.linvel().length_squared() + self.rotational_energy()
    }

    /// State hash: 64-bit FNV-1a over the step count and the exact bit
    /// patterns (`f64::to_bits`, little endian) of position, attitude
    /// quaternion, linear and angular velocity. Equal hashes mean
    /// bit-identical states (up to 64-bit collisions); any change of any bit
    /// changes the hash with overwhelming probability.
    pub fn state_hash(&self) -> u64 {
        self.state_hash_with(&[])
    }

    /// `state_hash` with further 64-bit words (e.g. rotor speeds, `flight.rs`)
    /// written after the body state; no extra words gives `state_hash`.
    pub fn state_hash_with(&self, extra: &[u64]) -> u64 {
        let rb = &self.world.bodies[self.body];
        let q = rb.rotation();
        let (p, v, w) = (rb.translation(), rb.linvel(), rb.angvel());
        let values = [p.x, p.y, p.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z, w.x, w.y, w.z];
        let mut h = Fnv1a::new();
        h.write(&self.steps.to_le_bytes());
        for x in values {
            h.write(&x.to_bits().to_le_bytes());
        }
        for w in extra {
            h.write(&w.to_le_bytes());
        }
        h.finish()
    }

    #[cfg(test)]
    pub(crate) fn vehicle_body(&self) -> RigidBodyHandle {
        self.body
    }

    /// Linear momentum and angular momentum about the world origin of the vehicle and every part
    /// that came off: Σ m v and Σ (m c × v + R I Rᵀ ω).
    #[cfg(test)]
    pub(crate) fn momentum(&self) -> (Vector, Vector) {
        let (mut p, mut l) = (Vector::ZERO, Vector::ZERO);
        for h in std::iter::once(self.body).chain(self.detached.iter().map(|(_, h)| *h)) {
            let rb = &self.world.bodies[h];
            let (m, c, v, w) = (rb.mass(), rb.center_of_mass(), rb.linvel(), rb.angvel());
            let r = Matrix::from_quat(*rb.rotation());
            let inertia = r * rb.mass_properties().local_mprops.reconstruct_inertia_matrix() * r.transpose();
            p += m * v;
            l += m * c.cross(v) + inertia * w;
        }
        (p, l)
    }

    #[cfg(test)]
    pub(crate) fn set_velocity(&mut self, linear_world: Vector, angular_body: Vector) {
        let rb = &mut self.world.bodies[self.body];
        let r = *rb.rotation();
        rb.set_linvel(linear_world, true);
        rb.set_angvel(r * angular_body, true);
    }

    /// The rapier world, for measurements in tests.
    #[cfg(test)]
    pub(crate) fn world_mut(&mut self) -> &mut PhysicsWorld {
        &mut self.world
    }

    #[cfg(test)]
    pub(crate) fn enable_rapier_gyroscopic_term(&mut self, enabled: bool) {
        self.world.bodies[self.body].enable_gyroscopic_forces(enabled);
    }
}

/// Formats a state hash as 16 lower-case hex digits.
pub fn hash_hex(h: u64) -> String {
    format!("{h:016x}")
}

/// 64-bit FNV-1a (Fowler–Noll–Vo), offset basis 0xcbf29ce484222325,
/// prime 0x100000001b3. Not cryptographic; used only to compare states.
struct Fnv1a(u64);

impl Fnv1a {
    fn new() -> Self {
        Fnv1a(0xcbf2_9ce4_8422_2325)
    }
    fn write(&mut self, bytes: &[u8]) {
        for b in bytes {
            self.0 ^= u64::from(*b);
            self.0 = self.0.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    fn finish(&self) -> u64 {
        self.0
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[test]
fn placed_height_matches_the_environment_query() {
    use crate::vehicle::fixtures::{box_part, with_totals};
    use serde_json::json;

    let v = Vehicle::from_definition(with_totals(vec![
        box_part("body", 1.0, [0.0; 3], [1.0, 1.0, 1.0, 0.0, 0.0, 0.0]),
    ])).unwrap();
    let config = SimConfig::default();
    assert_eq!(Simulation::new(&v, config).unwrap().height_below(12.0, 22.0), None);
    // Grid and queries from environment/tests.rs:243-256.
    let terrain = json!({
        "rows": 2, "columns": 2, "cellSizeM": 2.0, "cornerM": [10.0, 20.0],
        "heightsM": [2.0, 8.0, 0.0, 4.0], "friction": 0.5, "restitution": 0
    });
    // The table from environment/tests.rs:196-202, moved underneath the centre query.
    let table = json!({
        "id": "table", "center": [12, 22, 0.05], "halfExtents": [0.3, 0.3, 0.05],
        "quaternion": [0, 0, 0, 1], "friction": 0.6, "restitution": 0
    });
    for definition in [
        json!({"terrain": terrain, "obstacles": []}),
        json!({"ground": {"friction": 0.5, "restitution": 0}, "obstacles": [table]}),
        json!({"ground": null, "obstacles": [table]}),
    ] {
        let env = Environment::from_json(&definition).unwrap();
        let sim = Simulation::with_environment(&v, config, &env, [12.0, 22.0, 10.0]).unwrap();
        for (x, y) in [(11.0, 21.0), (12.0, 22.0), (13.0, 23.0), (10.0, 20.0), (f64::NAN, 21.0)] {
            assert_eq!(sim.height_below(x, y), env.height_below(x, y));
        }
    }
}

use engine_core::{
    environment::Environment, math::STANDARD_GRAVITY as G,
    sim::{BodyInput, SimConfig, SimState, Simulation}, vehicle::Vehicle,
};
use rapier3d_f64::math::{Rotation, Vector};
use std::f64::consts::PI;

fn ease(u: f64) -> f64 { 0.5 * (1. - (PI * u.clamp(0., 1.)).cos()) }

fn reference(t: f64) -> (Vector, Vector, Vector) {
    // px4_square.reference, converted from NED to ENU.
    let points = [Vector::ZERO, [0., 0., 3.].into(), [0., 10., 3.].into(),
        [10., 10., 3.].into(), [10., 0., 3.].into(), [0., 0., 3.].into()];
    for (i, start) in [0., 28., 45., 62., 79.].into_iter().enumerate() {
        let duration = if i == 0 { 8. } else { 12. };
        if t < start + duration {
            let u = (t - start) / duration;
            let d = points[i+1] - points[i];
            let w = PI / duration;
            let (_, vel, accel) = if u < 0. { (0., 0., 0.) }
                else { (u, 0.5*w*(PI*u).sin(), 0.5*w*w*(PI*u).cos()) };
            return (points[i] + d * ease(u), d * vel, d * accel);
        }
    }
    (points[5], Vector::ZERO, Vector::ZERO)
}

pub struct Route {
    pub states: Vec<SimState>,
    pub current_a: Vec<f64>,
    pub peak_tracking_m: f64,
}

impl Route {
    pub fn fly(hover_ms: u64, route_ms: u64, tail_ms: u64) -> Self {
        let rig: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../scripts/release/fixtures/self-check.json"
        )).unwrap();
        let vehicle = Vehicle::from_json(rig["vehicleLoad"]["vehicle"].clone()).unwrap();
        let origin = Vector::new(-150., 100., 0.4);
        let mut sim = Simulation::with_environment(&vehicle, SimConfig::default(), &Environment::default(), origin.to_array()).unwrap();
        let mut route = Self { states: vec![sim.state()], current_a: vec![3.], peak_tracking_m: 0. };
        let mut desired_yaw;
        let mass = sim.totals().mass_kg;
        for ms in 1..=hover_ms+route_ms+tail_ms+80 {
            let t = (ms as f64 - hover_ms as f64) * 0.001;
            let state = sim.state();
            let (p, v, a) = reference(t);
            let p_error = origin + p - Vector::from_array(state.com_m);
            route.peak_tracking_m = route.peak_tracking_m.max(p_error.length());
            let thrust = G * Vector::Z + a + 2.5 * p_error + 3.0 * (v - Vector::from_array(state.linear_velocity_mps));
            desired_yaw = 0.5 * PI * ease(t / 6.);
            for start in [40., 57., 74.] { desired_yaw -= 0.5 * PI * ease((t - start) / 5.); }
            let q = Rotation::from_array(state.quaternion);
            let qd = Rotation::from_rotation_arc(Vector::Z, thrust.normalize()) * Rotation::from_rotation_z(desired_yaw);
            let mut error = q.inverse() * qd;
            if error.w < 0. { error = -error; }
            let torque = 1.2 * error.to_scaled_axis() - 0.22 * Vector::from_array(state.angular_velocity_body_radps);
            let force = thrust.dot(q * Vector::Z) * mass;
            sim.step(&BodyInput { force_body_n: force * Vector::Z, torque_body_nm: torque });
            route.states.push(sim.state());
            route.current_a.push(3. * force / (mass * G));
        }
        route
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn square_timing_and_axes_match_reference() {
        for (t, position) in [
            (0., [0.,0.,0.]), (8., [0.,0.,3.]), (28., [0.,0.,3.]), (34., [0.,5.,3.]),
            (45., [0.,10.,3.]), (62., [10.,10.,3.]), (79., [10.,0.,3.]), (96., [0.,0.,3.]),
        ] {
            assert!((reference(t).0 - Vector::from_array(position)).length() < 1e-12);
        }
    }
}

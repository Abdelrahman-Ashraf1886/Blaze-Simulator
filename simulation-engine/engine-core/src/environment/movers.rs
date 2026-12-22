use super::*;
use serde::Deserialize;
use std::{collections::HashSet, f64::consts::{PI, TAU}};

#[derive(Debug, Clone, PartialEq)]
pub struct Mover {
    pub(super) id: String,
    pub(super) shape: ObstacleShape,
    pub(super) surface: Surface,
    path: Vec<Point>,
    looping: bool,
}

pub(crate) struct PlacedMover {
    pub mover: Mover,
    pub body: RigidBodyHandle,
    pub collider: ColliderHandle,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Point {
    time_ms: u64,
    position_m: [f64; 3],
    yaw_rad: f64,
}

/// World-frame pose and instantaneous velocity on the outgoing path segment.
#[derive(Debug, Clone, PartialEq)]
pub struct MoverState<'a> {
    pub id: &'a str,
    pub position_m: [f64; 3],
    pub yaw_rad: f64,
    pub velocity_mps: [f64; 3],
    pub yaw_rate_radps: f64,
}

impl MoverState<'_> {
    pub(crate) fn pose(&self) -> Pose {
        Pose::from_parts(Vector::from_array(self.position_m), Rotation::from_rotation_z(self.yaw_rad))
    }
}

fn arc(a: f64, b: f64) -> f64 {
    let d = (b % TAU - a % TAU) % TAU;
    if d > PI { d - TAU } else if d < -PI { d + TAU } else { d }
}

impl Mover {
    pub(crate) fn sample(&self, mut ms: f64) -> MoverState<'_> {
        let end = self.path.last().unwrap().time_ms;
        if self.looping && end > 0 {
            ms %= end as f64;
        }
        let next = self.path.partition_point(|p| p.time_ms as f64 <= ms);
        let a = &self.path[next - 1];
        let mut state = MoverState {
            id: &self.id, position_m: a.position_m, yaw_rad: a.yaw_rad,
            velocity_mps: [0.; 3], yaw_rate_radps: 0.,
        };
        if let Some(b) = self.path.get(next) {
            let dt = (b.time_ms - a.time_ms) as f64;
            let fraction = (ms - a.time_ms as f64) / dt;
            let delta = Vector::from_array(b.position_m) - Vector::from_array(a.position_m);
            state.position_m = (Vector::from_array(a.position_m) + delta * fraction).to_array();
            state.velocity_mps = (delta * (1000. / dt)).to_array();
            let angle = arc(a.yaw_rad, b.yaw_rad);
            state.yaw_rad += angle * fraction;
            state.yaw_rate_radps = angle * (1000. / dt);
        }
        state
    }

    pub(crate) fn top_at(&self, pose: Pose, x: f64, y: f64) -> Option<f64> {
        let p = pose.rotation.inverse() * (Vector::new(x, y, pose.translation.z) - pose.translation);
        let half_height = match self.shape {
            ObstacleShape::Box { half_extents: [a, b, h] } if p.x.abs() <= a && p.y.abs() <= b => h,
            ObstacleShape::Cylinder { radius, height } if p.x.hypot(p.y) <= radius => height / 2.,
            _ => return None,
        };
        Some(pose.translation.z + half_height)
    }
}

fn parse_path(value: &Value, looping: bool) -> Result<Vec<Point>, String> {
    let points = value.as_array().filter(|p| (1..=1024).contains(&p.len()))
        .ok_or("path must have 1 to 1024 points")?;
    let mut path = Vec::with_capacity(points.len());
    for (i, value) in points.iter().enumerate() {
        if !value.is_object() {
            return Err(format!("path[{i}] must be an object"));
        }
        let point = Point::deserialize(value).map_err(|e| format!("path[{i}]: {e}"))?;
        if !point.yaw_rad.is_finite() || !point.position_m.iter().all(|v| v.is_finite()) {
            return Err(format!("path[{i}] must have finite coordinates and yaw"));
        }
        path.push(point);
    }
    if path[0].time_ms != 0 {
        return Err("path must begin at timeMs 0".into());
    }
    for pair in path.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        if b.time_ms <= a.time_ms {
            return Err("timeMs must strictly increase".into());
        }
        let distance = Vector::from_array(a.position_m).distance(Vector::from_array(b.position_m));
        if distance > 30. * (b.time_ms - a.time_ms) as f64 / 1000. {
            return Err("speed exceeds 30 m/s".into());
        }
    }
    let end = path.last().unwrap();
    if looping && (end.position_m != path[0].position_m || arc(end.yaw_rad, path[0].yaw_rad) != 0.) {
        return Err("loop must end at its initial pose".into());
    }
    Ok(path)
}

pub(super) fn parse(value: Option<&Value>, obstacles: &mut Vec<Obstacle>, errors: &mut Vec<EnvironmentError>) -> Vec<Mover> {
    let mut movers = Vec::new();
    let Some(value) = value else { return movers };
    let Some(items) = value.as_array() else {
        errors.push(err("environment.movers", "must be an array"));
        return movers;
    };
    let static_ids: HashSet<_> = obstacles.iter().map(|o| o.id.as_str()).collect();
    let mut ids = static_ids.clone();
    let mut replaced = HashSet::new();
    for (i, item) in items.iter().enumerate() {
        let id = item.get("id").and_then(Value::as_str).unwrap_or("");
        let field = format!("environment.movers[{i}] ({id})");
        if i == 64 {
            errors.push(err(field, "at most 64 movers"));
            break;
        }
        let Some(obj) = item.as_object() else {
            errors.push(err(field, "expected mover object"));
            continue;
        };
        if id.is_empty() || !ids.insert(id) {
            errors.push(err(&field, "id must be nonempty and unique"));
        }
        if !matches!(item["type"].as_str(), Some("box" | "cylinder")) {
            errors.push(err(&field, "type must be box or cylinder"));
            continue;
        }
        let shape = ObstacleShape::parse(obj, &field, &["path", "loop", "replaces"], errors);
        let material = surface(obj, &field, errors);
        let Some(looping) = item["loop"].as_bool() else {
            errors.push(err(&field, "loop must be boolean"));
            continue;
        };
        if let Some(list) = obj.get("replaces") {
            if let Some(entries) = list.as_array() {
                for entry in entries {
                    match entry.as_str() {
                        Some(name) if static_ids.contains(name) => { replaced.insert(name); }
                        _ => errors.push(err(&field, format!("unknown replaced obstacle {entry}"))),
                    }
                }
            } else {
                errors.push(err(&field, "replaces must be an array"));
            }
        }
        match parse_path(&item["path"], looping) {
            Err(message) => errors.push(err(&field, message)),
            Ok(path) => {
                if let (Some(shape), Some(surface)) = (shape, material) {
                    movers.push(Mover { id: id.into(), path, looping, shape, surface });
                }
            }
        }
    }
    obstacles.retain(|o| !replaced.contains(o.id.as_str()));
    movers
}

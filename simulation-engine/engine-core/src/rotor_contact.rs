//! Classify a solved contact using explicit vehicle part IDs.
//!
//! A propeller collider represents its swept envelope. Blade phase and
//! fracture belong to the separate damage model. Gear touching the ground
//! identifies a support candidate only. The land detector decides when
//! motion and thrust permit a landing declaration.

use crate::vehicle::Vehicle;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContactKind {
    Airframe,
    RotorEnvelope,
    GearGround,
    GearObstacle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Part {
    Body,
    Rotor,
    Gear,
}

#[derive(Debug)]
pub struct ContactRoles(BTreeMap<String, Part>);

impl ContactRoles {
    /// Supply the propeller and gear collider IDs from the assembly. All
    /// remaining known parts count as airframe, regardless of their names.
    pub fn new(vehicle: &Vehicle, rotors: &[&str], gear: &[&str]) -> Result<Self, String> {
        let mut parts: BTreeMap<_, _> = vehicle
            .definition
            .parts
            .iter()
            .map(|p| (p.part_id.clone(), Part::Body))
            .collect();
        for (ids, role) in [(rotors, Part::Rotor), (gear, Part::Gear)] {
            for &id in ids {
                let part = parts
                    .get_mut(id)
                    .ok_or_else(|| format!("Unknown contact part {id}"))?;
                if *part != Part::Body {
                    return Err(format!("Duplicate contact role for {id}"));
                }
                *part = role;
            }
        }
        Ok(Self(parts))
    }

    /// Accepts the `part_id` and `with` fields of either a contact event or
    /// a per-point impulse. Obstacle contacts never count as ground support.
    pub fn classify(&self, part_id: &str, with: &str) -> Option<ContactKind> {
        Some(match self.0.get(part_id)? {
            Part::Body => ContactKind::Airframe,
            Part::Rotor => ContactKind::RotorEnvelope,
            Part::Gear if with == "ground" => ContactKind::GearGround,
            Part::Gear => ContactKind::GearObstacle,
        })
    }
}

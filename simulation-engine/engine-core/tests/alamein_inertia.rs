//! A02.1 mass and inertia checks. The app assemblies use catalog inputs and
//! preset estimates. Their agreement with Rapier does not calibrate hardware.
use engine_core::vehicle::{
    inertia_matrix, CollisionShape, PartBody, ShapePose, Vehicle, VehicleDefinition, TOTALS_REL_TOL,
};
use rapier3d_f64::prelude::{ColliderSet, RigidBodySet};
use std::{collections::BTreeMap, path::Path, process::Command};

fn single() -> VehicleDefinition {
    let inertia = [0.01, 0.01, 0.02, 0., 0., 0.];
    VehicleDefinition {
        version: 1,
        parts: vec![PartBody {
            part_id: "plate".into(),
            mass_kg: 1.,
            com: [0.; 3],
            inertia,
            pose: ShapePose {
                position: [0.; 3],
                quaternion: [0., 0., 0., 1.],
            },
            shape: CollisionShape::Box {
                half_extents: [0.05, 0.05, 0.02],
            },
        }],
        motors: vec![],
        total_mass_kg: 1.,
        com: [0.; 3],
        inertia,
        missing_mass: vec![],
    }
}

fn rejects(def: VehicleDefinition, path: &str) {
    let errors = Vehicle::from_definition(def).expect_err("invalid assembly accepted");
    assert!(errors.iter().any(|e| e.path == path), "{path}: {errors:?}");
}

#[test]
fn reject_nonphysical_tensors_before_building_the_body() {
    Vehicle::from_definition(single()).expect("thin plate on the triangle limit");
    for scale in [1., 1e-200, 1e200] {
        // All diagonal entries are positive. The xy coupling gives a
        // negative principal moment even when squaring the scale is unsafe.
        let mut def = single();
        def.parts[0].inertia = [scale, scale, scale, 2. * scale, 0., 0.];
        def.inertia = def.parts[0].inertia;
        rejects(def, "parts[0].inertia");
    }
    let mut impossible = single();
    impossible.inertia = [0.01, 0.01, 0.03, 0., 0., 0.];
    rejects(impossible, "inertia");
}

#[test]
fn reject_mass_or_derived_quantity_outside_numeric_range() {
    for mass in [0., -1., f64::NAN, f64::INFINITY, f64::from_bits(1)] {
        let mut def = single();
        def.parts[0].mass_kg = mass;
        rejects(def, "parts[0].massKg");
    }
    let mut declared = single();
    declared.total_mass_kg = 0.;
    rejects(declared, "totalMassKg");

    let mut overflow = single();
    overflow.parts[0].mass_kg = f64::MAX;
    let mut other = overflow.parts[0].clone();
    other.part_id = "second".into();
    overflow.parts.push(other);
    rejects(overflow, "totalMassKg");

    let mut offset = single();
    offset.parts[0].com[0] = 1e200;
    offset.parts[0].mass_kg = 1e200;
    rejects(offset, "com");

    // A finite total mass and CoM can still produce infinite m·d².
    let mut spread = single();
    spread.parts[0].com[0] = 1e200;
    let mut opposite = spread.parts[0].clone();
    opposite.part_id = "opposite".into();
    opposite.com[0] = -1e200;
    spread.parts.push(opposite);
    spread.total_mass_kg = 2.;
    rejects(spread, "inertia");
}

#[test]
#[ignore = "P02 TypeScript workshop export needs Node and npm ci"]
fn app_quad_x_components() {
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/alamein/benchmarks/inertia_fixture.mjs");
    let output = Command::new("node").arg(script).output().expect("run Node");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let mut presets: BTreeMap<String, VehicleDefinition> =
        serde_json::from_slice(&output.stdout).expect("workshop vehicle definitions");
    for (name, count, kg) in [
        ("survey-quad-13", 27, 1.3615),
        ("endurance-quad-15", 25, 1.4334),
        ("light-quad-13", 26, 1.1875),
    ] {
        let def = presets.remove(name).expect("required Quad X preset");
        assert_eq!(def.parts.len(), count);
        assert_eq!(def.motors.len(), 4);
        assert!(def.missing_mass.is_empty());
        let vehicle =
            Vehicle::from_definition(def).expect("validate all component tensors and totals");
        let t = vehicle.totals;
        assert!((t.mass_kg - kg).abs() < 1e-12);
        assert!(t.com[0].hypot(t.com[1]) < 1e-12);
        let mut bodies = RigidBodySet::new();
        let handle = vehicle.build_body(&mut bodies, &mut ColliderSet::new());
        let body = &bodies[handle];
        assert!(vehicle.rapier_agrees(body));
        let actual = body
            .mass_properties()
            .local_mprops
            .reconstruct_inertia_matrix();
        let expected = inertia_matrix(t.inertia);
        let norm = |a: [f64; 9]| a.iter().map(|x| x * x).sum::<f64>().sqrt();
        let error = norm((actual - expected).to_cols_array()) / norm(expected.to_cols_array());
        assert!(error <= TOTALS_REL_TOL);
        let [x, y, z] = t.com;
        let [xx, yy, zz, xy, xz, yz] = t.inertia;
        println!(
            "P02_INERTIA,{name},{count},{},{x},{y},{z},{xx},{yy},{zz},{xy},{xz},{yz},{error}",
            t.mass_kg
        );
    }
}

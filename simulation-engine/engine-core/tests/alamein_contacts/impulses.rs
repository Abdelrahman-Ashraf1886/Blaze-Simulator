//! Observe the K4 solver through the public simulation API, including
//! speculative impulses that can arrive before an event opens.
use super::*;

fn reference_box() -> Vehicle {
    vehicle(vec![brick("box", 1., [0.; 3], [0.05, 0.05, 0.02])])
}

#[test]
fn k4_normal_impulses_match_momentum_through_rest() {
    let v = reference_box();
    let dt = SimConfig::default().dt_s;
    let trace = std::env::var_os("BLAZE_CONTACT_TRACE").is_some();
    let mut rows = Vec::new();
    let mut control = None;
    for restitution in [0., 0.5] {
        let env = Environment {
            ground: Some(Surface {
                friction: 0.5,
                restitution,
            }),
            ..Default::default()
        };
        let make =
            || Simulation::with_environment(&v, SimConfig::default(), &env, [0., 0., 0.5]).unwrap();
        let mut observed = make();
        let mut plain = make();
        let mut first_hit = None;
        let mut total = 0.;
        for tick in 1..=2500 {
            let before = observed.state();
            observed.step_with_contact_impulses(&BodyInput::default(), &mut rows);
            plain.step(&BodyInput::default());
            let after = observed.state();
            assert_eq!(after, plain.state());
            assert_eq!(observed.state_hash(), plain.state_hash());

            let mut normal = 0.;
            for row in &rows {
                assert_eq!(row.part_id, "box");
                assert_eq!(row.with, "ground");
                assert_eq!(row.start_s, before.time_s);
                assert!((Vector::from_array(row.normal_world) - Vector::Z).length() < 1e-12);
                assert!(
                    (row.point_m[2] - 0.5 * row.separation_m).abs() < 1e-9,
                    "{row:?}"
                );
                assert!(row.point_m.iter().all(|v| v.is_finite()));
                assert!(row.impulse_ns > 0. && row.separation_m.is_finite());
                normal += row.impulse_ns;
                if trace {
                    let [x, y, z] = row.point_m;
                    println!(
                        "P02_POINT,{restitution},{tick},{x},{y},{z},{},{}",
                        row.separation_m, row.impulse_ns
                    );
                }
            }
            // The only other vertical impulse is gravity. Friction lies in XY.
            let delta = after.linear_velocity_mps[2] - before.linear_velocity_mps[2];
            let expected = v.totals.mass_kg * (delta + G * dt);
            assert!(
                (normal - expected).abs() < 1e-9,
                "e={restitution} tick {tick}: {normal} vs {expected}"
            );
            total += normal;
            if normal > 0. && first_hit.is_none() {
                first_hit = Some(tick);
                assert_eq!(rows.len(), 4);
                let mut angular = Vector::ZERO;
                let mut centre = Vector::ZERO;
                let mut corners = [false; 4];
                for row in &rows {
                    let arm = Vector::from_array(row.point_m) - Vector::from_array(before.com_m);
                    centre += arm / 4.;
                    angular += arm.cross(Vector::from_array(row.normal_world)) * row.impulse_ns;
                    let [x, y, _] = row.point_m;
                    assert!((x.abs() - 0.05).abs() < 1e-9 && (y.abs() - 0.05).abs() < 1e-9);
                    corners[usize::from(x > 0.) + 2 * usize::from(y > 0.)] = true;
                }
                assert!(corners.into_iter().all(|seen| seen));
                // Difference the two otherwise identical impacts to isolate
                // the final restitution sweep. The level box starts with
                // diagonal world inertia. Stock has no final tangential
                // impulse. The coupled solver applies it at the patch centre.
                let lateral = Vector::from_array(after.linear_velocity_mps).with_z(0.);
                let omega = Vector::from_array(after.angular_velocity_radps);
                if let Some((incoming, base_angular, base_omega, base_lateral)) = control {
                    assert_eq!(before, incoming);
                    let [ix, iy, iz, ..] = v.totals.inertia;
                    let friction = centre.cross((lateral - base_lateral) * v.totals.mass_kg);
                    let predicted = (angular - base_angular + friction) / Vector::new(ix, iy, iz);
                    let residual: Vector = omega - base_omega - predicted;
                    assert!(residual.length() < 1e-8, "spin residual {residual:?}");
                } else {
                    control = Some((before, angular, omega, lateral));
                }
            }
            let [x, y, z, w] = after.quaternion;
            let tilt = (Rotation::from_xyzw(x, y, z, w) * Vector::Z)
                .z
                .clamp(-1., 1.)
                .acos()
                .to_degrees();
            let spin = Vector::from_array(after.angular_velocity_radps).length();
            let speed = Vector::from_array(after.linear_velocity_mps).length();
            if trace {
                println!(
                    "P02_FRAME,{restitution},{tick},{},{},{speed},{spin},{tilt},{normal}",
                    after.com_m[2], after.linear_velocity_mps[2]
                );
            }
            if tick > 2000 {
                assert!(observed.touching_ground() && speed < 1e-3 && spin < 1e-3);
            }
        }
        assert_eq!(first_hit, Some(313));
        assert_eq!(observed.contacts(), plain.contacts());
        assert_eq!(observed.contacts().1, 0);
        assert!((total - v.totals.mass_kg * G * dt * 2500.).abs() < 1e-3);
    }
}

#[test]
fn obstacle_normal_points_toward_vehicle_and_buffer_is_replaced() {
    let v = reference_box();
    let wall = Obstacle {
        id: "stop".into(),
        center: [0.2, 0., 0.],
        quaternion: IDENTITY,
        shape: ObstacleShape::Box {
            half_extents: [0.05, 1., 1.],
        },
        surface: TILE,
    };
    let env = Environment {
        obstacles: vec![wall],
        ..Default::default()
    };
    let mut sim = Simulation::with_environment(&v, ZERO_G, &env, [0.; 3]).unwrap();
    let mut rows = Vec::new();
    for _ in 0..200 {
        let input = BodyInput {
            force_body_n: Vector::X * 10.,
            ..Default::default()
        };
        sim.step_with_contact_impulses(&input, &mut rows);
        if !rows.is_empty() {
            break;
        }
    }
    assert!(!rows.is_empty());
    for row in &rows {
        assert_eq!(row.with, "obstacle:stop");
        assert_eq!(row.normal_world, [-1., 0., 0.]);
        assert!((row.point_m[0] - 0.15).abs() < 0.002);
    }
    let mut free = Simulation::new(&v, ZERO_G).unwrap();
    free.step_with_contact_impulses(&BodyInput::default(), &mut rows);
    assert!(rows.is_empty());
}

// First-impact balance for both contact laws. On a level box all four
// contacts share a height. The change in horizontal momentum therefore
// determines the change in the friction moment about X and Y. Differencing
// the e=0 twin removes the identical pre-restitution solver substeps.
#[test]
fn coupled_balance() {
    let v = reference_box();
    let [ix, iy, iz, ..] = v.totals.inertia;
    let mass = v.totals.mass_kg;
    for height in [0.12, 0.48, 1.92] {
        let mut twin = None;
        for e in [0., 0.2, 0.5, 0.8] {
            let env = Environment {
                ground: Some(Surface {
                    friction: 0.5,
                    restitution: e,
                }),
                ..Default::default()
            };
            let mut sim = Simulation::with_environment(
                &v,
                SimConfig::default(),
                &env,
                [0., 0., 0.02 + height],
            )
            .unwrap();
            let mut rows = Vec::new();
            for tick in 1..=700 {
                let before = sim.state();
                sim.step_with_contact_impulses(&BodyInput::default(), &mut rows);
                if rows.is_empty() {
                    assert!(tick < 700, "no impact");
                    continue;
                }
                let after = sim.state();
                let com = Vector::from_array(before.com_m);
                let mut angular = Vector::ZERO;
                let mut centre = Vector::ZERO;
                let mut normal = 0.;
                assert_eq!(rows.len(), 4);
                for row in &rows {
                    let r = Vector::from_array(row.point_m) - com;
                    centre += r / 4.;
                    angular += r.cross(Vector::Z) * row.impulse_ns;
                    normal += row.impulse_ns;
                }
                let velocity = Vector::from_array(after.linear_velocity_mps);
                let omega = Vector::from_array(after.angular_velocity_radps);
                let expected =
                    mass * (velocity.z - before.linear_velocity_mps[2] + G * sim.config().dt_s);
                assert!((normal - expected).abs() < 1e-9);
                let lateral = velocity.with_z(0.);
                assert!(mass * lateral.length() <= 0.5 * normal + 1e-12);
                if let Some((incoming, base, spin, side)) = twin {
                    assert_eq!(before, incoming);
                    let friction = centre.cross((lateral - side) * mass);
                    let predicted = (angular - base + friction) / Vector::new(ix, iy, iz);
                    let residual: Vector = omega - spin - predicted;
                    println!(
                        "P03_BALANCE,{height},{e},{tick},{},{},{},{}",
                        velocity.z,
                        lateral.length(),
                        omega.length(),
                        residual.length()
                    );
                    assert!(residual.length() < 1e-8, "coupled residual {residual:?}");
                } else {
                    twin = Some((before, angular, omega, lateral));
                }
                break;
            }
        }
    }
}

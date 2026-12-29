use super::*;
mod movers;
use crate::flight_modes::Sticks;
// Quad, motor and battery from closed_loop/tests.rs:12-46. The helpers there
// are private. Keep the fixture within the milestone's file fence.
use crate::propulsion::{BatteryParams, MotorPropulsion, Propulsion, PropulsionDefinition};
use crate::sim::SimConfig;
use crate::vehicle::fixtures::{box_part, with_totals};
use crate::vehicle::{MotorBody, Spin};

const A: f64 = 0.15;
const KT: f64 = 2e-5;

/// The test motor of `flight/tests.rs` (not a catalogue part).
fn motor(id: &str) -> MotorPropulsion {
    MotorPropulsion {
        part_id: id.into(),
        kv_rad_per_sv: 100.0,
        resistance_ohm: 0.1,
        no_load_current_a: 0.5,
        thrust_coef_ns2: KT,
        torque_coef_nms2: 1e-7,
        inertia_kg_m2: 2e-5,
        throttle_map: None,
        reference_density_kg_m3: None,
    }
}

/// Quad X about the frame origin (arm A); the body's CoM at `com`.
fn quad(mass: f64, com: [f64; 3]) -> Vehicle {
    let mut def = with_totals(vec![box_part(
        "body",
        mass,
        com,
        [0.01, 0.01, 0.02, 0.0, 0.0, 0.0],
    )]);
    let m = |i: usize, x: f64, y: f64, s: Spin| MotorBody {
        part_id: format!("m{i}"),
        position: [x, y, 0.0],
        thrust_axis: [0.0, 0.0, 1.0],
        spin: s,
    };
    def.motors = vec![
        m(1, A, -A, Spin::Ccw),
        m(2, -A, A, Spin::Ccw),
        m(3, A, A, Spin::Cw),
        m(4, -A, -A, Spin::Cw),
    ];
    Vehicle::from_definition(def).unwrap()
}

fn propulsion(v: &Vehicle) -> Propulsion {
    let def = PropulsionDefinition {
        board_resistance_ohm: None,
        board_ports_ohm: None,
        board_thermal: None,
        version: 1,
        motors: v
            .definition
            .motors
            .iter()
            .map(|m| motor(&m.part_id))
            .collect(),
        battery: BatteryParams {
            open_circuit_voltage_v: 10.0,
            internal_resistance_ohm: 0.01,
            capacity_c: 18_720.0,
        },
    };
    Propulsion::from_definition(def, &v.definition).unwrap()
}

fn run(command: FlightCommand, pos_mode: f64) -> (Simulation, FlightLoop) {
    // Mass, settling duration and bounds from closed_loop/tests.rs:72-84.
    let v = quad(1.0, [0.0; 3]);
    let p = propulsion(&v);
    let yaw_ratio = p.yaw_ratio();
    let flight = Flight::new(&v, p, None, None).unwrap();
    let mut sim = Simulation::new(&v, SimConfig::default()).unwrap();
    let g = PositionGains {
        mpc_pos_mode: pos_mode,
        ..PositionGains::px4_v1_13_3()
    };
    // MC_AIRMODE, physics.v1.json:1084-1089.
    let mut controller =
        FlightLoop::new(&v, flight, yaw_ratio, Gains::px4_v1_13_3(), g, 0, HoverThrustParams::default()).unwrap();
    controller.step(&mut sim, command).unwrap();
    // Give the locked controller a horizontal disturbance. A one-weight
    // lateral force for one physics step produces a nonzero displacement.
    sim.step(&crate::sim::BodyInput {
        force_body_n: rapier3d_f64::math::Vector::X * crate::math::STANDARD_GRAVITY,
        // Apply that same force at one arm's lever distance as a roll impulse.
        torque_body_nm: rapier3d_f64::math::Vector::X * (A * crate::math::STANDARD_GRAVITY),
    });
    assert!(sim.state().angular_velocity_body_radps[0] > 0.0);
    for _ in 0..(10.0 / sim.config().dt_s).round() as usize {
        controller.step(&mut sim, command).unwrap();
    }
    assert!(controller.flight().ended().is_none());
    (sim, controller)
}

#[test]
fn position_recovers_its_lock_on_the_quad() {
    for mode in [0.0, 4.0] {
        let (sim, _) = run(FlightCommand::Position(Sticks::default()), mode);
        for coordinate in sim.state().com_m {
            assert!(
                coordinate.abs() < 0.01,
                "mode {mode}, position {:?}",
                sim.state().com_m
            );
        }
    }
}

#[test]
fn centered_stabilized_holds_level() {
    let (sim, _) = run(FlightCommand::Stabilized(Sticks::default()), 4.0);
    let [x, y, _, _] = unit_attitude(sim.state().quaternion);
    let tilt = (1.0 - 2.0 * (x * x + y * y)).clamp(-1.0, 1.0).acos();
    assert!(tilt < 0.1_f64.to_radians());
}

#[test]
fn repeated_inputs_reproduce_the_plant_and_rotor_hash() {
    let hash = || {
        let (sim, controller) = run(FlightCommand::Position(Sticks::default()), 4.0);
        sim.state_hash_with(&controller.flight().hash_words())
    };
    assert_eq!(hash(), hash());
}

// closed_loop/tests.rs:131-153 fixes the payload mass, bisection depth and
// 0.5% tolerance. Solve for zero motor acceleration at quarter-weight thrust,
// including pack sag (propulsion.rs:145-151,170-172,283-286).
fn predicted_hover(p: &Propulsion, mass: f64) -> f64 {
    let omega = (mass * crate::math::STANDARD_GRAVITY / (4.0 * KT)).sqrt();
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..40 {
        let duty = (lo + hi) / 2.0;
        let volts = p.pack_voltage(&[omega; 4], &[duty; 4]);
        if p.motors[0].omega_dot(omega, duty * volts) < 0.0 {
            lo = duty;
        } else {
            hi = duty;
        }
    }
    (lo + hi) / 2.0
}

fn hover_fixture(enabled: bool, config: SimConfig) -> (Simulation, FlightLoop, f64) {
    use crate::environment::{Environment, Surface};
    let mass = 1.4;
    let v = quad(mass, [0.0; 3]);
    let p = propulsion(&v);
    let predicted = predicted_hover(&p, mass);
    let yaw_ratio = p.yaw_ratio();
    let flight = Flight::new(&v, p, None, None).unwrap();
    let hover = HoverThrustParams { mpc_use_hte: enabled, ..Default::default() };
    let mut g = PositionGains::px4_v1_13_3();
    g.mpc_use_hte = u8::from(enabled) as f64;
    // Ground surface from environment/tests.rs:115-118. Start at the lower
    // slowdown altitude, above the estimator's in-air gate (hover_thrust.rs:187-191).
    let env = Environment { ground: Some(Surface { friction: 0.5, restitution: 0.0 }), obstacles: vec![], ..Environment::default() };
    let sim = Simulation::with_environment(&v, config, &env, [0.0, 0.0, g.mpc_land_alt2]).unwrap();
    let controller = FlightLoop::new(&v, flight, yaw_ratio, Gains::px4_v1_13_3(), g, 0, hover).unwrap();
    (sim, controller, predicted)
}

#[test]
fn hover_estimate_converges_and_detector_landed_freezes_it() {
    for enabled in [true, false] {
        let (mut sim, mut controller, target) = hover_fixture(enabled, SimConfig::default());
        let initial = controller.position.hover_thrust();
        let tolerance = 0.005 * target;
        assert!((controller.hover_thrust_estimate().hover_thrust - target).abs() > tolerance);
        let hold = FlightCommand::Position(Sticks::default());
        // closed_loop/tests.rs:72-84 settles this quad for ten seconds.
        let settle_steps = (10.0 / sim.config().dt_s).round() as usize;
        for _ in 0..settle_steps {
            controller.step(&mut sim, hold).unwrap();
            if !enabled {
                assert_eq!(controller.position.hover_thrust(), initial);
            }
        }
        let airborne = controller.hover_thrust_estimate();
        assert!(airborne.valid);
        assert!((airborne.hover_thrust - target).abs() < tolerance, "{airborne:?} vs {target}");
        let retained = controller.position.hover_thrust();
        if enabled {
            assert_eq!(retained, airborne.hover_thrust);
        }
        let idle = FlightCommand::Rates { body_radps: [0.0; 3], collective: 0.0 };
        let mut saw_landed_callback = false;
        for _ in 0..settle_steps {
            controller.step(&mut sim, idle).unwrap();
            let snapshot = controller.last_step().unwrap();
            if snapshot.land_state.landed && !saw_landed_callback {
                assert!(!snapshot.hover_thrust.valid);
                saw_landed_callback = true;
            }
        }
        assert!(saw_landed_callback);
        assert!(sim.touching_ground());
        assert!(controller.last_step().unwrap().land_state.landed);
        let landed = controller.hover_thrust_estimate();
        assert!(!landed.valid);
        assert_eq!(landed.hover_thrust, airborne.hover_thrust);
        assert!(landed.variance > airborne.variance); // prediction during descent
        for _ in 0..settle_steps {
            controller.step(&mut sim, idle).unwrap();
        }
        assert_eq!(controller.hover_thrust_estimate(), landed);
        assert_eq!(controller.position.hover_thrust(), retained);
    }
}

fn ground_fixture(mass: f64) -> (Simulation, FlightLoop, f64) {
    ground_fixture_with(mass, None)
}

fn ground_fixture_with(mass: f64, rotor_aero: Option<crate::rotor_aero::RotorAero>) -> (Simulation, FlightLoop, f64) {
    use crate::environment::{Environment, Surface};
    use crate::vehicle::CollisionShape;

    let v = quad(mass, [0.0; 3]);
    let CollisionShape::Box { half_extents } = v.definition.parts[0].shape else {
        panic!("quad fixture is a box");
    };
    let start = half_extents[2];
    let p = propulsion(&v);
    let yaw_ratio = p.yaw_ratio();
    let flight = Flight::new(&v, p, None, rotor_aero.map(|_| 1.225)).unwrap();
    // Same surface as the resting contact test, environment/tests.rs:115-118.
    let env = Environment { ground: Some(Surface { friction: 0.5, restitution: 0.0 }), obstacles: vec![], rotor_aero, ..Environment::default() };
    let sim = Simulation::with_environment(&v, SimConfig::default(), &env, [0.0, 0.0, start]).unwrap();
    let controller = FlightLoop::new(&v, flight, yaw_ratio, Gains::px4_v1_13_3(),
        PositionGains::px4_v1_13_3(), 0, HoverThrustParams::default()).unwrap();
    (sim, controller, start)
}

fn ticks(sim: &Simulation, seconds: f64) -> usize {
    (seconds / sim.config().dt_s).round() as usize
}

#[test]
fn ground_start_spools_and_the_climb_limit_follows_the_ramp() {
    let (mut sim, mut controller, _) = ground_fixture(1.0);
    let params = TakeoffParams::default();
    let initial = -STANDARD_GRAVITY / params.mpc_z_vel_p_acc;
    let spool_ticks = ticks(&sim, params.mpc_spoolup_time);
    let ramp_ticks = ticks(&sim, params.mpc_tko_ramp_t);
    let desired = controller.position.gains().mpc_z_vel_max_up;
    assert_eq!(controller.takeoff.state(), TakeoffState::Disarmed);
    for _ in 0..spool_ticks {
        controller.step(&mut sim, FlightCommand::Hold).unwrap();
        let snap = controller.last_step().unwrap();
        assert_eq!(snap.takeoff_state, TakeoffState::SpoolUp);
        assert_eq!(snap.climb_speed_limit_m_s, initial);
        assert_eq!(snap.acceleration_setpoint, [0.0, 0.0, CUT_THRUST_ACCEL_UP]);
        assert_eq!(snap.velocity_integral, [0.0; 3]);
    }
    controller.step(&mut sim, FlightCommand::Hold).unwrap();
    assert_eq!(controller.last_step().unwrap().takeoff_state, TakeoffState::ReadyForTakeoff);

    let command = FlightCommand::Takeoff { altitude_m: None };
    for tick in 1..=ramp_ticks {
        controller.step(&mut sim, command).unwrap();
        let snap = controller.last_step().unwrap();
        assert_eq!(snap.takeoff_state, TakeoffState::RampUp);
        // Takeoff.cpp:128-129 and flight_modes/tests.rs:6-8.
        let expected = initial + (desired - initial) * tick as f64 / ramp_ticks as f64;
        assert!((snap.climb_speed_limit_m_s - expected).abs() <= 1e-12);
        if tick == 1 {
            assert!((snap.velocity_setpoint[2] - expected).abs() <= 1e-12);
        }
        assert!(snap.tilt_limit_rad <= controller.position.gains().mpc_tiltmax_lnd.to_radians());
    }
    assert_eq!(controller.last_step().unwrap().climb_speed_limit_m_s, desired);
    controller.step(&mut sim, command).unwrap();
    assert_eq!(controller.last_step().unwrap().takeoff_state, TakeoffState::Flight);
    let tilt = controller.position.gains().mpc_tiltmax_lnd.to_radians() + TILT_SLEW_RAD_S * sim.config().dt_s;
    assert_eq!(controller.last_step().unwrap().tilt_limit_rad, tilt);
}

#[test]
fn an_underpowered_quad_never_enters_flight() {
    let v = quad(1.0, [0.0; 3]);
    let p = propulsion(&v);
    // Conservative full-duty, zero-sag bound from scenario/builtins.rs:158-173.
    let upper: f64 = p.motors.iter().map(|motor| {
        motor.thrust(motor.steady_omega(motor.effective_duty(1.0) * p.battery.open_circuit_voltage_v, 0.0))
    }).sum();
    let (mut sim, mut controller, _) = ground_fixture(2.0 * upper / STANDARD_GRAVITY);
    let params = TakeoffParams::default();
    let duration = params.mpc_spoolup_time + 2.0 * params.mpc_tko_ramp_t;
    let mut ramped = false;
    for _ in 0..ticks(&sim, duration) {
        controller.step(&mut sim, FlightCommand::Takeoff { altitude_m: None }).unwrap();
        let phase = controller.last_step().unwrap().takeoff_state;
        ramped |= phase == TakeoffState::RampUp;
        assert_ne!(phase, TakeoffState::Flight);
        assert!(sim.touching_ground());
    }
    assert!(ramped);
}

#[test]
fn quad_takes_off_holds_lands_and_stays_ready_deterministically() {
    // Position tolerance from position_recovers_its_lock_on_the_quad above.
    const HOLD_TOLERANCE_M: f64 = 0.01;
    // Resting height tolerance from environment/tests.rs:95,127.
    const LANDED_TOLERANCE_M: f64 = 1.2e-4;
    // Settling window from closed_loop/tests.rs:72-84.
    const SETTLE_S: f64 = 10.0;
    // phase-6-flight-environment.md:233-234 (MIS_TAKEOFF_ALT).
    const TAKEOFF_HEIGHT_M: f64 = 2.5;

    let run = || {
        let (mut sim, mut controller, start) = ground_fixture(1.0);
        let params = TakeoffParams::default();
        let mut held = false;
        for _ in 0..ticks(&sim, params.mpc_spoolup_time + params.mpc_tko_ramp_t + SETTLE_S) {
            controller.step(&mut sim, FlightCommand::Takeoff { altitude_m: None }).unwrap();
            held |= controller.last_step().unwrap().auto_mode == Some(AutoMode::Hold);
        }
        assert!(held, "takeoff never entered hold, pose {:?}", sim.state().com_m);
        for _ in 0..ticks(&sim, SETTLE_S) {
            controller.step(&mut sim, FlightCommand::Hold).unwrap();
        }
        let [x, y, z] = sim.state().com_m;
        let hold_error = [(x.hypot(y)), z - start - TAKEOFF_HEIGHT_M];
        assert!(hold_error.iter().all(|e| e.abs() < HOLD_TOLERANCE_M), "{hold_error:?}");

        let mut transitions = [None; 3];
        for _ in 0..ticks(&sim, SETTLE_S) {
            controller.step(&mut sim, FlightCommand::Land).unwrap();
            let snap = controller.last_step().unwrap();
            let step = sim.state().steps;
            for (flag, first) in [snap.land_state.ground_contact, snap.land_state.maybe_landed,
                snap.land_state.landed].into_iter().zip(&mut transitions) {
                if flag {
                    first.get_or_insert(step);
                }
            }
        }
        let [contact, maybe, landed] = transitions.map(|tick| {
            tick.unwrap_or_else(|| panic!("missing detector transition {transitions:?} at {:?}", sim.state()))
        });
        let trigger_us = (LandDetectorParams::default().lndmc_trig_time * MICROS_PER_SECOND as f64 / 3.0) as u64;
        let hysteresis_steps = ticks(&sim, trigger_us.div_ceil(EKF2_PREDICT_US) as f64 * ESTIMATE_INTERVAL_S) as u64;
        let callback_steps = ticks(&sim, ESTIMATE_INTERVAL_S) as u64;
        assert!((hysteresis_steps..=hysteresis_steps + callback_steps).contains(&(maybe - contact)), "{transitions:?}");
        assert_eq!(landed - maybe, hysteresis_steps);
        let snap = controller.last_step().unwrap();
        assert_eq!(snap.takeoff_state, TakeoffState::ReadyForTakeoff);
        assert_eq!(snap.auto_mode, Some(AutoMode::Land));
        assert!(snap.land_state.landed && sim.touching_ground());
        let [x, y, z] = sim.state().com_m;
        let land_error = [x.hypot(y), z - start];
        assert!(land_error[0] < HOLD_TOLERANCE_M && land_error[1].abs() <= LANDED_TOLERANCE_M, "{land_error:?}");
        eprintln!("quad errors [XY, Z] m: hold={hold_error:?}, land={land_error:?}; detector steps={transitions:?}");
        sim.state_hash_with(&controller.hash_words())
    };
    assert_eq!(run(), run());
}

/// Landing with every rotor airflow effect the app enables (detailed-physics.ts).
/// Cutting the thrust can tip a legless frame onto the ground fast enough to clear
/// the landed flags (over 50 deg/s). Land must then detect the ground again.
#[test]
fn land_with_rotor_airflow_detects_the_ground_again_after_tipping() {
    use crate::rotor_aero::{Blade, PropData, RotorAero};
    let aero = RotorAero {
        radius_m: 0.1651, advance_ratio: Some(PropData::ApcSf10x47), pitch_to_diameter: Some(4.4 / 13.0),
        rotor_drag_ns_per_m_rad: None, blade: Some(Blade { solidity: 0.125, lift_slope_per_rad: 5.73 }),
        dynamic_inflow: true, forward_flight: false, descent: true, coaxial: true, ceiling: true, wall: true, interaction: true,
    };
    for (name, rotor_aero) in [
        ("airflow off", None), ("airflow on", Some(aero)),
        ("forward flight on", Some(RotorAero { forward_flight: true, ..aero })),
    ] {
        let (mut sim, mut controller, start) = ground_fixture_with(1.0, rotor_aero);
        let takeoff = TakeoffParams::default();
        for _ in 0..ticks(&sim, takeoff.mpc_spoolup_time + takeoff.mpc_tko_ramp_t + 10.0) {
            controller.step(&mut sim, FlightCommand::Takeoff { altitude_m: None }).unwrap();
        }
        assert!(sim.state().com_m[2] - start > 2.0, "{name}: never took off");
        let wait_for_landed = |sim: &mut Simulation, controller: &mut FlightLoop, seconds: f64| {
            (0..ticks(sim, seconds)).any(|_| {
                controller.step(sim, FlightCommand::Land).unwrap();
                controller.last_step().unwrap().land_state.landed
            })
        };
        assert!(wait_for_landed(&mut sim, &mut controller, 10.0), "{name}: never landed");

        // Tip the frame faster than the detector allows across two of its callbacks.
        for _ in 0..ticks(&sim, 2.0 * ESTIMATE_INTERVAL_S) {
            sim.set_velocity(Vector::ZERO, Vector::X * 180.0_f64.to_radians());
            controller.step(&mut sim, FlightCommand::Land).unwrap();
        }
        let tipped = controller.last_step().unwrap();
        assert!(!tipped.land_state.landed && !tipped.land_state.maybe_landed, "{name}: {:?}", tipped.land_state);

        // Three detector stages of LNDMC_TRIG_TIME / 3 each, plus time to settle.
        assert!(wait_for_landed(&mut sim, &mut controller, 3.0), "{name}: stuck at {:?}", controller.last_step());
        // The descent setpoint must not restart the motors.
        let snap = controller.last_step().unwrap();
        assert_eq!(snap.takeoff_state, TakeoffState::ReadyForTakeoff);
        assert_eq!(snap.acceleration_setpoint, [0.0, 0.0, CUT_THRUST_ACCEL_UP]);
        assert!(sim.touching_ground(), "{name}");
    }
}

#[test]
fn airborne_estimation_replays_the_same_hash() {
    let replay = || {
        let (mut sim, mut controller, _) = hover_fixture(true, SimConfig::default());
        for _ in 0..(10.0 / sim.config().dt_s).round() as usize {
            controller.step(&mut sim, FlightCommand::Position(Sticks::default())).unwrap();
        }
        let estimate = controller.hover_thrust_estimate();
        assert!(estimate.valid);
        (sim.state_hash_with(&controller.flight().hash_words()), estimate)
    };
    assert_eq!(replay(), replay());
}

#[test]
fn last_step_reports_resolved_setpoints_and_the_active_mode() {
    use super::FlightMode;

    let (mut sim, mut controller, _) = hover_fixture(true, SimConfig::default());
    assert!(controller.last_step().is_none());
    controller.step(&mut sim, FlightCommand::Altitude(Sticks::default())).unwrap();
    let snapshot = controller.last_step().unwrap();
    assert_eq!(snapshot.mode, FlightMode::Altitude);
    assert_eq!(snapshot.takeoff_state, TakeoffState::Flight);
    assert_eq!(snapshot.tilt_limit_rad, controller.position.gains().mpc_tiltmax_air.to_radians());
    assert!(!snapshot.land_state.landed);
    assert!(snapshot.position_setpoint[..2].iter().all(|v| v.is_nan()));
    assert!(snapshot.position_setpoint[2].is_finite());
    assert_eq!(
        snapshot.velocity_setpoint.map(f64::to_bits),
        controller.velocity_feedback.unwrap().map(f64::to_bits),
    );
    assert!(snapshot.acceleration_setpoint.iter().all(|v| v.is_finite()));
    assert_eq!(snapshot.velocity_integral, controller.position.velocity_integral());
    assert_eq!(snapshot.hover_thrust, controller.hover_thrust_estimate());
    assert_eq!(snapshot.saturation.positive, controller.saturation.positive);
    assert_eq!(snapshot.saturation.negative, controller.saturation.negative);

    controller.step(&mut sim, FlightCommand::Stabilized(Sticks::default())).unwrap();
    let snapshot = controller.last_step().unwrap();
    assert_eq!(snapshot.mode, FlightMode::Stabilized);
    assert!(snapshot.position_setpoint.iter().chain(&snapshot.velocity_setpoint)
        .chain(&snapshot.acceleration_setpoint).all(|v| v.is_nan()));
}

#[test]
fn estimator_refuses_an_indivisible_step_before_advancing() {
    let config = SimConfig { dt_s: ESTIMATE_INTERVAL_S * 2.0 / 3.0, ..SimConfig::default() };
    let (mut sim, mut controller, _) = hover_fixture(true, config);
    let before = sim.state_hash();
    assert!(controller.step(&mut sim, FlightCommand::Position(Sticks::default())).unwrap_err().contains("divide"));
    assert_eq!(before, sim.state_hash());
}

#[test]
fn noise_free_gyro_flies_the_independent_filter_feedback() {
    use crate::gyro_filters::{GyroFilterConfig, RateFeedback};
    use crate::sensors::{ImuConfig, SensorConfig, Sensors};
    use std::f64::consts::{PI, SQRT_2, TAU};

    let config = SimConfig::default();
    let (mut sim, mut loop_, collective) = hover_fixture(false, config);
    let (mut reference_sim, mut reference_loop, _) = hover_fixture(false, config);
    // PX4 defaults (physics.v1.json:1540–1562), no notches or sensor effects.
    let (rate_cutoff, accel_cutoff) = (40.0, 30.0);
    let mut sensors = Sensors::new(0, SensorConfig {
        gyro: Some(ImuConfig {
            noise_sigma: 0.0, vibration_sigma: 0.0, bias: [0.0; 3], random_walk: 0.0,
            delay_steps: 0, range: None,
        }),
        fly_on_gyro: Some(GyroFilterConfig {
            gyro_cutoff_hz: rate_cutoff, dgyro_cutoff_hz: accel_cutoff, notch0: None, notch1: None,
        }),
        ..Default::default()
    }).unwrap();
    sensors.observe(sim.state(), config);

    // Independently evaluate the transfer function in direct form I in f64.
    let g = (PI * f64::from(rate_cutoff) * config.dt_s).tan();
    let norm = 1.0 + SQRT_2 * g + g * g;
    let b = g * g / norm;
    let a1 = 2.0 * (g * g - 1.0) / norm;
    let a2 = (1.0 - SQRT_2 * g + g * g) / norm;
    let alpha = 1.0 / (1.0 + 1.0 / (TAU * f64::from(accel_cutoff) * config.dt_s));
    let mut x = [reference_sim.state().angular_velocity_body_radps; 2];
    let mut y = x;
    let mut acceleration = [0.0; 3];
    // Same 10°/s roll excitation as step_test/tests.rs:40–47.
    let demand = 10.0_f64.to_radians();
    let command = FlightCommand::Rates { body_radps: [demand, 0.0, 0.0], collective };

    for step in 0..500 {
        let observed = sensors.rate_feedback().unwrap();
        assert_eq!(observed.from_gyro, step > 0);
        for axis in 0..3 {
            assert!((observed.rate_radps[axis] - y[0][axis]).abs() < 2e-5);
            assert!((observed.acceleration_radps2[axis] - acceleration[axis]).abs() < 2e-4);
        }
        let mut actual = [0.0; 4];
        loop_.step_with_rate_feedback(&mut sim, command, Some(observed), |_, commands, _| actual.copy_from_slice(commands)).unwrap();
        let expected = RateFeedback { rate_radps: y[0], acceleration_radps2: acceleration, from_gyro: step > 0 };
        reference_loop.step_with_rate_feedback(&mut reference_sim, command, Some(expected), |_, commands, _| {
            for (a, b) in actual.into_iter().zip(commands) {
                assert!((a - b).abs() < 2e-5);
            }
        }).unwrap();
        let input = reference_sim.state().angular_velocity_body_radps;
        let output = if step == 0 {
            x = [input; 2];
            y = x;
            input
        } else {
            std::array::from_fn(|a| b * (input[a] + 2.0 * x[0][a] + x[1][a]) - a1 * y[0][a] - a2 * y[1][a])
        };
        for a in 0..3 {
            acceleration[a] += alpha * ((output[a] - y[0][a]) / config.dt_s - acceleration[a]);
        }
        x = [input, x[0]];
        y = [output, y[0]];
        sensors.observe(sim.state(), config);
    }
}

/// A tip after touchdown can clear the landed flags while the thrust stays cut.
/// Return must then end on the ground, both when it is requested in that moment
/// away from home and when its own landing is the one that tipped.
#[test]
fn return_after_a_tipped_landing_stays_down_and_finds_the_ground() {
    for (first, name) in [(FlightCommand::Land, "Land then Return"), (FlightCommand::Return, "Return throughout")] {
        let (mut sim, mut controller, start) = ground_fixture(1.0);
        for _ in 0..ticks(&sim, 14.0) {
            controller.step(&mut sim, FlightCommand::Takeoff { altitude_m: None }).unwrap();
        }
        for _ in 0..ticks(&sim, 3.0) {
            controller.step(&mut sim, FlightCommand::Position(Sticks { forward: 1.0, ..Default::default() })).unwrap();
        }
        for _ in 0..ticks(&sim, 4.0) {
            controller.step(&mut sim, FlightCommand::Hold).unwrap();
        }
        assert!(sim.state().com_m[0] > 5.0, "{name}: still at home");
        assert!((0..ticks(&sim, 60.0)).any(|_| {
            controller.step(&mut sim, first).unwrap();
            controller.last_step().unwrap().land_state.landed
        }), "{name}: never landed");
        for _ in 0..ticks(&sim, 2.0 * ESTIMATE_INTERVAL_S) {
            sim.set_velocity(Vector::ZERO, Vector::X * 180.0_f64.to_radians());
            controller.step(&mut sim, first).unwrap();
        }
        assert!(!controller.last_step().unwrap().land_state.landed, "{name}: the tip did not clear landed");

        for _ in 0..ticks(&sim, 5.0) {
            controller.step(&mut sim, FlightCommand::Return).unwrap();
            let snap = controller.last_step().unwrap();
            assert_eq!(snap.acceleration_setpoint, [0.0, 0.0, CUT_THRUST_ACCEL_UP], "{name}");
            assert!(sim.state().com_m[2] - start < 0.05, "{name}: left the ground");
        }
        let snap = controller.last_step().unwrap();
        assert!(snap.land_state.landed, "{name}: stuck at {:?} {:?}", snap.return_state, snap.land_state);
        assert_eq!(snap.return_state, Some(crate::auto_modes::ReturnState::Landed), "{name}");
        assert_eq!(snap.takeoff_state, TakeoffState::ReadyForTakeoff, "{name}");
    }
}

//! Replay a logged duty trace through the production electrical + rotor integrator.
//! Input is a JSON vehicle load line then LE f64 rows [time_s, duty x 4].
//! Output is [instantaneous pack V, A, integrated C] on the same sample clock.
use engine_core::{propulsion::Propulsion, vehicle::Vehicle};
use serde_json::Value;
use std::io::{self, BufRead, Read, Write};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = io::stdin().lock();
    let mut header = String::new();
    input.read_line(&mut header)?;
    let load: Value = serde_json::from_str(&header)?;
    let vehicle = Vehicle::from_json(load["vehicle"].clone()).map_err(|e| format!("{e:?}"))?;
    let prop = Propulsion::from_json(load["propulsion"].clone(), &vehicle.definition)
        .map_err(|e| format!("{e:?}"))?;
    if prop.motors.len() != 4 {
        return Err("expected four motors".into());
    }
    let mut state = prop.rest();
    let mut output = io::BufWriter::new(io::stdout().lock());
    let mut previous = None;
    let mut duty = [0.; 4];
    while !input.fill_buf()?.is_empty() {
        let mut row = [0.; 5];
        for v in &mut row {
            let mut bytes = [0u8; 8];
            input.read_exact(&mut bytes)?;
            *v = f64::from_le_bytes(bytes);
        }
        if !row[1..].iter().all(|d| (0.0..=1.0).contains(d)) {
            return Err("invalid duty".into());
        }
        if let Some(t) = previous {
            let dt: f64 = row[0] - t;
            if !(dt > 0.0 && dt <= 0.005) {
                return Err("invalid interval".into());
            }
            let steps = (dt / 0.001).ceil() as usize;
            for _ in 0..steps {
                prop.step(&mut state, &duty, dt / steps as f64);
            }
        } else if row[0] != 0. {
            return Err("missing time origin".into());
        }
        previous = Some(row[0]);
        duty.copy_from_slice(&row[1..]);
        for value in [
            prop.pack_voltage(&state.omega, &duty),
            prop.pack_current(&state.omega, &duty),
            state.charge_used_c,
        ] {
            if !value.is_finite() {
                return Err("non-finite prediction".into());
            }
            output.write_all(&value.to_le_bytes())?;
        }
    }
    if previous.is_none() {
        return Err("empty trace".into());
    }
    output.flush()?;
    Ok(())
}

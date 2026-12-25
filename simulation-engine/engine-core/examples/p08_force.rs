//! One continuous NeuroBEM segment as little-endian f64 records. Inputs are
//! four shaft speeds, three FLU velocity and three FLU rate components. Each
//! output pair contains the specific force and a 0/1 range-membership flag.
use engine_core::neurobem::RotorModel;
use std::io::{self, Read, Write};

fn replay<const HISTORY: bool>() -> Result<(), String> {
    const WIDTH: usize = 10 * 8;
    const MAX: usize = 100_000 * WIDTH;
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take((MAX + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.is_empty() || bytes.len() > MAX || bytes.len() % WIDTH != 0 {
        return Err("Expected a complete segment with 1 to 100000 samples".into());
    }
    let mut model = RotorModel::<HISTORY>::calibrated();
    let mut output = Vec::with_capacity(bytes.len() / 5);
    for row in bytes.chunks_exact(WIDTH) {
        let mut values = row
            .chunks_exact(8)
            .map(|b| f64::from_le_bytes(b.try_into().unwrap()));
        let (load, inside) = model.replay_400hz(
            std::array::from_fn(|_| values.next().unwrap()),
            std::array::from_fn(|_| values.next().unwrap()),
            std::array::from_fn(|_| values.next().unwrap()),
        )?;
        output.extend_from_slice(&load.to_le_bytes());
        output.extend_from_slice(&f64::from(u8::from(inside)).to_le_bytes());
    }
    io::stdout()
        .lock()
        .write_all(&output)
        .map_err(|e| e.to_string())
}

fn main() -> Result<(), String> {
    match std::env::args().skip(1).collect::<Vec<_>>().as_slice() {
        [] => replay::<false>(),
        [a] if a == "--history" => replay::<true>(),
        _ => Err("Usage: p08_force [--history]".into()),
    }
}

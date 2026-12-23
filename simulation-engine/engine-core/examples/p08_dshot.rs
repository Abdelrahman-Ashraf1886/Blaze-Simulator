//! Replay one segment of [dt_seconds, terminal_V, DShot codes 0..3] rows.
//! Input/output are little-endian f64. Output is four shaft speeds per row.
use engine_core::neurobem_dshot::DshotResponse;
use std::io::{self, Read, Write};
fn main() -> Result<(), String> {
    const WIDTH: usize = 6 * 8;
    const LIMIT: usize = 500_000 * WIDTH;
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.is_empty() || bytes.len() > LIMIT || bytes.len() % WIDTH != 0 {
        return Err("Expected one regular Blackbox recording".into());
    }
    let mut model = DshotResponse::calibrated();
    let mut output = Vec::new();
    for row in bytes.chunks_exact(WIDTH) {
        let mut words = row
            .chunks_exact(8)
            .map(|b| f64::from_le_bytes(b.try_into().unwrap()));
        let [dt, v, c0, c1, c2, c3] = std::array::from_fn(|_| words.next().unwrap());
        let codes = [c0, c1, c2, c3];
        if codes.iter().any(|&x| f64::from(x as u16) != x) {
            return Err("Invalid DShot code".into());
        }
        for y in model.replay(codes.map(|c| c as u16), v, dt)? {
            output.extend_from_slice(&y.to_le_bytes())
        }
    }
    io::stdout()
        .lock()
        .write_all(&output)
        .map_err(|e| e.to_string())
}

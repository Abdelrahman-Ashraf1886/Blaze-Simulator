//! Reproduce T01.3 and export capture deadlines for plotting.
use alamein_contract::clock::{Clock, DEFAULT_STEP_NS};
use std::io::{self, Write};

fn main() -> io::Result<()> {
    let mut clock = Clock::new(1, DEFAULT_STEP_NS).unwrap();
    let mut out = io::BufWriter::new(io::stdout().lock());
    writeln!(out, "frame,tick,sim_ns,ideal_ns,delay_ns")?;
    let mut frames = 0;
    for _ in 0..60_000 {
        let stamp = clock.advance().unwrap();
        if let Some(frame) = clock.due(30, 1).unwrap() {
            // Round only for printing. Scheduling uses integer arithmetic.
            let ideal = frame as f64 * 1e9 / 30.0;
            let delay = stamp.time_ns as f64 - ideal;
            writeln!(
                out,
                "{frame},{},{},{ideal:.3},{delay:.3}",
                stamp.tick, stamp.time_ns
            )?;
            frames += 1;
        }
    }
    assert_eq!(frames, 1800);
    out.flush()
}

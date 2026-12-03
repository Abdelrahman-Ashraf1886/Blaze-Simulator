//! `drone-engine` sidecar entry point. See `protocol.rs` for the wire format.

#[cfg(feature = "autopilot")]
mod autopilot;
mod engine;
mod flight_session;
mod flight_environment;
mod protocol;
mod scenario_run;
mod step_test_run;
mod telemetry;

use protocol::{parse_request, PROTOCOL_VERSION};
use std::io::{self, BufRead, Write};

fn main() {
    #[cfg(feature = "autopilot")]
    let mut args = std::env::args_os().skip(1);
    #[cfg(feature = "autopilot")]
    if args.next().is_some_and(|arg| arg == "--autopilot") {
        if let Err(error) = autopilot::run(args) {
            eprintln!("Autopilot simulation: {error}");
            std::process::exit(1);
        }
        return;
    }
    let mut engine = engine::Engine::new();
    let stdin = io::stdin();
    let mut stdout = io::stdout().lock();
    eprintln!("drone-engine {} started (protocol v{PROTOCOL_VERSION})", engine_core::ENGINE_VERSION);

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let (response, stop) = match parse_request(&line) {
            Err(error) => (error, false),
            Ok(req) => engine.handle(req, line),
        };
        if writeln!(stdout, "{}", response.into_line()).and_then(|_| stdout.flush()).is_err() {
            break; // host closed the pipe
        }
        if stop {
            break;
        }
    }
    eprintln!("drone-engine exiting");
}

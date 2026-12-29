//! S04 open-loop estimator experiment. Run through scripts/validation/s04_sensors.py.
#[path = "s04/filter.rs"]
mod filter;
#[path = "s04/route.rs"]
mod route;

use engine_core::{sensors::p05::{Config, Event, Mode, Reading, Suite}, sim::SimConfig};
use filter::{Filter, Innovation, Notice, Profile, Thresholds, Q, V, wrap};
use rapier3d_f64::na::{Quaternion, UnitQuaternion};
use route::Route;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io::{self, Read}, sync::atomic::{AtomicUsize, Ordering}, thread};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Protocol {
    tuning_seeds: Vec<u32>,
    evaluation_seeds: Vec<u32>,
    false_alarm_seeds: Vec<u32>,
    named_seeds: Vec<u32>,
    representative_seed: u32,
    fault_free_modes: Vec<String>,
    fault_modes: Vec<String>,
    hover_ms: u64,
    route_ms: u64,
    tail_ms: u64,
    bench_seeds: u32,
    receiver_limit_m: f64,
    rtk_limit_m: f64,
    recovery_hold_ms: u64,
    recovery_limits: std::collections::BTreeMap<String, [f64; 3]>,
    candidates: Vec<Thresholds>,
    consistency: Consistency,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Consistency {
    nees95: [f64; 2],
    nis3_95: [f64; 2],
    nis1_95: [f64; 2],
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    kind: String,
    severity: String,
    start_ms: u64,
    end_ms: u64,
    faults: Vec<Value>,
    gnss_outage_ms: Option<[u64; 3]>,
}

#[derive(Clone, Copy)]
struct Job<'a> {
    mode: &'a str,
    seed: u32,
    case: Option<&'a Case>,
    trace: bool,
}

#[derive(Clone, Copy, Default, Serialize)]
struct Moments {
    n: u64,
    sum: f64,
    inside: u64,
}
impl Moments {
    fn add(&mut self, value: f64, bounds: [f64; 2]) {
        assert!(value.is_finite(), "filter covariance is not positive definite");
        self.n += 1;
        self.sum += value;
        self.inside += u64::from(bounds[0] <= value && value <= bounds[1]);
    }
}

#[derive(Serialize)]
struct ErrorRow {
    sample_ms: u64,
    receipt_ms: u64,
    position_m: f64,
    velocity_mps: f64,
    yaw_deg: f64,
}

#[derive(Serialize)]
struct Slot {
    slot_ms: u64,
    sample_ms: Option<u64>,
    delivery_ms: Option<u64>,
    device_us: Option<i64>,
    status: &'static str,
    position_enu_m: Option<[f64; 3]>,
}

#[derive(Serialize)]
struct ResultRow<'a> {
    mode: &'a str,
    seed: u32,
    kind: &'a str,
    severity: &'a str,
    post: [f64; 3],
    final_error: [f64; 3],
    recovery_ms: Option<u64>,
    peaks: [f64; 3],
    horizontal_wander_m: f64,
    exposure_h: f64,
    alarm_episodes: usize,
    notices: Vec<Notice>,
    nis: [Moments; 4],
    nees: Moments,
    errors: Vec<ErrorRow>,
    innovations: Vec<Innovation>,
    gps: Vec<Slot>,
}

fn run<'a>(p: &Protocol, route: &Route, thresholds: Thresholds, job: Job<'a>) -> ResultRow<'a> {
    let case = job.case;
    let mut suite = Suite::new(serde_json::from_value::<Config>(json!({
        "mode": job.mode, "seed": job.seed, "faults": case.map_or(&[][..], |c| c.faults.as_slice())
    })).unwrap(), 0.);
    if let Some(outage) = case.and_then(|c| c.gnss_outage_ms) {
        suite.set_gnss_outage(outage).unwrap();
    }
    let profile = Profile::p05();
    let mut filter = Filter::new(profile, thresholds);
    let mut events = Vec::new();
    let mut result = ResultRow {
        mode: job.mode, seed: job.seed, kind: case.map_or("nominal", |c| &c.kind),
        severity: case.map_or("", |c| &c.severity), post: [0.; 3], final_error: [0.; 3], recovery_ms: None,
        peaks: [0.; 3], horizontal_wander_m: 0., exposure_h: 0., alarm_episodes: 0,
        notices: Vec::new(), nis: [Moments::default(); 4], nees: Moments::default(),
        errors: Vec::new(), innovations: Vec::new(), gps: Vec::new(),
    };
    let last = route.states.len() - 1;
    let mut recovered = None;
    let mut offset0 = None;
    let start = case.map_or(p.hover_ms, |c| c.start_ms);
    let end = case.map_or(p.hover_ms + p.route_ms, |c| c.end_ms);
    let limits = p.recovery_limits.get(job.mode);
    for tick in (4..=last).step_by(4) {
        let now = tick as u64;
        suite.observe(route.states[tick - 1], route.states[tick], SimConfig::default(), route.current_a[tick], None);
        events.clear();
        suite.drain(now, &mut events);
        let local_trace = job.trace && (case.is_none() || (start.saturating_sub(4000)..=end+16000).contains(&now));
        if local_trace && now % 100 == 80 {
            let source = events.iter().find(|e| matches!(e.reading, Reading::Gnss { .. }));
            result.gps.push(gps_slot(now - 80, source));
        }
        filter.deliver(now, &events);
        for n in filter.innovations.drain(..) {
            if n.sample_ms >= 12000 && n.sample_ms % 2000 == 0 && case.is_none() {
                let bounds = if n.channel < 2 { p.consistency.nis3_95 } else { p.consistency.nis1_95 };
                result.nis[n.channel].add(n.nis, bounds);
            }
            if local_trace && (n.channel < 2 || n.sample_ms % 200 == 0) { result.innovations.push(n); }
        }
        let t = filter.state_ms;
        let Some(state) = &filter.state else { continue; };
        if !t.is_multiple_of(100) { continue; }
        let truth = route.states[t as usize];
        let [x,y,z,w] = truth.quaternion;
        let q: Q = UnitQuaternion::from_quaternion(Quaternion::new(w,x,y,z));
        let arm = q * profile.imu_mount();
        let pos = V::from(truth.position_m) + arm;
        let vel = V::from(truth.linear_velocity_mps) + V::from(truth.angular_velocity_radps).cross(&arm);
        let offset = state.p - pos;
        let error = [offset.norm(), (state.v - vel).norm(), wrap(state.q.euler_angles().2 - q.euler_angles().2).abs().to_degrees()];
        if t == p.hover_ms { offset0 = Some(offset); }
        if let Some(first) = offset0 {
            if t < p.hover_ms + p.route_ms {
                let d = offset - first;
                result.horizontal_wander_m = result.horizontal_wander_m.max(d.x.abs().max(d.y.abs()));
            }
        }
        if (start..end).contains(&t) {
            for (peak, e) in result.peaks.iter_mut().zip(error) { *peak = peak.max(e); }
        }
        if t >= end {
            for (peak, e) in result.post.iter_mut().zip(error) { *peak = peak.max(e); }
            result.final_error = error;
        }
        if case.is_some() && t >= end && result.recovery_ms.is_none() {
            if limits.is_some_and(|l| error.iter().zip(l).all(|(e, limit)| e < limit)) {
                let since = *recovered.get_or_insert(now);
                if now - since >= p.recovery_hold_ms { result.recovery_ms = Some(since - end); }
            } else { recovered = None; }
        }
        if t >= 12000 && t % 2000 == 0 && case.is_none() {
            result.nees.add(state.kinematic_nees(q, vel, pos), p.consistency.nees95);
        }
        if job.trace && t + 4000 >= start && (t % 500 == 0 || (t >= end && t <= end+4000)) {
            result.errors.push(ErrorRow { sample_ms: t, receipt_ms: now, position_m: error[0],
                velocity_mps: error[1], yaw_deg: error[2] });
        }
    }
    assert!(filter.state.is_some());
    let alarm = |n: &&Notice| n.action == "rejected" || n.action == "coasted";
    result.exposure_h = (last as f64 - 2000.) / 3.6e6;
    result.alarm_episodes = filter.notices.iter().filter(alarm).count();
    result.notices = filter.notices;
    result
}

fn gps_slot(t: u64, source: Option<&Event>) -> Slot {
    let Some(e) = source else {
        return Slot { slot_ms: t, sample_ms: None, delivery_ms: None, device_us: None, status: "dropped", position_enu_m: None };
    };
    let Reading::Gnss { fix, .. } = e.reading else { unreachable!() };
    let status = if e.sample_ms < t { "held" } else if fix.is_none() { "no fix" } else { "received" };
    Slot { slot_ms: t, sample_ms: Some(e.sample_ms), delivery_ms: Some(e.delivery_ms), device_us: Some(e.device_us),
        status, position_enu_m: fix.map(|f| f.position_enu_m) }
}

fn parallel<T: Send>(count: usize, workers: usize, execute: impl Fn(usize) -> T + Sync) -> Vec<T> {
    let cursor = AtomicUsize::new(0);
    thread::scope(|scope| {
        let handles: Vec<_> = (0..workers.min(count)).map(|_| scope.spawn(|| {
            let mut rows = Vec::new();
            loop {
                let i = cursor.fetch_add(1, Ordering::Relaxed);
                if i >= count { break; }
                rows.push((i, execute(i)));
            }
            rows
        })).collect();
        let mut rows: Vec<_> = handles.into_iter().flat_map(|h| h.join().unwrap()).collect();
        rows.sort_unstable_by_key(|(i, _)| *i);
        rows.into_iter().map(|(_, r)| r).collect()
    })
}

fn bench(mode: Mode, seeds: u32, limit: f64, workers: usize) -> Value {
    let eyes = parallel(seeds as usize, workers, |seed| {
        let mut s = Suite::new(Config::new(mode, seed as u32), 0.);
        let mut row = Vec::new();
        let read = |s: &mut Suite, row: &mut Vec<Event>, ms| {
            s.observe_gnss(ms, [-150., 100., 1.], [0.; 3]);
            s.drain(ms + 80, row);
            let Reading::Gnss { fix: Some(f), .. } = row.pop().unwrap().reading else { panic!("missing open sky fix") };
            f.position_enu_m
        };
        let first = read(&mut s, &mut row, 100);
        let mut peak = [0_f64; 2];
        let mut end = [0.; 2];
        for ms in (200..=96100).step_by(100) {
            let fix = read(&mut s, &mut row, ms);
            for i in 0..2 {
                end[i] = fix[i] - first[i];
                peak[i] = peak[i].max(end[i].abs());
            }
        }
        (end, peak)
    });
    let n = f64::from(seeds) * 2.;
    let endpoint = eyes.iter().flat_map(|(e, _)| e).filter(|d| d.abs() >= limit).count();
    let peak = eyes.iter().flat_map(|(_, p)| p).filter(|d| d.abs() >= limit).count();
    let rms = (eyes.iter().flat_map(|(e, _)| e).map(|d| d*d).sum::<f64>() / n).sqrt();
    json!({"firstSeed": 0, "lastSeed": seeds-1, "axes": n as u64, "limitM": limit,
        "endpointExceedances": endpoint, "endpointRate": endpoint as f64 / n,
        "endpointRmsM": rms, "peakExceedances": peak, "peakRate": peak as f64 / n})
}

fn nominal<'a>(modes: &'a [String], seeds: &[u32], trace: bool) -> Vec<Job<'a>> {
    modes.iter().flat_map(|mode| seeds.iter().map(move |&seed| Job { mode, seed, case: None, trace })).collect()
}

fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let workers = args[1].parse::<usize>().unwrap().clamp(1, 6);
    let mut source = String::new();
    io::stdin().read_to_string(&mut source).unwrap();
    let p: Protocol = serde_json::from_str(&source).unwrap();
    let route = Route::fly(p.hover_ms, p.route_ms, p.tail_ms);
    let output = match args[0].as_str() {
        "tune" => {
            let jobs = nominal(&p.fault_free_modes, &p.tuning_seeds, false);
            let rows = parallel(p.candidates.len() * jobs.len(), workers, |i| {
                let r = run(&p, &route, p.candidates[i / jobs.len()], jobs[i % jobs.len()]);
                json!({"candidate": i / jobs.len(), "result": r})
            });
            json!(rows)
        }
        "validate" => {
            filter::check_jacobians();
            let tuning: usize = args[2].parse().unwrap();
            let jobs = nominal(&p.fault_free_modes, &p.false_alarm_seeds, false);
            json!(parallel(jobs.len(), workers, |i| run(&p, &route, p.candidates[tuning], jobs[i])))
        }
        "score" => {
            let tuning: usize = args[2].parse().unwrap();
            let mut jobs = nominal(&p.fault_modes, &p.named_seeds, false);
            jobs.extend(nominal(&p.fault_modes, &p.evaluation_seeds, false));
            for mode in &p.fault_modes {
                for case in &p.cases {
                    jobs.extend(p.evaluation_seeds.iter().map(|&seed| Job { mode, seed, case: Some(case), trace: false }));
                    if case.severity != "low" || case.kind == "dropout" {
                        jobs.push(Job { mode, seed: p.representative_seed, case: Some(case), trace: true });
                    }
                }
            }
            let rows = parallel(jobs.len(), workers, |i| run(&p, &route, p.candidates[tuning], jobs[i]));
            let receiver = bench(Mode::Receiver, p.bench_seeds, p.receiver_limit_m, workers);
            let rtk = bench(Mode::Rtk, p.bench_seeds, p.rtk_limit_m, workers);
            json!({"rows": rows, "receiverBench": receiver, "rtkBench": rtk, "peakPlantTrackingM": route.peak_tracking_m})
        }
        other => panic!("unknown S04 stage {other}"),
    };
    serde_json::to_writer(io::stdout().lock(), &output).unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_42_recovers_from_inertial_faults_and_outage_in_both_modes() {
        let p: Protocol = serde_json::from_str(include_str!(
            "../../../documentation/validation/S04/protocol.json"
        )).unwrap();
        let route = Route::fly(p.hover_ms, p.route_ms, p.tail_ms);
        for mode in &p.fault_modes {
            for case in &p.cases {
                if !matches!(case.kind.as_str(), "imuClipping" | "vibration" | "legacyOutage") { continue; }
                for &thresholds in &p.candidates {
                    let job = Job { mode, seed: 42, case: Some(case), trace: false };
                    let r = run(&p, &route, thresholds, job);
                    let limits = p.recovery_limits[mode];
                    assert!(r.recovery_ms.is_some_and(|ms| ms <= 10000) && r.post[0] <= 10.
                        && r.final_error.iter().zip(limits).all(|(e, limit)| *e < limit),
                        "{mode} {} {} recovery={:?} post={:?} final={:?}",
                        case.kind, case.severity, r.recovery_ms, r.post, r.final_error);
                }
            }
        }
    }
}

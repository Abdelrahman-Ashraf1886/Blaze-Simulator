//! Coupled ESC taps on a passive distribution board at one copper temperature.
//! Z maps signed ESC input currents (A) to combined rail drops (V).
//! Motor order here is propulsion order, regardless of vehicle order.
use super::{Propulsion, Supply};
use serde::Deserialize;

const MAX: usize = 8;
type Matrix = [[f64; MAX]; MAX];

pub(super) fn deserialize<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<Vec<f64>>>, D::Error> {
    Vec::<Vec<f64>>::deserialize(d).map(Some)
}

// In-place Cholesky. The matrix is small enough to keep on the stack.
fn factor(a: &mut Matrix, n: usize, relative_floor: f64) -> bool {
    for i in 0..n {
        for j in 0..=i {
            let mut v = a[i][j];
            for k in 0..j {
                v -= a[i][k] * a[j][k];
            }
            if i == j {
                if !v.is_finite() || v <= relative_floor * a[i][i] {
                    return false;
                }
                a[i][j] = v.sqrt();
            } else {
                a[i][j] = v / a[j][j];
            }
        }
    }
    true
}

pub(super) fn valid(z: &[Vec<f64>], n: usize) -> bool {
    if !(2..=MAX).contains(&n) || z.len() != n || z.iter().any(|row| row.len() != n) {
        return false;
    }
    let mut a = [[0.; MAX]; MAX];
    for i in 0..n {
        for j in 0..n {
            let v = z[i][j];
            if !v.is_finite() || v < 0. || v != z[j][i] || v > z[i][i].min(z[j][j]) {
                return false;
            }
            a[i][j] = v;
        }
    }
    factor(&mut a, n, 1e-10)
}

impl Propulsion {
    // Rm Im + D (Rpack 11' + Z) D Im = D Voc - back_emf.
    // Solve for winding currents, so zero duty never requires division by
    // zero. Signed supply currents D Im also cover regenerative braking.
    /// `copper` multiplies all of Z: every entry is a sum of copper segment
    /// resistances, so one board temperature scales them alike.
    pub(super) fn coupled(&self, z: &[Vec<f64>], w: &[f64], duty: &[f64], copper: f64) -> Supply {
        let n = z.len();
        let pack = self.battery;
        let mut a = [[0.; MAX]; MAX];
        let mut im = [0.; MAX];
        let d = |i: usize| duty.get(i).copied().unwrap_or(0.);
        for (i, m) in self.motors.iter().enumerate() {
            im[i] = d(i) * pack.open_circuit_voltage_v - w.get(i).copied().unwrap_or(0.) / m.kv;
            for j in 0..=i {
                a[i][j] = d(i) * (pack.internal_resistance_ohm + z[i][j] * copper) * d(j);
            }
            a[i][i] += m.r;
        }
        // Never fall back to a direct pack connection on numerical failure.
        if !factor(&mut a, n, 0.) {
            return Supply {
                bus_v: f64::NAN,
                pack_v: f64::NAN,
                current_a: f64::NAN,
                ports_v: Some([f64::NAN; MAX]),
                loss_w: Some(f64::NAN),
            };
        }
        for i in 0..n {
            for j in 0..i {
                im[i] -= a[i][j] * im[j];
            }
            im[i] /= a[i][i];
        }
        for i in (0..n).rev() {
            for j in i + 1..n {
                im[i] -= a[j][i] * im[j];
            }
            im[i] /= a[i][i];
        }
        for (i, current) in im[..n].iter_mut().enumerate() {
            *current *= d(i);
        }
        let current_a = im[..n].iter().sum::<f64>();
        let pack_v = pack.open_circuit_voltage_v - pack.internal_resistance_ohm * current_a;
        let mut ports = [0.; MAX];
        let mut loss = 0.;
        for (i, row) in z.iter().enumerate() {
            let drop_v: f64 = row.iter().zip(im).map(|(r, amps)| r * copper * amps).sum();
            ports[i] = pack_v - drop_v;
            loss += drop_v * im[i];
        }
        Supply {
            bus_v: ports[..n].iter().copied().fold(f64::INFINITY, f64::min),
            pack_v,
            current_a,
            ports_v: Some(ports),
            loss_w: Some(loss),
        }
    }

    /// Equal command equilibrium for trim and hover. Eliminate the diagonal
    /// series resistance exactly before iterating the other port currents.
    pub(crate) fn steady_ports(&self, z: &[Vec<f64>], throttle: f64) -> Result<Vec<f64>, String> {
        let pack = self.battery;
        let r = pack.internal_resistance_ohm;
        let mut currents = [0.; MAX];
        let mut voltages = vec![0.; z.len()];
        for _ in 0..256 {
            let mut change = 0_f64;
            for (i, m) in self.motors.iter().enumerate() {
                let mut v = pack.open_circuit_voltage_v;
                for (j, &zij) in z[i].iter().enumerate() {
                    if i != j {
                        v -= (r + zij) * currents[j];
                    }
                }
                let e = m.effective_duty(throttle);
                let series = r + z[i][i];
                let effective = e * e * series;
                let vm = e * v.max(0.);
                let omega = m.steady_omega(vm, effective);
                let current = e * (vm - omega / m.kv) / (m.r + effective);
                change = change.max((current - currents[i]).abs());
                currents[i] = current;
                voltages[i] = v - current * series;
            }
            if change < 1e-11 && voltages.iter().all(|&v| v > 0. && v.is_finite()) {
                return Ok(voltages);
            }
        }
        Err("ESC voltage equilibrium did not converge".into())
    }
}

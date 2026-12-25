//! Conditional NeuroBEM DShot response. Use one model for a continuous
//! four-channel log. Requires terminal voltage and armed output codes.
//! See documentation/alamein/dshot-calibration.md for calibration limits.
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    tau_ms: f64,
    weights: [f64; 3],
    min_v_code: [f64; 2],
    max_v_code: [f64; 2],
}

/// One profile of the research airframe. Logged code is not electrical duty.
pub struct DshotResponse {
    profile: Profile,
    omega: Option<[f64; 4]>,
}

impl DshotResponse {
    pub fn calibrated() -> Self {
        let profile = serde_json::from_str(include_str!("../profiles/p08/dshot.json"))
            .expect("embedded DShot calibration");
        Self {
            profile,
            omega: None,
        }
    }

    pub fn reset(&mut self) {
        self.omega = None;
    }

    fn advance(
        &mut self,
        codes: [u16; 4],
        terminal_v: f64,
        dt_s: f64,
        audit: bool,
    ) -> Result<[f64; 4], &'static str> {
        let p = &self.profile;
        if !terminal_v.is_finite()
            || !(0.0..=0.005).contains(&dt_s)
            || dt_s == 0.
            || terminal_v <= 0.
            || codes.iter().any(|c| !(157..=2047).contains(c))
        {
            return Err("Invalid armed rotor input or step");
        }
        if !audit
            && (terminal_v < p.min_v_code[0]
                || terminal_v > p.max_v_code[0]
                || codes
                    .iter()
                    .any(|&c| f64::from(c) < p.min_v_code[1] || f64::from(c) > p.max_v_code[1]))
        {
            return Err("Outside DShot calibration");
        }
        let [a, b, c] = p.weights;
        let target = codes.map(|code| {
            let u = f64::from(code - 48) / 1999.;
            terminal_v * (a + b * u.sqrt() + c * u)
        });
        if target.iter().any(|v| !v.is_finite() || *v < 0.) {
            return Err("Invalid terminal speed");
        }
        let now = self.omega.unwrap_or(target);
        let gamma = (-1000. * dt_s / p.tau_ms).exp();
        self.omega = Some(std::array::from_fn(|i| {
            gamma * now[i] + (1. - gamma) * target[i]
        }));
        Ok(now)
    }

    /// Return the four present speeds (rad/s), then advance over dt_s with
    /// the supplied commands and voltage held constant. Starts in equilibrium.
    /// Invalid or out-of-domain inputs leave the state unchanged.
    pub fn step(
        &mut self,
        codes: [u16; 4],
        terminal_v: f64,
        dt_s: f64,
    ) -> Result<[f64; 4], &'static str> {
        self.advance(codes, terminal_v, dt_s, false)
    }

    /// Scoring only. Retain voltage extrapolations to avoid selection bias.
    pub fn replay(
        &mut self,
        codes: [u16; 4],
        terminal_v: f64,
        dt_s: f64,
    ) -> Result<[f64; 4], &'static str> {
        self.advance(codes, terminal_v, dt_s, true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn present_command_only_affects_the_next_sample() {
        let mut model = DshotResponse::calibrated();
        let initial = model.step([200; 4], 16., 0.001).unwrap();
        let now = model.step([850, 200, 200, 200], 16., 0.002).unwrap();
        let later = model.step([850, 200, 200, 200], 16., 0.001).unwrap();
        assert!((initial[0] - now[0]).abs() < 1e-10);
        assert!(later[0] > now[0]);
        assert!((later[1] - now[1]).abs() < 1e-10);
        model.reset();
        assert_eq!(model.step([200; 4], 16., 0.001).unwrap(), initial);
    }

    #[test]
    fn invalid_inputs_cannot_advance_the_filter() {
        let mut model = DshotResponse::calibrated();
        for (u, v, t) in [
            (0, 16., 0.001),
            (300, 17., 0.001),
            (300, 15., 0.),
            (300, 15., 0.006),
            (300, f64::NAN, 0.001),
        ] {
            assert!(model.step([u; 4], v, t).is_err());
            assert!(model.omega.is_none());
        }
        assert!(model.replay([300; 4], 17., 0.001).is_ok());
    }
}

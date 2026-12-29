use std::fmt;

/// Published or implemented operating bounds. Unknown aircraft-specific
/// envelopes are deliberately absent.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[repr(usize)]
#[serde(rename_all = "camelCase")]
pub enum Effect {
    AdvanceRatio,
    Descent,
    DynamicInflow,
    Coaxial,
    NeighbourHeight,
    Ground,
    Wall,
    Ceiling,
    Throttle,
    ThrottleMap,
    WindShear,
    Dryden,
    CampusWind,
    ForwardFlight,
    RearWake,
}

const EFFECTS: usize = Effect::RearWake as usize + 1;

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct Excursion {
    pub effect: Effect,
    pub value: f64,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub unit: &'static str,
    pub excess: f64,
}

impl fmt::Display for Excursion {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let min = self.min.map_or("-inf".into(), |v| v.to_string());
        let max = self.max.map_or("+inf".into(), |v| v.to_string());
        write!(f, "{:?}: {} {} outside [{min}, {max}] {} (excess {})",
            self.effect, self.value, self.unit, self.unit, self.excess)
    }
}

impl std::error::Error for Excursion {}

#[derive(Clone, Copy, Debug, serde::Serialize)]
pub struct RangeCount {
    /// Number of attempted ticks with at least one excursion for this effect.
    pub steps: u64,
    pub worst: Excursion,
}

#[derive(Debug, Default)]
pub(crate) struct StepRanges {
    touched: u16,
    samples: [Option<Excursion>; EFFECTS],
}

impl StepRanges {
    #[inline]
    pub(crate) fn observe(&mut self, effect: Effect, value: f64, min: f64, max: f64, unit: &'static str) {
        if !(min <= value && value <= max && value.is_finite()) {
            self.observe_outside(effect, value, min, max, unit);
        }
    }

    #[cold]
    #[inline(never)]
    fn observe_outside(&mut self, effect: Effect, value: f64, min: f64, max: f64, unit: &'static str) {
        let excess = if value.is_finite() { (min - value).max(value - max) } else { f64::INFINITY };
        let bit = 1 << effect as usize;
        let slot = &mut self.samples[effect as usize];
        if self.touched & bit == 0 || slot.is_none_or(|past| excess > past.excess) {
            *slot = Some(Excursion {
                effect, value, excess, unit,
                min: min.is_finite().then_some(min), max: max.is_finite().then_some(max),
            });
            self.touched |= bit;
        }
    }
}

#[derive(Debug, Default)]
pub(crate) struct OperatingRanges {
    counts: [Option<RangeCount>; EFFECTS],
    pub(crate) strict: bool,
    pub(crate) stopped: Option<Excursion>,
}

impl OperatingRanges {
    pub(crate) fn counts(&self) -> impl Iterator<Item = &RangeCount> {
        self.counts.iter().flatten()
    }

    #[inline]
    pub(crate) fn record(&mut self, tick: &mut StepRanges) -> Result<bool, Excursion> {
        if tick.touched == 0 {
            return Ok(false);
        }
        self.record_outside(tick)
    }

    #[cold]
    #[inline(never)]
    fn record_outside(&mut self, tick: &mut StepRanges) -> Result<bool, Excursion> {
        let mut touched = std::mem::take(&mut tick.touched);
        let mut first = None;
        while touched != 0 {
            let index = touched.trailing_zeros() as usize;
            touched &= touched - 1;
            let sample = tick.samples[index].expect("each touched effect has a sample");
            first.get_or_insert(sample);
            let count = self.counts[index]
                .get_or_insert(RangeCount { steps: 0, worst: sample });
            count.steps += 1;
            if sample.excess > count.worst.excess {
                count.worst = sample;
            }
        }
        if let Some(sample) = first.filter(|_| self.strict) {
            self.stopped = Some(sample);
            return Err(sample);
        }
        Ok(true)
    }
}


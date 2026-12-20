//! Integer simulation time. Only successful physics steps advance the clock.

pub const DEFAULT_STEP_NS: u64 = 1_000_000;
const NS_PER_SECOND: u128 = 1_000_000_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Stamp {
    pub session: u64,
    pub tick: u64,
    pub time_ns: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    ZeroStep,
    Overflow,
    InvalidRate,
    RateAboveStepFrequency,
    WrongSession,
    WrongTick,
    DuplicateCommand,
    Paused,
    NotPaused,
}

/// One authoritative clock per world. Callers must allocate increasing
/// session IDs and invalidate external queues when a session is replaced.
#[derive(Debug)]
pub struct Clock {
    stamp: Stamp,
    step_ns: u64,
    paused: bool,
    command_seen: bool,
}

impl Clock {
    pub fn new(session: u64, step_ns: u64) -> Result<Self, Error> {
        if step_ns == 0 {
            return Err(Error::ZeroStep);
        }
        Ok(Self {
            stamp: Stamp {
                session,
                tick: 0,
                time_ns: 0,
            },
            step_ns,
            paused: false,
            command_seen: false,
        })
    }

    pub fn stamp(&self) -> Stamp {
        self.stamp
    }

    /// Reset to tick 0, unpaused, with no pending command.
    pub fn reset(&mut self, next_session: u64) -> Result<(), Error> {
        if next_session <= self.stamp.session {
            return Err(Error::WrongSession);
        }
        *self = Self::new(next_session, self.step_ns)?;
        Ok(())
    }

    /// Accept one command for the current tick from the selected controller.
    /// Use separate guards for delayed sensor observations and for renderer ACKs.
    pub fn accept_command(&mut self, incoming: Stamp) -> Result<(), Error> {
        if incoming.session != self.stamp.session {
            return Err(Error::WrongSession);
        }
        if incoming != self.stamp {
            return Err(Error::WrongTick);
        }
        if self.command_seen {
            return Err(Error::DuplicateCommand);
        }
        self.command_seen = true;
        Ok(())
    }

    /// Resolve a post-step sensor reading against the session that produced
    /// the response. Use the ID saved when sending the request, never an ID
    /// inferred from the clock at arrival. A held value may be read again.
    pub fn sensor_stamps(
        &self,
        session: u64,
        acquired: u64,
        delivered: u64,
    ) -> Result<(Stamp, Stamp), Error> {
        if session != self.stamp.session {
            return Err(Error::WrongSession);
        }
        if acquired == 0 || acquired > delivered || delivered > self.stamp.tick {
            return Err(Error::WrongTick);
        }
        // Both ticks are bounded by the current, already checked clock.
        let at = |tick| Stamp {
            session,
            tick,
            time_ns: tick * self.step_ns,
        };
        Ok((at(acquired), at(delivered)))
    }

    pub fn set_paused(&mut self, paused: bool) {
        self.paused = paused;
    }

    pub fn advance(&mut self) -> Result<Stamp, Error> {
        if self.paused {
            return Err(Error::Paused);
        }
        self.step()
    }

    pub fn single_step(&mut self) -> Result<Stamp, Error> {
        if !self.paused {
            return Err(Error::NotPaused);
        }
        self.step()
    }

    fn step(&mut self) -> Result<Stamp, Error> {
        let time_ns = self
            .stamp
            .time_ns
            .checked_add(self.step_ns)
            .ok_or(Error::Overflow)?;
        let tick = self.stamp.tick.checked_add(1).ok_or(Error::Overflow)?;
        self.stamp = Stamp {
            session: self.stamp.session,
            tick,
            time_ns,
        };
        self.command_seen = false;
        Ok(self.stamp)
    }

    /// Query after each committed step. A sample is due on the first tick
    /// at or after its ideal deadline. The sequence starts at 1, excluding
    /// any initialization packet at t=0. Repeated queries are idempotent.
    pub fn due(&self, hz_num: u32, hz_den: u32) -> Result<Option<u64>, Error> {
        if hz_num == 0 || hz_den == 0 {
            return Err(Error::InvalidRate);
        }
        let num = u128::from(hz_num);
        let den = u128::from(hz_den) * NS_PER_SECOND;
        if u128::from(self.step_ns) * num > den {
            return Err(Error::RateAboveStepFrequency);
        }
        let time_ns = self.stamp.time_ns;
        if time_ns == 0 {
            return Ok(None);
        }
        // At most one event per tick, so the sequence fits in a u64.
        let count = |t: u64| (u128::from(t) * num / den) as u64;
        let n = count(time_ns);
        Ok((n > count(time_ns - self.step_ns)).then_some(n))
    }
}

/// Tracks the newest acquisition processed by one consumer for one sensor
/// channel on one world clock. Keep separate cursors for independent streams.
#[derive(Debug, Default)]
pub struct SensorCursor {
    last_acquisition: Option<Stamp>,
}

impl SensorCursor {
    /// Return acquisition and delivery stamps once per new acquisition.
    /// A held reading or a late older sample returns `Ok(None)`. Ordering uses
    /// acquisition time because delays can differ between samples.
    ///
    /// Pass the session saved with the request. Invalid or premature packets
    /// leave the cursor unchanged. After a clock reset, the first valid sample
    /// in the new session starts a fresh sequence.
    pub fn accept(
        &mut self,
        clock: &Clock,
        session: u64,
        acquired: u64,
        delivered: u64,
    ) -> Result<Option<(Stamp, Stamp)>, Error> {
        let stamps = clock.sensor_stamps(session, acquired, delivered)?;
        if let Some(last) = self.last_acquisition {
            if session < last.session {
                return Err(Error::WrongSession);
            }
            if session == last.session && acquired <= last.tick {
                return Ok(None);
            }
        }
        self.last_acquisition = Some(stamps.0);
        Ok(Some(stamps))
    }
}

/// A deterministic, non-cryptographic word for stochastic sensor models.
/// Use stable numeric IDs, independent of entity insertion order or render FPS.
/// An axis/draw index makes each draw independent of call ordering.
pub fn sample_word(seed: u64, entity: u64, sensor: u64, sample: u64, draw: u64) -> u64 {
    // SplitMix64 finalizer with wrapping arithmetic for all build profiles.
    fn mix(mut x: u64) -> u64 {
        x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        x ^ (x >> 31)
    }
    [entity, sensor, sample, draw]
        .into_iter()
        .fold(mix(seed), |state, key| mix(state ^ key))
}

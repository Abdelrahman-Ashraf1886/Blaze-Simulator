"""Command and measurement validity monitor. All stamps and `now` share one monotonic clock, in seconds."""
from dataclasses import dataclass, field

PROCEED, SLOW, STOP_HOLD, LAND = "proceed", "slow", "stop-hold", "land-without-position"


@dataclass(frozen=True)
class Config:
    source: str
    session: str
    frame: str = "map"
    command_max_age: float = 0.2
    position_max_age: float = 0.2
    obstacle_max_age: float = 0.3
    slow_uncertainty_m: float = 0.10
    max_uncertainty_m: float = 0.30


@dataclass(frozen=True)
class Stamp:
    """Header of a command or a measurement."""
    time: float
    session: str
    frame: str = "map"


@dataclass(frozen=True)
class Command(Stamp):
    source: str = ""


@dataclass(frozen=True)
class Position(Stamp):
    valid: bool = False
    uncertainty_m: float = float("inf")


@dataclass
class Guard:
    config: Config
    _now: float = field(default=float("-inf"), init=False)
    _latest: dict = field(default_factory=dict, init=False)
    _second_source: bool = field(default=False, init=False)

    def _problem(self, name, item, now, max_age):
        if item is None:
            return f"no {name}"
        if item.session != self.config.session:
            return f"{name} from the wrong session"
        if item.frame != self.config.frame:
            return f"{name} in the wrong frame"
        # Comparisons are written so that NaN stamps fail.
        if not item.time <= now:
            return f"{name} stamped in the future"
        if not now - item.time <= max_age:
            return f"stale {name}"
        if not item.time >= self._latest.get(name, float("-inf")):
            return f"{name} time went backwards"
        self._latest[name] = item.time
        return None

    def step(self, now, commands, position, obstacle):
        """commands: every command seen since the last step. Returns (action, reason).

        obstacle is the Stamp of the newest obstacle scan. Position problems are judged first:
        without a valid position a position hold is never requested.
        """
        c = self.config
        clock_ok = now >= self._now
        if clock_ok:
            self._now = now
        problem = self._problem("position", position, now, c.position_max_age)
        if problem is None and not position.valid:
            problem = "position estimate invalid"
        if problem is None and not position.uncertainty_m >= 0:
            problem = "position uncertainty invalid"
        if problem is None and not position.uncertainty_m <= c.max_uncertainty_m:
            problem = "position uncertainty too large"
        if any(cmd.source != c.source for cmd in commands):
            self._second_source = True
        if problem:
            return LAND, problem
        if not clock_ok:
            return STOP_HOLD, "monotonic clock went backwards"
        if self._second_source:
            return STOP_HOLD, "duplicate command source (latched)"
        for cmd in commands or [None]:
            if cmd is None:
                last = self._latest.get("command")
                if last is None:
                    return STOP_HOLD, "no command"
                if not now - last <= c.command_max_age:
                    return STOP_HOLD, "stale command"
            else:
                problem = self._problem("command", cmd, now, c.command_max_age)
                if problem:
                    return STOP_HOLD, problem
        problem = self._problem("obstacle scan", obstacle, now, c.obstacle_max_age)
        if problem:
            return STOP_HOLD, problem
        if position.uncertainty_m > c.slow_uncertainty_m:
            return SLOW, "position uncertainty raised"
        if now - obstacle.time > c.obstacle_max_age / 2:
            return SLOW, "obstacle scan getting old"
        return PROCEED, "all inputs valid"

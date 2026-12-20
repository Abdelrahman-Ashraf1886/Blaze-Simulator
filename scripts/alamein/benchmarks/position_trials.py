"""Simulation study of three outer position loops on the same PX4 velocity controller."""
import math


def limit(x, magnitude):
    return min(magnitude, max(-magnitude, x))


class PositionTrial:
    def __init__(self, law):
        if law not in ("pid", "smc", "stsmc"):
            raise ValueError("Unknown trial")
        self.law = law
        self.previous = None
        self.memory = [0.] * 3

    def velocity(self, t, target, feedforward, estimate):
        # Local NED metres from EKF2 only. This interface has no access to plant truth.
        if t < 0:
            return [0.] * 3
        dt = 0. if self.previous is None else t - self.previous
        if not 0 <= dt <= .25:
            raise ValueError("Stale estimator update")
        self.previous = t
        result = []
        for i, (p, v, x, dx) in enumerate(zip(target, feedforward, estimate[:3], estimate[3:], strict=True)):
            if not all(math.isfinite(n) for n in (p, v, x, dx)):
                raise ValueError("Invalid estimate")
            e = p - x
            # The sliding variable is position error for the outer integrator model.
            sat = limit(e / .20, 1.)
            if self.law == "pid":
                self.memory[i] = limit(self.memory[i] + .08*e*dt, .25)
                correction = 1.1*e + self.memory[i] + .12*(v - dx)
            elif self.law == "smc":
                correction = .65*e + .20*sat
            else:
                self.memory[i] = limit(self.memory[i] + .12*sat*dt, .25)
                correction = .60*math.sqrt(abs(e))*sat + self.memory[i]
            result.append(v + limit(correction, .6))
        return result

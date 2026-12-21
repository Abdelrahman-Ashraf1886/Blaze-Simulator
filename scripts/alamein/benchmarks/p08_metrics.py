"""P08 comparisons on an already synchronized, SI, common-frame window.

The caller fixes windows and signal provenance before scoring. RMSE weights
samples equally. Means of commands, charge and energy use the actual clock.
Relative errors are fractions. A limit applies only to its named comparison.
"""
from functools import wraps
import math

import numpy as np


def _checked(metric):
    """Finite samples can overflow a derived signal such as squared error."""
    @wraps(metric)
    def score(*args, **kwargs):
        try:
            with np.errstate(over="raise", invalid="raise", divide="raise"):
                return metric(*args, **kwargs)
        except (FloatingPointError, OverflowError) as exc:
            raise ValueError("Invalid metric arithmetic") from exc
    return score


def _series(values, n=None, *, xyz=False):
    a = np.asarray(values)
    if (a.dtype.kind not in "iuf" or a.ndim == 0 or not len(a)
            or a.shape != ((len(a), 3) if xyz else (len(a),))
            or (n is not None and len(a) != n) or not np.isfinite(a).all()):
        raise ValueError("Expected finite aligned samples with the specified shape")
    return a.astype(float, copy=False)


def _clock(t):
    t = _series(t)
    if len(t) < 2 or not np.all(np.diff(t) > 0) or not np.isfinite(t[-1] - t[0]):
        raise ValueError("Expected strictly increasing seconds over a finite duration")
    return t


def _integral(t, signal):
    return float(np.sum(np.diff(t) * (signal[1:] + signal[:-1]) * .5))


def _rmse(error):
    return float(np.sqrt(np.mean(np.square(error))))


def _within(error, limit):
    return bool(error <= limit or math.isclose(error, limit, rel_tol=1e-12))


def _score(ref, sim, limit):
    if ref <= 1e-9:
        raise ValueError("Positive reference required for relative error")
    error = float(np.divide(abs(sim - ref), ref))
    return dict(relative_error=error, passed=_within(error, limit))


@_checked
def hover(t, ref, sim):
    """T08.1. Normalized duty over the same stable hover interval."""
    t = _clock(t)

    def mean(values):
        duty = _series(values, len(t))
        if np.any((duty < 0) | (duty > 1)):
            raise ValueError("Hover duty must lie in [0, 1]")
        return _integral(t, duty) / float(t[-1] - t[0])

    a, b = mean(ref), mean(sim)
    return dict(reference_mean=a, simulation_mean=b, **_score(a, b, .05))


@_checked
def thrust(ref, sim):
    """T08.2. Preserve paired static points, including the zero-thrust floor."""
    a = _series(ref)
    b = _series(sim, len(a))
    if np.any(a < 0) or np.any(b < 0):
        raise ValueError("Expected nonnegative thrust magnitudes")
    error = np.abs(b - a)
    return dict(absolute_error_n=error.tolist(),
                relative_error=[float(d / x) if x > 1e-9 else None for d, x in zip(error, a)])


@_checked
def motor(t, ref, sim):
    """T08.2. Isolated up-step between steady RPM plateaus in the outer deciles."""
    t = _clock(t)
    edge = .1 * (t[-1] - t[0])

    def rise(values):
        rpm = _series(values, len(t))
        before, after = rpm[t <= t[0] + edge], rpm[t >= t[-1] - edge]
        if np.any(rpm < 0) or min(len(before), len(after)) < 2:
            raise ValueError("Need nonnegative RPM and two samples on each plateau")
        delta = after.mean() - before.mean()
        if delta <= 1e-9 or max(np.ptp(before), np.ptp(after)) > .05 * delta:
            raise ValueError("Expected steady RPM plateaus around an upward step")
        y = (rpm - before.mean()) / delta

        def crossing(level):
            i = int(np.flatnonzero(y >= level)[0])
            return float(t[i-1] + (t[i] - t[i-1]) * (level - y[i-1]) / (y[i] - y[i-1]))

        return crossing(.9) - crossing(.1)

    a, b = rise(ref), rise(sim)
    return dict(reference_rise_s=a, simulation_rise_s=b, **_score(a, b, .10))


def _step(t, ref, sim):
    """Estimate the target from a steady reference tail. Time is from window start."""
    tail = ref[t >= t[-1] - .1 * (t[-1] - t[0])]
    amplitude = tail.mean() - ref[0]
    if len(tail) < 2 or abs(amplitude) <= 1e-9 or np.ptp(tail) > .05 * abs(amplitude):
        return None

    def response(values):
        # Apply the same signed step and 2% band to both responses.
        y = (values - ref[0]) / amplitude
        outside = np.flatnonzero((y < .98) | (y > 1.02))
        settled = None
        if not len(outside):
            settled = 0.
        elif outside[-1] < len(t) - 1:
            i = outside[-1]
            boundary = .98 if y[i] < .98 else 1.02
            settled = float(t[i] - t[0] + (t[i+1] - t[i]) * (boundary - y[i]) / (y[i+1] - y[i]))
        return dict(overshoot=max(0., float(y.max() - 1)), settling_s=settled)

    return dict(target_radps=float(tail.mean()), reference=response(ref), simulation=response(sim))


@_checked
def rates(t, ref, sim, ref_yaw=None, sim_yaw=None):
    """T08.3. Roll, pitch, yaw rates in rad/s. Optional yaw angles in radians.

    Step diagnostics require a single command step and a steady reference tail.
    NRMSE always uses the measured range, independent of these diagnostics.
    """
    t = _clock(t)
    a, b = (_series(x, len(t), xyz=True) for x in (ref, sim))
    axes = {}
    for name, x, y in zip(("roll", "pitch", "yaw"), a.T, b.T):
        span = float(np.ptp(x))
        if span <= 1e-9:
            raise ValueError(f"Constant {name} reference cannot define NRMSE")
        rmse = _rmse(y - x)
        axes[name] = dict(rmse_radps=rmse, nrmse=rmse / span, passed=_within(rmse / span, .10),
                          step=_step(t, x, y))
    if (ref_yaw is None) != (sim_yaw is None):
        raise ValueError("Supply both yaw angles or neither")
    drift = None
    if ref_yaw is not None:
        x, y = (np.unwrap(_series(z, len(t))) for z in (ref_yaw, sim_yaw))
        drift = float((y[-1] - y[0]) - (x[-1] - x[0]))
    return dict(axes=axes, yaw_drift_rad=drift, passed=all(row["passed"] for row in axes.values()))


@_checked
def power(t, ref_current, sim_current, ref_voltage, sim_voltage):
    """T08.4. Integrate signed discharge current and instantaneous battery power."""
    t = _clock(t)
    i, j, v, w = (_series(x, len(t)) for x in (ref_current, sim_current, ref_voltage, sim_voltage))
    if np.any(v < 0) or np.any(w < 0):
        raise ValueError("Expected nonnegative terminal voltage")
    a, b = _integral(t, i), _integral(t, j)
    return dict(reference_charge_c=a, simulation_charge_c=b,
                reference_energy_j=_integral(t, i*v), simulation_energy_j=_integral(t, j*w),
                voltage_rmse_v=_rmse(w - v), current_rmse_a=_rmse(j - i), **_score(a, b, .10))


@_checked
def trajectory(t, ref_position, sim_position, ref_velocity, sim_velocity, ref_heading, sim_heading):
    """T08.5. No registration or re-timing. Peak times refer to the input clock."""
    t = _clock(t)
    result = {}
    for label, unit, ref, sim in (("position", "m", ref_position, sim_position),
                                  ("velocity", "mps", ref_velocity, sim_velocity),
                                  ("heading", "rad", ref_heading, sim_heading)):
        xyz = label != "heading"
        delta = _series(sim, len(t), xyz=xyz) - _series(ref, len(t), xyz=xyz)
        if xyz:
            result[f"{label}_axis_rmse_{unit}"] = [_rmse(x) for x in delta.T]
            error = np.linalg.norm(delta, axis=1)
        else:
            error = np.abs(np.arctan2(np.sin(delta), np.cos(delta)))
        index = np.argmax(error)
        result[f"{label}_rmse_{unit}"] = _rmse(error)
        result[f"{label}_peak_{unit}"] = float(error[index])
        result[f"{label}_peak_time_s"] = float(t[index])
    return result

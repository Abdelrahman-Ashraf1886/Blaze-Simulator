"""Declared test settings (metres, independent drop probability)."""
import random

LEVELS = {"clear": (40, 0), "fog": (6, .35), "dust": (10, .25), "rain": (20, .12)}


def degrade(scan, level, seed, tick):
    cap, loss = LEVELS[level]
    lo, hi = scan["limits_m"]
    cap = min(cap, hi)
    rng = random.Random((seed << 32) + tick)
    status, ranges = list(scan["status"]), list(scan["ranges_m"])
    clipped = dropped = 0
    for i, st in enumerate(status):
        draw = rng.random()
        if st in "HN":
            if st == "H" and ranges[i] > cap:
                clipped += 1
            elif draw < loss:
                dropped += 1
            else:
                continue
            status[i], ranges[i] = "U", None
    return (dict(scan, status="".join(status), ranges_m=ranges, limits_m=[lo, cap]),
            dict(requested=level, requestedRangeM=LEVELS[level][0], appliedRangeM=cap,
                 lossProbability=loss, dropped=dropped, clipped=clipped,
                 eligible=scan["status"].count("H") + scan["status"].count("N")))

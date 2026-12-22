"""Strict, closed P14 input format. Each mover is one factor."""
import json
import math
import re
from pathlib import Path

from weather import LEVELS

OUTCOMES = ("completed", "replanned-and-completed", "safe-stop", "protective-land", "collision")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def fields(obj, keys):
    require(isinstance(obj, dict), "expected object")
    diff = set(obj) ^ set(keys.split())
    require(not diff, f"missing or unknown fields {sorted(diff)}")


def number(x):
    return type(x) in (int, float) and abs(x) < math.inf


def vector(x):
    return isinstance(x, list) and len(x) == 3 and all(map(number, x))


def label(x):
    return isinstance(x, str) and bool(x.strip())


def mover(m, ids, remaining):
    require(isinstance(m, dict) and m.get("type") in ("box","cylinder"), "bad mover type")
    box = m["type"] == "box"
    fields(m, "id type friction restitution loop replaces path " +
           ("halfExtents" if box else "radius height"))
    require(label(m["id"]) and m["id"] not in ids, "invalid or duplicate mover id")
    ids.add(m["id"])
    require(isinstance(m["replaces"], list), "replaces must be a list")
    for key in m["replaces"]:
        require(label(key) and key in remaining, f"unknown or repeated replacement {key}")
        remaining.remove(key)
    if box:
        require(vector(m["halfExtents"]) and min(m["halfExtents"]) > 0, "bad halfExtents")
    else:
        for k in ("height", "radius"):
            require(number(m[k]) and m[k] > 0, f"bad {k}")
    require(number(m["friction"]) and m["friction"] >= 0, "bad friction")
    require(number(m["restitution"]) and 0 <= m["restitution"] <= 1, "bad restitution")
    require(type(m["loop"]) is bool, "bad loop")
    path = m["path"]
    require(isinstance(path, list) and 1 <= len(path) <= 1024, "bad path length")
    for i, p in enumerate(path):
        fields(p, "timeMs positionM yawRad")
        t = p["timeMs"]
        require(type(t) is int and 0 <= t < 2**32 and
                (t > path[i-1]["timeMs"] if i else t == 0), f"path[{i}] bad timeMs")
        require(vector(p["positionM"]) and number(p["yawRad"]), f"path[{i}] invalid pose")
        if i:
            prev = path[i-1]
            require(math.dist(p["positionM"], prev["positionM"]) <= .03*(t-prev["timeMs"]),
                    "path exceeds 30 m/s")
    if m["loop"]:
        require(path[0]["positionM"] == path[-1]["positionM"] and
                abs(math.remainder(path[0]["yawRad"]-path[-1]["yawRad"], math.tau)) < 1e-9,
                "loop must close")


def validate(data, colliders):
    fields(data, "schema scenarios")
    require(data["schema"] == "blaze.scenarios/1", "bad schema")
    cases = data["scenarios"]
    require(isinstance(cases, list) and cases, "empty or invalid scenarios")
    names, singles, combined = set(), [], []
    static = {c["id"] for c in colliders}
    for i, c in enumerate(cases):
        try:
            fields(c, "id seed description class movers weather gnssOutageMs start goal expected")
            name = c["id"]
            require(label(name) and re.fullmatch("[a-z0-9_-]+", name) and name not in names,
                    "invalid or duplicate scenario id")
            names.add(name)
            require(type(c["seed"]) is int and 0 <= c["seed"] < 2**32, "invalid seed")
            require(label(c["description"]), "empty description")
            require(vector(c["start"]) and vector(c["goal"]), "invalid start or goal")
            require(c["expected"] in OUTCOMES, "invalid expected category")
            w, o, ms = c["weather"], c["gnssOutageMs"], c["movers"]
            require(label(w) and w in LEVELS, "invalid weather")
            require(o is None or (isinstance(o,list) and len(o)==2 and
                    all(type(t) is int for t in o) and 0 <= o[0] < o[1]), "invalid gnssOutageMs")
            require(isinstance(ms,list) and len(ms)<=64, "invalid movers")
            ids, remaining = static.copy(), static.copy()
            for m in ms:
                mover(m, ids, remaining)
            factors = ms + ([w] if w != "clear" else []) + ([o] if o else [])
            category = ("static","single-factor","combined")[min(2,len(factors))]
            require(c["class"] == category, f"class must be {category}")
            for f in factors:
                (singles if len(factors)==1 else combined).append((c["start"],c["goal"],c["seed"],f))
        except ValueError as exc:
            raise ValueError(f"scenario[{i}] {exc}") from exc
    require(any(c["class"]=="static" for c in cases), "missing static baseline")
    require(all(f in singles for f in combined), "combined factor missing matching single case")
    return cases


def load(colliders):
    return validate(json.loads(Path(__file__).with_name("library.json").read_text(encoding="utf8")),
                    colliders)

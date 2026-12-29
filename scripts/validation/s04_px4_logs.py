"""Extract estimator evidence from the four stored PX4 ULogs using the standard library."""
import argparse
import csv
from hashlib import sha256
import json
import lzma
import math
from pathlib import Path
import struct

ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "documentation/alamein/evidence"
OUTPUT = ROOT / "documentation/validation/S04"
ARCHIVES = {
    "receiver-square": "P05-px4-receiver-42.ulg.xz",
    "receiver-outage": "P05-px4-receiver-outage.ulg.xz",
    "reference-square": "px4/square.ulg.xz",
    "reference-outage": "px4/outage.ulg.xz",
}
TOPICS = {
    "estimator_innovations", "estimator_innovation_test_ratios", "estimator_status",
    "estimator_status_flags", "vehicle_gps_position", "vehicle_land_detected", "vehicle_status",
}
TYPES = dict(zip(("int8_t", "uint8_t", "int16_t", "uint16_t", "int32_t", "uint32_t",
                  "int64_t", "uint64_t", "float", "double", "bool", "char"), "bBhHiIqQfd?c"))


def fields(formats, name, prefix=""):
    for declaration in formats[name].split(";"):
        if not declaration:
            continue
        kind, field = declaration.split()
        base, _, size = kind.partition("[")
        for i in range(int(size[:-1]) if size else 1):
            label = prefix + field + (f"[{i}]" if size else "")
            if base in TYPES:
                yield label, TYPES[base], field.startswith("_padding")
            else:
                yield from fields(formats, base, label + ".")


def decoder(formats, topic):
    columns = list(fields(formats, topic))
    while columns and columns[-1][2]:
        columns.pop()  # ULog can omit trailing alignment bytes.
    layout = struct.Struct("<" + "".join(kind for _, kind, _ in columns))
    def unpack(payload):
        if len(payload) < layout.size:
            raise ValueError(f"Truncated {topic} data")
        return {name: value for (name, _, pad), value in zip(columns, layout.unpack_from(payload)) if not pad}
    return unpack


def read_ulog(path):
    formats, subscriptions, data = {}, {}, {}
    digest = sha256()
    dropouts = []
    with lzma.open(path, "rb") as source:
        header = source.read(16)
        if len(header) != 16 or header[:7] != b"ULog\x01\x12\x35" or header[7] != 1:
            raise ValueError(f"Expected ULog version 1 in {path}")
        digest.update(header)
        while record := source.read(3):
            if len(record) != 3:
                raise ValueError("Truncated ULog record header")
            size, tag = struct.unpack("<Hc", record)
            payload = source.read(size)
            if len(payload) != size:
                raise ValueError("Truncated ULog record")
            digest.update(record)
            digest.update(payload)
            if tag == b"F":
                name, fmt = payload.decode().split(":", 1)
                formats[name] = fmt
            elif tag == b"A":
                instance, identifier = struct.unpack_from("<BH", payload)
                topic = payload[3:].decode()
                if topic in TOPICS:
                    subscriptions[identifier] = (topic, instance, decoder(formats, topic))
            elif tag == b"R":
                subscriptions.pop(struct.unpack("<H", payload)[0], None)
            elif tag == b"D":
                identifier = struct.unpack_from("<H", payload)[0]
                if identifier in subscriptions:
                    topic, instance, unpack = subscriptions[identifier]
                    data.setdefault((topic, instance), []).append(unpack(payload[2:]))
            elif tag == b"O":
                dropouts.append(struct.unpack("<H", payload)[0])
    return data, digest.hexdigest(), dropouts


def seconds(row):
    return None if row is None else round(row["timestamp"] / 1e6, 6)


def outage_report(data):
    get = lambda topic: data[topic, 0]
    gps = get("vehicle_gps_position")
    loss = next(r for r in gps if r["timestamp"] >= 25_000_000 and r["fix_type"] < 3)
    first_lost = loss["timestamp"]
    restored = next((r for r in gps if r["timestamp"] > first_lost and r["fix_type"] >= 3), None)
    flags = get("estimator_status_flags")
    def aiding(r):
        return r["cs_gnss_pos"] and r["cs_gnss_vel"]
    was_aiding = any(aiding(r) for r in flags if r["timestamp"] < first_lost)
    lost_aiding = next((r for r in flags if r["timestamp"] >= first_lost
                       and was_aiding and not aiding(r)), None)
    failsafe = next((r for r in get("vehicle_status") if r["timestamp"] >= first_lost and r["failsafe"]), None)
    landed = next((r for r in get("vehicle_land_detected") if r["timestamp"] >= first_lost and r["landed"]), None)
    returned = next((r for r in flags if restored and lost_aiding
                     and r["timestamp"] >= max(restored["timestamp"], lost_aiding["timestamp"])
                     and aiding(r)), None)
    recovered = returned and (not landed or returned["timestamp"] < landed["timestamp"])
    return dict(firstNoFixS=seconds(loss), gnssAidingLostS=seconds(lost_aiding), failsafeS=seconds(failsafe),
                detectionLatencyS=round(seconds(lost_aiding) - seconds(loss), 6) if lost_aiding else None,
                failsafeLatencyS=round(seconds(failsafe) - seconds(loss), 6) if failsafe else None,
                landedS=seconds(landed), firstRestoredFixS=seconds(restored), aidingReturnedS=seconds(returned),
                recoveryLatencyS=round(seconds(returned) - seconds(restored), 6) if recovered else None,
                outcome="recovered aiding" if recovered else "landed without recovery" if landed else "recovery unobserved")


def write_csv(path, rows):
    keys = list(dict.fromkeys(k for row in rows for k in row))
    with path.open("w", newline="", encoding="utf-8") as fp:
        writer = csv.DictWriter(fp, fieldnames=keys)
        writer.writeheader()
        writer.writerows(rows)


def publish(out, sources=EVIDENCE):
    summary, innovations, ratios, flags = {}, [], [], []
    for name, relative in ARCHIVES.items():
        data, digest, dropouts = read_ulog(sources / relative)
        for (topic, instance), rows in data.items():
            for row in rows:
                prefix = dict(archive=name, topic=topic, instance=instance, time_us=row["timestamp"],
                              sample_us=row.get("timestamp_sample"))
                selected = {key: int(value) if isinstance(value, bool) else value for key, value in row.items()
                            if key not in ("timestamp", "timestamp_sample")}
                if topic == "estimator_innovations":
                    innovations.append(prefix | {k: format(v, ".7g") if math.isfinite(v) else None for k, v in selected.items()})
                if topic in ("estimator_innovation_test_ratios", "estimator_status"):
                    test = {k: format(v, ".7g") if math.isfinite(v) else None for k, v in selected.items() if "test_ratio" in k
                            or topic == "estimator_innovation_test_ratios"}
                    ratios.append(prefix | test)
                if topic == "estimator_status_flags":
                    flags.append(prefix | selected)
                if topic == "estimator_status":
                    flags.append(prefix | {k: v for k, v in selected.items() if k.endswith("_flags")})
        summary[name] = dict(input=relative, ulogSha256=digest, ulogDropoutDurationsMs=dropouts,
                             topics={f"{topic}:{i}": len(rows) for (topic, i), rows in sorted(data.items())},
                             ratioSource="estimator_innovation_test_ratios" if ("estimator_innovation_test_ratios", 0) in data
                             else "estimator_status aggregate test ratios")
        if name.endswith("outage"):
            summary[name]["outage"] = outage_report(data)
    for name, rows in [("innovations", innovations), ("test-ratios", ratios), ("fault-flags", flags)]:
        write_csv(out / f"px4-{name}.csv", rows)
    (out / "px4-archives.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=OUTPUT)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    publish(args.out)

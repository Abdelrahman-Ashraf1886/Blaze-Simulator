"""Read the three AI-IO ROS 2 CDR topics used by S03. Never extract the archive."""

from dataclasses import dataclass
import hashlib
from pathlib import PurePosixPath
import struct
import tarfile
import zlib

import numpy as np

MAGIC = b"\x89MCAP0\r\n"
INDOOR = "datasets/our2/indoor"
MAX_RECORD = 64 * 1024**2
TOPICS = {
    "/mavros/imu/data": ("imu", "sensor_msgs/msg/Imu"),
    "/mavros/esc": ("esc", "mavros_msgs/msg/ESCStatus"),
    "/odom/global": ("pose", "nav_msgs/msg/Odometry"),
}


def verify_archive(archive, size, sha256):
    with archive.open("rb") as stream:
        if archive.stat().st_size != size or hashlib.file_digest(stream, "sha256").hexdigest() != sha256:
            raise ValueError("AI-IO archive size or SHA-256 mismatch")


def verified_inputs(archive, root, members):
    """Match local inputs byte for byte to selected regular members of the pinned tar."""
    pending = set(members)
    hashes = {}
    with tarfile.open(archive, "r|gz") as data:
        for item in data:
            if item.name not in pending:
                if item.name in hashes:
                    raise ValueError(f"Duplicate archive member {item.name}")
                continue
            if not item.isfile():
                raise ValueError(f"Expected a regular file: {item.name}")
            path = root.joinpath(*PurePosixPath(item.name).parts)
            with data.extractfile(item) as original, path.open("rb") as local:
                reference = hashlib.file_digest(original, "sha256").hexdigest()
                if path.stat().st_size != item.size or hashlib.file_digest(local, "sha256").hexdigest() != reference:
                    raise ValueError(f"Unpacked input differs from archive: {item.name}")
            hashes[item.name] = reference
            pending.remove(item.name)
    if pending:
        raise ValueError(f"Missing archive members: {sorted(pending)}")
    return hashes


class Cursor:
    def __init__(self, data):
        self.data = memoryview(data)
        self.offset = 0

    def take(self, count):
        end = self.offset + count
        if end > len(self.data):
            raise ValueError("Truncated MCAP/CDR field")
        result = self.data[self.offset:end]
        self.offset = end
        return result

    def unpack(self, fmt):
        return struct.unpack("<" + fmt, self.take(struct.calcsize("<" + fmt)))

    def blob(self, size="I"):
        length, = self.unpack(size)
        return self.take(length)

    def text(self):
        return bytes(self.blob()).decode("utf-8")

    def finish(self):
        if self.offset != len(self.data):
            raise ValueError("Unexpected trailing MCAP/CDR field")

    def align(self, size):
        self.take(-self.offset % size)

    def cdr_text(self):
        self.align(4)
        raw = bytes(self.blob())
        if not raw or raw[-1] or b"\0" in raw[:-1]:
            raise ValueError("Invalid CDR string")
        return raw[:-1].decode("utf-8")

    def stamp(self):
        self.align(4)
        seconds, nanos = self.unpack("iI")
        if not 0 <= nanos < 10**9:
            raise ValueError("Invalid ROS timestamp")
        return seconds * 10**9 + nanos, self.cdr_text()


def decode(kind, payload):
    raw = Cursor(payload)
    if bytes(raw.take(2)) != b"\0\1":
        raise ValueError("Expected little-endian CDR1")
    options = bytes(raw.take(2))
    if options[0] or options[1] > 3 or options[1] > len(payload) - 4:
        raise ValueError("Unexpected CDR options")
    # Some ROS writers signal trailing alignment in the encapsulation options.
    body = Cursor(raw.take(len(payload) - 4 - options[1]))
    stamp, frame = body.stamp()
    child = None
    if kind == "imu":
        body.align(8)
        fields = body.unpack("37d")
        values = fields[:4] + fields[13:16] + fields[25:28]
    elif kind == "pose":
        child = body.cdr_text()
        body.align(8)
        fields = body.unpack("85d")
        values = fields[:7] + fields[43:49]
    else:
        body.align(4)
        count, = body.unpack("I")
        if count != 4:
            raise ValueError("Expected exactly four ESC status items")
        stamps, rpm, voltage, current = [], [], [], []
        for _ in range(count):
            item_stamp, _ = body.stamp()
            body.align(4)
            speed, volts, amps = body.unpack("iff")
            stamps.append(item_stamp)
            rpm.append(speed)
            voltage.append(volts)
            current.append(amps)
        values = tuple(rpm + voltage + current + [stamp == 0]
                       + [value - stamps[0] for value in stamps[1:]])
        stamp = stamps[0]
    if body.offset != len(body.data):
        padding = len(body.data) - body.offset
        if options[1] or padding != -body.offset % 4 or any(body.take(padding)):
            raise ValueError(f"Unexpected trailing {kind} CDR bytes: {padding}")
    body.finish()
    return (stamp, values), (frame, child)


@dataclass
class Topic:
    stamp: np.ndarray
    log: np.ndarray
    values: np.ndarray
    frames: list


def read_bag(path):
    """Stream bounded records and chunks; validate the data section and file framing."""
    schemas, channels = {}, {}
    rows = {kind: [] for kind, _ in TOPICS.values()}
    frames = {kind: set() for kind in rows}
    compressions = set()

    def consume(opcode, body, in_chunk=False):
        cursor = Cursor(body)
        if opcode == 3:
            identifier, = cursor.unpack("H")
            definition = cursor.text(), cursor.text(), bytes(cursor.blob())
            cursor.finish()
            if schemas.setdefault(identifier, definition) != definition:
                raise ValueError("Conflicting MCAP schema")
        elif opcode == 4:
            channel, schema = cursor.unpack("HH")
            topic, encoding = cursor.text(), cursor.text()
            cursor.blob()  # metadata map
            cursor.finish()
            kind = None
            if topic in TOPICS:
                kind, wanted = TOPICS[topic]
                actual = schemas.get(schema)
                if actual is None or actual[:2] != (wanted, "ros2msg") or encoding != "cdr":
                    raise ValueError(f"Unexpected schema or encoding for {topic}")
            definition = (schema, topic, encoding, kind)
            if channels.setdefault(channel, definition) != definition:
                raise ValueError("Conflicting MCAP channel")
        elif opcode == 5:
            channel, _, log, _ = cursor.unpack("HIQQ")
            if channel not in channels or log >= 2**63:
                raise ValueError("Unknown MCAP channel or invalid log time")
            kind = channels[channel][-1]
            if kind is not None:
                (stamp, values), frame = decode(kind, cursor.take(len(body) - cursor.offset))
                rows[kind].append((stamp, log, values))
                frames[kind].add(frame)
        elif opcode == 6:
            if in_chunk:
                raise ValueError("Nested MCAP chunk")
            _, _, size, crc = cursor.unpack("QQQI")
            encoding = cursor.text()
            packed = cursor.blob("Q")
            cursor.finish()
            if size > MAX_RECORD:
                raise ValueError("Oversize MCAP chunk")
            compressions.add(encoding or "none")
            if encoding:
                if encoding != "zstd":
                    raise ValueError(f"Unsupported MCAP compression: {encoding}")
                from compression.zstd import DecompressionParameter, ZstdDecompressor, ZstdError
                try:
                    decoder = ZstdDecompressor(options={
                        DecompressionParameter.window_log_max: MAX_RECORD.bit_length() - 1,
                    })
                    plain = decoder.decompress(packed, max_length=size + 1)
                except ZstdError as error:
                    raise ValueError("Invalid MCAP zstd chunk") from error
                if not decoder.eof or decoder.unused_data:
                    raise ValueError("Incomplete or trailing MCAP zstd stream")
            else:
                plain = packed
            if len(plain) != size or (crc and zlib.crc32(plain) != crc):
                raise ValueError("MCAP chunk size or CRC mismatch")
            chunk = Cursor(plain)
            while chunk.offset < size:
                op, length = chunk.unpack("BQ")
                if op not in (3, 4, 5):
                    raise ValueError("Unexpected record inside MCAP chunk")
                consume(op, chunk.take(length), in_chunk=True)

    with path.open("rb") as stream:
        size = path.stat().st_size
        if stream.read(len(MAGIC)) != MAGIC:
            raise ValueError("Invalid MCAP start magic")
        data_end = False
        footer = False
        first = True
        data_crc = zlib.crc32(MAGIC)
        while stream.tell() < size - len(MAGIC):
            record = stream.read(9)
            if len(record) != 9:
                raise ValueError("Truncated MCAP record")
            op, length = struct.unpack("<BQ", record)
            if length > min(MAX_RECORD, size - len(MAGIC) - stream.tell()):
                raise ValueError("Oversize or truncated MCAP record")
            body = stream.read(length)
            if len(body) != length:
                raise ValueError("Truncated MCAP body")
            if first:
                header = Cursor(body)
                if op != 1 or header.text() != "ros2":
                    raise ValueError("Expected a ROS 2 MCAP header")
                header.text()
                header.finish()
                first = False
            if op == 2:
                if not data_end or length != 20:
                    raise ValueError("Invalid MCAP footer")
                footer = True
                break
            if op == 15:
                if data_end or length != 4:
                    raise ValueError("Invalid MCAP DataEnd")
                crc, = struct.unpack("<I", body)
                if crc and crc != data_crc:
                    raise ValueError("MCAP data CRC mismatch")
                data_end = True
            if not data_end:
                data_crc = zlib.crc32(body, zlib.crc32(record, data_crc))
                consume(op, body)
        if not footer or stream.read(len(MAGIC)) != MAGIC or stream.read(1):
            raise ValueError("Missing MCAP footer or end magic")

    result = {}
    for kind, batch in rows.items():
        if not batch:
            raise ValueError(f"Missing AI-IO topic: {kind}")
        stamp, log, values = zip(*batch, strict=True)
        values = np.asarray(values)
        if not np.isfinite(values).all() or (kind == "esc" and (values[:, :4] < 0).any()):
            raise ValueError(f"Invalid AI-IO {kind} sample")
        result[kind] = Topic(np.asarray(stamp), np.asarray(log), values, sorted(frames[kind]))
    return result, sorted(compressions)

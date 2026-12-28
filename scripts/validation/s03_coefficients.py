"""Check the S03 coefficient register against the referenced source."""

import argparse
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
REGISTER = ROOT / "documentation/validation/S03/coefficients.json"
NUMBER = re.compile(r"(?<![\w.])-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?(?![\w.])")


def member(data, pointer):
    for piece in pointer.split("/")[1:]:
        data = data[int(piece)] if isinstance(data, list) else data[piece]
    return data


def normalized(text):
    return re.sub(r"\s+", "", text)


def verify(entry, read):
    path, symbol = entry["file"], entry["symbol"]
    source = read(path)
    kind = entry["check"]
    if kind == "json":
        if member(json.loads(source), symbol) != entry["value"]:
            raise ValueError(f"{path} {symbol}: JSON value changed")
        if "embedded_at" in entry:
            rust, include = entry["embedded_at"]
            if f'include_str!("{include}")' not in normalized(read(rust)):
                raise ValueError(f"{rust}: no longer embeds {include}")
        return
    # Strip comments so a removed definition cannot survive in a doc comment.
    source = re.sub(r"/\*.*?\*/|//[^\n]*", "", source, flags=re.S)
    if kind in {"const", "array"}:
        match = re.search(rf"\bconst\s+{re.escape(symbol)}\s*:[^=]*=\s*([^;]+);", source)
        if match is None:
            raise ValueError(f"{path} {symbol}: missing constant")
        expression = match[1].strip()
        if kind == "array":
            # The Rust array is bracketed numeric JSON, apart from trailing commas.
            value = json.loads(re.sub(r",\s*]", "]", expression))
            if "rows" in entry:
                first, end = entry["rows"]
                value = value[first:end]
        else:
            value = float(expression) if NUMBER.fullmatch(expression) else expression
        if value != entry["value"]:
            raise ValueError(f"{path} {symbol}: expected {entry['value']!r}, found {value!r}")
        return

    marker = {"formula": "fn", "input": "struct", "enum_input": "enum"}[kind]
    scope, _, field = symbol.partition(".")
    variant, separator, name = field.partition(".")
    start = re.search(rf"\b{marker}\s+{re.escape(scope)}\b[^{{]*{{", source)
    if start is None:
        raise ValueError(f"{path} {symbol}: missing definition")
    balance = 1
    end = start.end()
    while end < len(source) and balance:
        balance += (source[end] == "{") - (source[end] == "}")
        end += 1
    body = source[start.end():end - 1]
    if kind == "enum_input":
        match = re.search(rf"\b{re.escape(variant)}\s*{{([^}}]*)}}", body)
        if not separator or match is None or entry["value"] is not None or not re.search(rf"\b{re.escape(name)}\s*:", match[1]):
            raise ValueError(f"{path} {symbol}: changed runtime input")
    elif kind == "input":
        if entry["value"] is not None or not re.search(rf"\b{re.escape(field)}\s*:", body):
            raise ValueError(f"{path} {symbol}: changed runtime input")
    elif normalized(entry["value"]) not in normalized(body):
        raise ValueError(f"{path} {symbol}: formula changed")


def check(path=REGISTER):
    entries = json.loads(path.read_bytes())["coefficients"]
    files = {}
    ids = set()
    for entry in entries:
        if entry["id"] in ids or entry["classification"] not in ("assumed", "measured", "fitted"):
            raise ValueError(f"Invalid register entry {entry['id']}")
        ids.add(entry["id"])

        def read(file):
            if file not in files:
                files[file] = (ROOT / file).read_text(encoding="utf-8-sig")
            return files[file]

        verify(entry, read)
    return len(entries)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--register", type=Path, default=REGISTER)
    args = parser.parse_args()
    try:
        print(f"{check(args.register)} coefficient entries agree with source")
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()

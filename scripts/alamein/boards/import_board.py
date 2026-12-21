#!/usr/bin/python3
"""Import one board in an empty job directory. Requires KiCad 10 CLI and pcbnew."""

import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import tempfile

import pcbnew as pcb

MIB = 1024 * 1024
FORMATS = {".pcbdoc": "altium", ".brd": "auto", ".kicad_pcb": "kicad"}
EXPORT = ("--include-tracks", "--include-pads", "--include-zones", "--include-inner-copper",
          "--include-silkscreen", "--include-soldermask", "--cut-vias-in-body")
LIBRARY = Path(os.environ.get("BLAZE_KICAD_3DMODELS") or "/usr/share/kicad/3dmodels").resolve()


def write_json(path, data):
    raw = json.dumps(data, allow_nan=False, ensure_ascii=False, separators=(",", ":")).encode()
    if len(raw) >= 10_000_000:
        raise ValueError("Board metadata exceeds 10 MB")
    path.write_bytes(raw)


def extract(board, name):
    outline = pcb.SHAPE_POLY_SET()
    if not board.GetBoardPolygonOutlines(outline, False):
        raise ValueError("A closed Edge.Cuts board outline is required")
    box = outline.BBox()
    center = box.GetCenter()
    width, height = pcb.ToMM(box.GetWidth()), pcb.ToMM(box.GetHeight())
    thickness = pcb.ToMM(board.GetDesignSettings().GetBoardThickness())
    if min(width, height, thickness) <= 0 or max(width, height) > 2000:
        raise ValueError("Invalid board dimensions or board exceeds 2 m")

    def xy(point):
        return (pcb.ToMM(point.x - center.x), pcb.ToMM(center.y - point.y))

    components, pads, tracks, labels = [], [], [], []
    unsupported, ids = set(), {}
    refs = Counter(fp.GetReference() for fp in board.GetFootprints())
    warnings = []
    unlabeled = 0
    all_nets = {str(n) for n in board.GetNetsByName().keys() if str(n)}

    def exclude(item):
        net = item.GetNetname() if hasattr(item, "GetNetname") else ""
        if net:
            unsupported.add(net)
        else:
            unsupported.update(all_nets)

    def graphic(item):
        layer = item.GetLayer()
        if pcb.IsCopperLayer(layer):
            exclude(item)
        if (layer in (pcb.F_SilkS, pcb.B_SilkS) and hasattr(item, "GetShownText")
                and hasattr(item, "GetDrawRotation") and item.IsVisible()):
            x, y = xy(item.GetPosition())
            labels.append(dict(text=item.GetShownText(False), x=x, y=y, rotationDeg=item.GetDrawRotation().AsDegrees(),
                               side="top" if layer == pcb.F_SilkS else "bottom"))

    for item in board.GetDrawings():
        graphic(item)
    for zone in board.Zones():
        if not zone.GetIsRuleArea() and zone.GetLayerSet().CuStack():
            exclude(zone)

    # LoadBoard builds an index from actual copper shapes. A pad body can
    # connect tracks whose centre lines never meet, bypassing the graph.
    connectivity = board.GetConnectivity()
    for fp in board.GetFootprints():
        ref = fp.GetReference()
        if not ref.strip():
            unlabeled += 1
            ref = f"<unlabeled {unlabeled}>"
            if ref in refs:
                raise ValueError("Ambiguous substitute footprint reference")
        x, y = xy(fp.GetPosition())
        components.append(dict(ref=ref, value=fp.GetValue(), x=x, y=y, rotationDeg=fp.GetOrientationDegrees(),
                               side="bottom" if fp.GetLayer() == pcb.B_Cu else "top", hasModel=bool(fp.Models())))
        for item in (*fp.GraphicalItems(), *fp.GetFields()):
            graphic(item)
        for zone in fp.Zones():
            if not zone.GetIsRuleArea() and zone.GetLayerSet().CuStack():
                exclude(zone)
        for pad in fp.Pads():
            if pad.GetAttribute() == pcb.PAD_ATTRIB_NPTH:
                continue
            copper = [l for l in pad.GetLayerSet().CuStack() if board.IsLayerEnabled(l)]
            if not copper:
                continue
            key, net = f"{ref}.{pad.GetNumber()}", pad.GetNetname()
            unique, serial = key, 1
            while unique in ids:
                unsupported.update((net, ids[unique]))
                serial += 1
                unique = f"{key}#{serial}"
            ids[unique] = net
            if refs[ref] > 1 or fp.IsNetTie() or not pad.GetNumber() or any(
                    pad.GetShape(l) == pcb.PAD_SHAPE_CUSTOM or pad.GetOffset(l).x or pad.GetOffset(l).y
                    for l in copper):
                unsupported.add(net)
            for other in connectivity.GetConnectedPads(pad):
                unsupported.update((net, other.GetNetname()))
            x, y = xy(pad.GetPosition())
            pads.append(dict(id=unique, net=net, x=x, y=y, layers=[board.GetStandardLayerName(l) for l in copper]))

    for t in board.GetTracks():
        if t.GetClass() != "PCB_TRACK" or not pcb.IsCopperLayer(t.GetLayer()):
            exclude(t)
            continue
        x1, y1 = xy(t.GetStart())
        x2, y2 = xy(t.GetEnd())
        if t.GetWidth() <= 0 or t.GetLength() <= 0:
            exclude(t)
            continue
        for pad in connectivity.GetConnectedPads(t):
            if pad.GetNetname() != t.GetNetname() or pad.GetPosition() not in (t.GetStart(), t.GetEnd()):
                unsupported.update((pad.GetNetname(), t.GetNetname()))
        tracks.append(dict(net=t.GetNetname(), layer=board.GetStandardLayerName(t.GetLayer()),
                           x1=x1, y1=y1, x2=x2, y2=y2, widthMm=pcb.ToMM(t.GetWidth()),
                           lengthMm=pcb.ToMM(t.GetLength())))
    if unlabeled:
        warnings.append(f"{unlabeled} footprints with blank references received temporary <unlabeled N> labels.")
    if any(ref.strip() and n > 1 for ref, n in refs.items()):
        warnings.append("Repeated footprint references. Check placement and renumber before estimating affected nets.")
    if len(components) > 10000 or max(len(pads), len(tracks), len(unsupported), len(labels)) > 50000:
        raise ValueError("Board exceeds the footprint, pad, track, label or net limit")
    data = dict(name=name, widthMm=width, heightMm=height, thicknessMm=thickness, warnings=warnings,
                components=components, pads=pads, tracks=tracks, unsupportedNets=sorted(unsupported - {""}))
    return data, labels, (pcb.ToMM(center.x), pcb.ToMM(center.y))


def read_limited(path, limit):
    if not path.is_file() or not 0 < path.stat().st_size <= limit:
        raise ValueError(f"Missing, empty or oversized {path.name}")
    with path.open("rb") as handle:
        raw = handle.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("File size limit exceeded")
    return raw


def local_step(filename, source):
    """Resolve a project STEP or an installed KiCad model. Never expand arbitrary variables."""
    path = filename.replace("\\", "/")
    root = source
    library = re.match(r"^\$\{(?:KICAD\d+_3DMODEL_DIR|KISYS3DMOD)\}/", path)
    if library:
        root, path = LIBRARY, path[library.end():]
    else:
        path = path.removeprefix("${KIPRJMOD}/")
    if any(c in path for c in ("$", ":", "\0")) or ".." in Path(path).parts or path.startswith("//"):
        raise ValueError("external or unresolved model path")
    candidate = root / path
    if candidate.is_relative_to(LIBRARY):
        root = LIBRARY
    if not candidate.is_relative_to(root) or not candidate.resolve().is_relative_to(root):
        raise ValueError("model outside selected project")
    if candidate.suffix.lower() == ".wrl":
        candidate = candidate.with_suffix(".step")
    if candidate.suffix.lower() not in (".step", ".stp") or not candidate.resolve().is_relative_to(root):
        raise ValueError("only local STEP models supported")
    return candidate.resolve(strict=True)


def model_map(board, source):
    """Optional adjacent board-stem.models.json, keyed by populated designator."""
    path = source.with_suffix(".models.json")
    if path.is_symlink():
        raise ValueError("The model map must be a local file")
    if not path.exists():
        return {}

    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("Duplicate model map key")
        return result

    refs = Counter(fp.GetReference() for fp in board.GetFootprints())
    mapping = json.loads(read_limited(path, MIB), object_pairs_hook=unique)
    if not isinstance(mapping, dict):
        raise ValueError("Expected a model map keyed by reference")
    for ref, entry in mapping.items():
        if not ref.strip() or refs[ref] != 1:
            raise ValueError(f"Unknown or ambiguous footprint reference: {ref[:64]}")
        if not isinstance(entry, dict) or entry.keys() - {"file", "offsetMm", "rotationDeg"}:
            raise ValueError(f"{ref}: invalid model map fields")
        file = entry.get("file")
        if not isinstance(file, str) or Path(file).suffix.lower() not in (".stp", ".step") or (
                file.startswith(("/", "\\")) or any(c in file for c in ("$", ":"))):
            raise ValueError(f"{ref}: expected a relative STEP file")
        for name, limit in (("offsetMm", 2000), ("rotationDeg", 360)):
            vector = entry.setdefault(name, [0, 0, 0])
            if not isinstance(vector, list) or len(vector) != 3 or any(
                    type(n) not in (int, float) or not -limit <= n <= limit for n in vector):
                raise ValueError(f"{ref}: {name} requires three numbers within ±{limit}")
    return mapping


def stage_models(board, source, work):
    """Give the exporter only plain STEP files copied into the private job."""
    mapping = model_map(board, source)
    copies, issues, total = {}, [], 0

    def stage(filename):
        nonlocal total
        path = local_step(filename, source.parent)
        if path not in copies:
            raw = read_limited(path, 16 * MIB)
            total += len(raw)
            if total > 100 * MIB:
                raise ValueError("model budget exceeded")
            # Reject external STEP assembly links and second-order resource references.
            if not raw.lstrip().startswith(b"ISO-10303-21;") or re.search(
                rb"EXTERNAL_SOURCE|EXTERNAL_IDENTIFICATION|DOCUMENT_FILE|REFERENCE\s*;|://", raw, re.I
            ):
                raise ValueError("requires a standalone STEP file")
            target = work / f"part{len(copies)}.step"
            target.write_bytes(raw)
            copies[path] = target
        return str(copies[path])

    for fp in board.GetFootprints():
        models, ref = fp.Models(), fp.GetReference()
        if fp.IsDNP():
            if ref in mapping:
                raise ValueError(f"{ref}: cannot supply a model for a do-not-populate footprint")
            models.clear()
            issues.append(f"{ref}: marked do not populate")
            continue
        for index in reversed(range(len(models))):
            model = models[index]
            try:
                if not model.m_Show:
                    del models[index]
                    continue
                model.m_Filename = stage(model.m_Filename)
            except (OSError, ValueError, RuntimeError) as exc:
                issues.append(f"{ref}: {exc if isinstance(exc, ValueError) else 'missing local model'}")
                del models[index]
        if ref in mapping:
            if models:
                raise ValueError(f"{ref}: the board already specifies a local model")
            entry = mapping[ref]
            model = pcb.FP_3DMODEL()
            model.m_Filename = stage(entry["file"])
            model.m_Offset = pcb.VECTOR3D(*entry["offsetMm"])
            model.m_Rotation = pcb.VECTOR3D(*entry["rotationDeg"])
            models.append(model)
    return issues


def check_models(cad, components):
    """KiCad can skip invalid STEP files while still producing a usable board GLB."""
    if not any(c["hasModel"] for c in components):
        return
    with cad.open("rb") as stream:
        magic, version, size, count, chunk = struct.unpack("<4sIII4s", stream.read(20))
        if (magic, version, size, chunk) != (b"glTF", 2, cad.stat().st_size, b"JSON") or count > size - 28:
            raise ValueError("Invalid KiCad GLB header")
        nodes = json.loads(stream.read(count))["nodes"]
    exported = {n["name"] for n in nodes if n.get("name") and ("mesh" in n or n.get("children"))}
    for c in components:
        c["hasModel"] = c["hasModel"] and c["ref"] in exported


def run_cli(work, *args, timeout=60):
    env = dict(os.environ, KICAD_CONFIG_HOME=str(work / "config"), TMPDIR=str(work), LC_ALL="C.UTF-8")
    cmd = [os.environ.get("BLAZE_KICAD_CLI", "kicad-cli"), "pcb", *args]
    with tempfile.TemporaryFile(dir=work) as log:
        result = subprocess.run(cmd, cwd=work, env=env, stdin=subprocess.DEVNULL, stdout=log,
                                stderr=subprocess.STDOUT, timeout=timeout)
        log.seek(0)
        messages = log.read(8192).decode(errors="replace").replace(str(work), ".").strip()
    if result.returncode:
        raise ValueError(f"KiCad {args[0]} failed. {messages[:1000]}")
    return messages


def convert(path, out):
    source, out = path.resolve(strict=True), out.resolve(strict=True)
    if not out.is_dir() or any(out.iterdir()):
        raise ValueError("Use an existing empty private work directory")
    kind = FORMATS.get(source.suffix.lower())
    if not kind:
        raise ValueError("Expected .PcbDoc, .brd or .kicad_pcb")
    raw = read_limited(source, 50 * MIB)
    if kind == "auto" and re.search(
            rb"""<!ENTITY|<xi:include|<!DOCTYPE(?!\s+eagle\s+SYSTEM\s+["']eagle\.dtd["']\s*>)""", raw, re.I):
        raise ValueError("Unsupported XML dependencies")
    with tempfile.TemporaryDirectory(dir=out) as temp:
        work = Path(temp)
        # No adjacent project, rules, scripts or library tables are loaded.
        original = work / ("input" + source.suffix.lower())
        original.write_bytes(raw)
        report = dict(sourceFormat=kind, sha256=hashlib.sha256(raw).hexdigest())
        warnings = []
        if kind != "kicad":
            report["importLog"] = run_cli(work, "import", "--format", kind, "--report-format", "json",
                                          "--report-file", "conversion.json", "-o", "input.kicad_pcb", original.name)
            info = json.loads(read_limited(work / "conversion.json", 2 * MIB))
            if info.get("errors"):
                raise ValueError(f"KiCad conversion errors: {str(info['errors'])[:500]}")
            report["conversion"] = info
            warnings.extend(str(w)[:300] for w in info.get("warnings", [])[:10])
            warnings.extend(s[:300] for s in report["importLog"].splitlines()
                            if not s.startswith(("Importing ", "Successfully saved ")))
        board_path = work / "input.kicad_pcb"
        if board_path.stat().st_size > 100 * MIB:
            raise ValueError("Converted board exceeds 100 MiB")
        board = pcb.LoadBoard(str(board_path))
        if board is None:
            raise ValueError("KiCad could not reload the PCB. Resolve undefined layers or conversion errors in the PCB Editor.")
        report["modelIssues"] = stage_models(board, source, work)
        data, report["silkscreen"], origin = extract(board, source.stem)
        data["sourceSha256"] = report["sha256"]
        data["silkscreen"] = report["silkscreen"]
        report["originMm"] = origin
        warnings.extend(data["warnings"])
        if not pcb.SaveBoard(str(work / "clean.kicad_pcb"), board, True):
            raise ValueError("Cannot prepare normalized PCB")
        warnings += report["modelIssues"][:8]
        run_cli(work, "drc", "--format", "json", "--output", "drc.json", "clean.kicad_pcb")
        drc = json.loads(read_limited(work / "drc.json", 30 * MIB))
        violations = drc["violations"] + drc["unconnected_items"]
        errors = [v for v in violations if v["severity"] == "error"]
        report["drc"] = dict(kicad=drc["kicad_version"], errors=len(errors), unconnected=len(drc["unconnected_items"]),
                             byType=Counter(v["type"] for v in violations))
        warnings.append(f"Standalone KiCad DRC: {len(errors)} errors, {len(violations)-len(errors)} warnings, "
                        f"{len(drc['unconnected_items'])} unconnected. Project rules and schematic were omitted.")
        if errors or drc["unconnected_items"]:
            data["unsupportedNets"] = ["*"]
            warnings.append("DC estimation disabled. Check DRC errors or unrouted connections.")
            warnings.extend(f"{v['type']}: {v['description'][:240]}" for v in errors[:5])
        elif data["unsupportedNets"]:
            warnings.append("DC estimation excludes complex copper, net ties and ambiguous or off-centre pad contacts.")
        report["exportLog"] = run_cli(work, "export", "glb", "--user-origin",
                                      f"{origin[0]:.6f}x{origin[1]:.6f}mm", *EXPORT,
                                      "-o", "cad.glb", "clean.kicad_pcb", timeout=120)
        warnings.extend(s[:300] for s in report["exportLog"].splitlines()
                        if s and not s.startswith(("Binary GLTF file", "Export time")))
        cad = work / "cad.glb"
        if not cad.is_file() or not 28 <= cad.stat().st_size <= 50 * MIB:
            raise ValueError("Missing or oversized CAD export (50 MiB maximum)")
        check_models(cad, data["components"])
        count = sum(not c["hasModel"] for c in data["components"])
        if count:
            warnings.append(f"Footprints without usable 3D models: {count}. Their locations are annotated.")
        data["warnings"] = list(dict.fromkeys(re.sub(r"^\d\d:\d\d:\d\d: ", "", w) for w in warnings))
        write_json(work / "board.json", data)
        write_json(work / "report.json", report)
        for filename in ("report.json", "cad.glb", "board.json"):
            (work / filename).replace(out / filename)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("workdir", type=Path)
    options = parser.parse_args()
    try:
        convert(options.input, options.workdir)
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as e:
        parser.error(str(e))

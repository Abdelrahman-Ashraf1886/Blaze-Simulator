"""Build a UE 5.6 campus smoke cook and exercise the cooked Windows viewer."""

import argparse
import base64
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
WORLD = HERE.parent / "world"
sys.path.insert(0, str(WORLD))
sys.path.insert(0, str(HERE.parent))
from campus_mesh import REVISION, load_revision
from release.headless_bench import build_models, scene
from verify_campus import DEFAULT, check

UE = ROOT / "unreal-renderer"
PROJECT = UE / "BlazeUnreal.uproject"
LEVEL = "/Game/Blaze/Worlds/Alamein"
VIEWER = Path("BlazeUnreal/Binaries/Win64/BlazeUnreal.exe")
APP_VIEW = ROOT / "release/blaze-unreal/Windows"
DEFAULT_ENGINE = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Epic Games/UE_5.6/Engine"
SPEC = "tests/e2e/alamein-unreal.spec.ts"


def require(ok, error):
    if not ok:
        raise ValueError(error)


def file_digest(path):
    require(path.is_file() and path.stat().st_size, f"Missing or empty file: {path}")
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def commands(engine, out, reuse):
    batch = engine / "Build/BatchFiles"
    export = ["blender", "-b", "-t", "4", "--factory-startup", "--python-exit-code", "1", "--python"]
    steps = {}
    if not reuse:
        steps["export"] = [*export, WORLD / "blender_campus.py"]
        steps["roundtrip"] = [*export, WORLD / "roundtrip_campus.py"]
    steps["editor"] = [
        batch / "Build.bat",
        "BlazeUnrealEditor",
        "Win64",
        "Development",
        f"-Project={PROJECT}",
        "-WaitMutex",
        "-NoHotReload",
    ]
    steps["import"] = [
        engine / "Binaries/Win64/UnrealEditor-Cmd.exe",
        PROJECT,
        "-run=pythonscript",
        f"-script={UE / 'build_alamein.py'}",
        "-unattended",
        "-stdout",
        "-FullStdOutLogOutput",
        "-AllowCommandletRendering",
    ]
    steps["cook"] = [
        batch / "RunUAT.bat",
        "BuildCookRun",
        f"-project={PROJECT}",
        "-platform=Win64",
        "-clientconfig=Development",
        "-build",
        "-cook",
        f"-map=/Engine/Maps/Entry+{LEVEL}",
        "-stage",
        "-pak",
        "-archive",
        f"-archivedirectory={out}",
        f"-applocaldirectory={engine / 'Binaries/ThirdParty/AppLocalDependencies'}",
        "-unattended",
    ]
    steps["desktop"] = ["npm.cmd", "run", "build"]
    steps["cameras"] = [
        "node",
        ROOT / "node_modules/@playwright/test/cli.js",
        "test",
        SPEC,
        "--reporter=json",
        f"--output={out / 'test-results'}",
        "--retries=0",
    ]
    return {k: list(map(str, v)) for k, v in steps.items()}


def preflight(engine, steps):
    missing = sorted({Path(cmd[0]).name for cmd in steps.values() if not shutil.which(cmd[0])})
    if sys.platform != "win32":
        missing.append("Windows x64")
    require(not missing, "Unavailable host or build tools: " + ", ".join(missing))
    version = json.loads((engine / "Build/Build.version").read_text(encoding="utf-8-sig"))
    require((version["MajorVersion"], version["MinorVersion"]) == (5, 6), "Expected UE 5.6")
    require(Path(steps["cameras"][1]).is_file(), "Install the project npm dependencies")
    return version


def models():
    rows, ids = load_revision()
    campus = build_models()["sensors"]
    campus.update(
        twinProjectId="AlameinProbe",
        visualization={
            "authoredWorld": True,
            "camera": {"positionM": [0, 0, 0], "quaternion": [0, 0, 0, 1], "fovDeg": 70},
        },
    )
    campus["flightStart"]["environment"] = scene([dict(r, id=i) for r, i in zip(rows, ids, strict=True)])
    # Use a legacy procedural project. No dependency on third-party authored levels.
    legacy = deepcopy(campus)
    legacy.update(twinProjectId="LegacyProbe", twinWorldId="project")
    del legacy["visualization"]["authoredWorld"]
    legacy["flightStart"].update(startPositionM=[0, 0, 1], environment=scene([]))
    mismatch = deepcopy(campus)
    require(rows[415]["id"] == "alm-B1_Interior-415", "Review the changed roof fixture")
    mismatch["flightStart"]["environment"]["obstacles"][415]["center"][2] += 0.03
    return {"legacy": legacy, "campus": campus, "mismatch": mismatch}


def handshake(stream, token):
    def read():
        data = stream.readline(65537)
        require(len(data) <= 65536 and data.endswith(b"\n"), "Invalid control frame")
        return json.loads(data)

    hello = read()
    require(
        hello["type"] == "hello"
        and hello["token"] == token
        and 2 in hello["protocolVersions"]
        and "alamein-v8" in hello["capabilities"],
        "Invalid viewer hello",
    )
    for msg in [
        dict(type="ready", protocolVersion=2, sessionId="1", projectId="AlameinProbe"),
        dict(
            type="worldManifest",
            worldId="alamein",
            frame="map_enu",
            units="m",
            obstacleCount=1240,
            collidersDigest=REVISION,
        ),
    ]:
        stream.write(json.dumps(msg).encode() + b"\n")
    stream.flush()
    status = read()
    require(
        status["type"] == "worldStatus"
        and status["accepted"] is True
        and status["worldId"] == "alamein"
        and status["geometry"] == "authored"
        and status["level"] == LEVEL
        and status["obstacleCount"] == 1240
        and status["collidersDigest"] == REVISION,
        "Wrong viewer level or collision source",
    )
    return status


def probe(exe, out, name, model):
    model_file = out / f"{name}.json"
    model_file.write_text(json.dumps(model), encoding="utf-8")
    log = out / f"{name}.log"
    cmd = [
        exe,
        f"-BlazeModel={model_file}",
        "-windowed",
        "-RenderOffscreen",
        "-unattended",
        "-nosplash",
        f"-abslog={log}",
        "-FORCELOGFLUSH",
    ]
    expected = f"Waiting for the Blaze project {model['twinProjectId']} on 127.0.0.1:14681."
    with socket.socket() as server:
        if name == "campus":
            server.bind(("127.0.0.1", 0))
            server.listen(1)
            token = secrets.token_hex(16)
            cmd.extend([f"-BlazeControl=127.0.0.1:{server.getsockname()[1]}", f"-BlazeControlToken={token}"])
        viewer = subprocess.Popen(cmd, cwd=exe.parent)
        try:
            if name == "mismatch":
                code = viewer.wait(timeout=120)
                require(
                    code == 42
                    and "Alamein level, V8 source tag or mover setup does not match"
                    in log.read_text(encoding="utf-8-sig", errors="replace"),
                    "Expected collision rejection",
                )
                return {"exitCode": code}
            deadline = time.monotonic() + 120
            while time.monotonic() < deadline:
                require(viewer.poll() is None, f"Viewer exited before startup, see {log}")
                if log.is_file():
                    text = log.read_text(encoding="utf-8-sig", errors="replace")
                    if expected in text:
                        break
                time.sleep(0.25)
            else:
                raise TimeoutError(f"Viewer never reported startup, see {log}")
            if name == "legacy":
                return {"receiver": expected}
            marker = f"Loaded authored level {LEVEL}."
            require(marker in text, f"Expected {marker}")
            statuses = []
            server.settimeout(15)
            for _ in range(2):
                # Closing the first client forces a fresh handshake in the same viewer.
                with server.accept()[0] as connection:
                    connection.settimeout(5)
                    with connection.makefile("rwb") as stream:
                        statuses.append(handshake(stream, token))
            return {"loaded": marker, "handshakes": statuses}
        finally:
            if viewer.poll() is None:
                viewer.terminate()
                viewer.wait(timeout=15)


@contextmanager
def desktop_view(archive, destination=APP_VIEW):
    # The unpackaged Electron app uses a fixed path. Save an earlier package
    # beside the new archive and restore it even if Playwright fails.
    destination.parent.mkdir(parents=True, exist_ok=True)
    backup = archive.parent / "previous-Windows"
    present = destination.exists()
    if present:
        require(destination.is_dir() and not backup.exists(), "Cannot safely stage the test viewer")
        destination.rename(backup)
    try:
        archive.rename(destination)
        try:
            yield
        finally:
            destination.rename(archive)
    finally:
        if present:
            backup.rename(destination)


def camera_evidence(report, out):
    require(not report["errors"], "Playwright reported errors")
    require(
        len(report["suites"]) == 1 and report["suites"][0]["file"].endswith("alamein-unreal.spec.ts"),
        "Wrong Playwright spec",
    )
    results = [
        r
        for suite in report["suites"]
        for spec in suite["specs"]
        for test in spec["tests"]
        for r in test["results"]
    ]
    require(len(results) == 1 and results[0]["status"] == "passed", "Missing, skipped or failed camera test")
    frames = {}
    for item in results[0]["attachments"]:
        if item["name"] in ("Engineering entrance", "Onboard"):
            image = base64.b64decode(item["body"], validate=True)
            require(
                item["contentType"] == "image/png" and image.startswith(b"\x89PNG\r\n\x1a\n"),
                "Missing PNG camera evidence",
            )
            target = out / (item["name"] + ".png")
            target.write_bytes(image)
            frames[item["name"]] = file_digest(target)
    require(len(set(frames.values())) == 2, "Expected two different camera frames")
    return frames


def qualify(engine, out, steps, report):
    def run(step, **extra):
        report["gate"] = step
        print(step, flush=True)
        path = out / f"{step}.log"
        with path.open("xb") as log:
            subprocess.run(
                steps[step],
                cwd=ROOT,
                stdout=log,
                stderr=subprocess.STDOUT,
                env={**os.environ, **extra},
                check=True,
            )
        with path.open("rb") as stream:
            report["logs"][step] = hashlib.file_digest(stream, "sha256").hexdigest()
        return path

    if "export" in steps:
        report["gate"] = "host"
        report["engine"] = preflight(engine, steps)
        run("export")
        run("roundtrip")
    report["gate"] = "stage"
    manifest = check()
    count = len(manifest["assets"])
    report["stage"] = {
        "groups": count,
        "digest": REVISION,
        "manifestSha256": file_digest(DEFAULT / "scene.json"),
    }
    if "engine" not in report:
        report["gate"] = "host"
        report["engine"] = preflight(engine, steps)
    run("editor")
    log = run("import")
    marker = f"Built {LEVEL}, {count} visual groups, source {REVISION}"
    require(
        marker in log.read_text(encoding="utf-8-sig", errors="replace"), "No matching import confirmation"
    )
    report["mapSha256"] = file_digest(UE / "Content/Blaze/Worlds/Alamein.umap")
    run("cook")
    archive = out / "Windows"
    exe = archive / VIEWER
    report["viewerSha256"] = file_digest(exe)
    packages = [
        p for p in (archive / "BlazeUnreal/Content/Paks").iterdir() if p.suffix in {".pak", ".utoc", ".ucas"}
    ]
    require(any(p.suffix == ".pak" for p in packages), "Missing Unreal package")
    report["packageHashes"] = {p.name: file_digest(p) for p in packages}
    for name, model in models().items():
        report["gate"] = name
        report[name] = probe(exe, out, name, model)
    run("desktop")
    with desktop_view(archive):
        run("cameras", BLAZE_TEST_WINDOWS_ALAMEIN="1", PLAYWRIGHT_JSON_OUTPUT_FILE=str(out / "results.json"))
        report["frames"] = camera_evidence(
            json.loads((out / "results.json").read_text(encoding="utf-8")), out
        )
    report.update(status="passed", gate="complete")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=DEFAULT_ENGINE, help="UE 5.6 Engine directory")
    parser.add_argument(
        "--reuse-stage", action="store_true", help="Verify existing FBX stage without Blender"
    )
    parser.add_argument("--dry-run", action="store_true", help="Print commands only, no evidence")
    args = parser.parse_args()
    out = ROOT / "release" / datetime.now(timezone.utc).strftime("ue-%Y%m%d-%H%M%S-%f")
    engine = args.engine.resolve()
    steps = commands(engine, out, args.reuse_stage)
    if args.dry_run:
        print(json.dumps(dict(status="not-run", commands=steps), indent=2))
        return 0
    out.mkdir(parents=True)
    print(out)
    report = dict(schema="blaze.alamein.viewer-smoke/1", status="failed", logs={}, commands=steps)
    try:
        qualify(engine, out, steps, report)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as error:
        report["error"] = str(error)
        print(error, file=sys.stderr)
        return 1
    finally:
        (out / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())

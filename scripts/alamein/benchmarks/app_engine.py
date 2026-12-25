"""Build the default desktop engine with the qualified 1 ms contact solver."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from research_engine import ENGINE, EXE, PASSES, ROOT, prepare, smoke


def run(*args, env=None):
    subprocess.run(["cargo", *args], cwd=ROOT, check=True, env=env)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--test", action="store_true", help="Run the complete workspace suite on the desktop solver")
    args = parser.parse_args()
    target = ENGINE / "target"
    app = target / "app"
    # Populate the local cache on a clean checkout. Respect Cargo offline mode.
    host = subprocess.check_output(["rustc", "-vV"], text=True, cwd=ROOT)
    triple, = [s.removeprefix("host: ") for s in host.splitlines() if s.startswith("host: ")]
    # Both desktop releases share one inventory. Fetch their locked sources,
    # without installing cross-compilers, for the offline notice checks.
    targets = dict.fromkeys((triple, "x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu"))
    run("fetch", "--locked", *(arg for t in targets for arg in ("--target", t)),
        "--manifest-path", ENGINE / "Cargo.toml")
    with tempfile.TemporaryDirectory(prefix="blaze-app-") as folder:
        workspace = prepare(Path(folder), PASSES, substep=True)
        if args.test:
            # Select the independent K4 reference for this exact solver.
            run("test", "--workspace", "--offline", "--locked", "--features", "engine-host/autopilot",
                "--manifest-path", workspace / "Cargo.toml", "--target-dir", target, "--no-fail-fast",
                env={**os.environ, "BLAZE_K4_COUPLED_PASSES": str(PASSES)})
            return
        # Keep the real release build available to the existing protocol tests.
        run("build", "--release", "--offline", "--locked", "--features", "engine-host/autopilot",
            "--manifest-path", workspace / "Cargo.toml", "--target-dir", target)
    # A later stock Cargo run (e.g. historical regression tests) can replace
    # target/release. Pin a checked copy for Electron and both installers.
    app.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=app) as folder:
        trial = shutil.copy2(target / "release" / EXE, folder)
        result = smoke(trial)
        os.replace(trial, app / EXE)
    print(app / EXE, json.dumps(result), flush=True)


if __name__ == "__main__":
    main()

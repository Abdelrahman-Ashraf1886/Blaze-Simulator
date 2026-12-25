# Blaze P00 baseline tools

Run from the Blaze repository root with Python 3.9+ and the standard library.
The commands below use a POSIX shell. Point `KIT` at the extracted V8 folder
containing `Blaze`, `Checks` and `Unreal`. Put reports outside the checkout
to avoid dirtying the revision being measured.

## T00.2 · Static V8 preflight

```sh
TOOLS=scripts/alamein/baseline
KIT=/absolute/path/to/BlazeAlamein
OUT="$(mktemp -d)"
BLAZE_ALAMEIN_KIT="$KIT" python3 -B -m unittest discover -s "$TOOLS" -v
python3 -B "$TOOLS/baseline.py" preflight "$KIT" --repo . \
  --vehicle scripts/release/fixtures/self-check.json > "$OUT/preflight.json"
```

Without the kit variable the test runner explicitly skips T00.2. With the variable,
it checks the original, makes a temporary copy, renames `T_ALM_m106358.png` in
the copy and confirms the preflight reports the missing filename. Budget about
110 MB of temporary disk space.

The preflight checks V8 counts and references, mesh face counts, pivot scaling,
material slots, RGB8 PNG integrity, obstacle dimensions, unique IDs and both
routes. Like the starter's verifier it samples every 5 cm or less, using a 0.626 m
radius and a vertical band from 0.02 m to 2.00 m above each nominal floor.
Floor support is sampled under the centerline. This is a static check. Moving
vehicles, tilted rotors, swept volume and imported Unreal transforms need separate
tests. Keep running the original `Checks/verify.py` for the axis permutation tests.

JSON schema `blaze.alamein.baseline/1` records the Git revision, dirty flag,
available local tools, lockfile hashes and Rapier version. Unknown values are null.
Use repeated `--declare key=value` for manually verified tool versions and
`--evidence FILE` for additional logs. The vehicle hash covers the supplied file,
including any extra fixture data. The world hash covers the sorted filename to
SHA-256 mapping of checked assets, including the two route files. Compare these
identities across runs. A passing structural check alone does not prove asset
identity or simulator performance.

## T00.1 and T00.3 · Capture a real headless simulation pair

Build the trusted local sidecar from your selected revision. From a clean checkout,
record the build log and the pinned toolchain for reproducibility.

```sh
cargo build --locked --release --manifest-path simulation-engine/Cargo.toml --bin drone-engine
python3 -B "$TOOLS/capture_pair.py" --repo . --out "$OUT/run-pair"
python3 -B "$TOOLS/baseline.py" compare \
  "$OUT/run-pair/run1.json" "$OUT/run-pair/run2.json" \
  --commands "$OUT/run-pair/requests.ndjson"
```

The capture helper launches two fresh local processes with identical protocol v2
inputs from Blaze's `scripts/release/fixtures/self-check.json`. It runs the
built-in 20 s `balanced_hover` scenario, using the internal controller. It writes
the requests, two sampled responses and `comparison.json` into a **new** folder.
Use `--binary PATH` for a different local build. Default sampling is every 20
physics steps. Use `--interval 1` to compare every recorded step with higher
memory and storage costs.

The pair passes when both scenarios pass, every recorded channel agrees exactly
and the reported final state hashes match. The trace contains motor throttle
outputs from the closed loop. Replaying a prerecorded open-loop motor input
sequence requires a separate runner. The result supplies no evidence of PX4,
ArduPilot, V8 flight, GPU rendering or physical flight accuracy.

## A00.1 · Version manifest

```sh
python3 -B "$TOOLS/baseline.py" manifest --repo . > "$OUT/manifest.json"
```

Each component is `present` (detected on this machine), `pinned-elsewhere`
(not detected, but a repository file names the version) or `absent`. None of
the three is a test result. EGM96 height offset: `geoid_egm96.py`. Contact
rebound and wing-stop status: `known_issues.py`.

## Compare existing traces

`baseline.py compare BEFORE AFTER` reads one sampled `scenario.run` response per
JSON file or numeric CSVs such as `tick,motor.0.throttle,z_m`. Provide two separate
files. Ticks must be strictly increasing nonnegative integers. Channel order
must match. A blank CSV value or JSON null represents a missing channel. A
missing value is different from a numeric zero. The tool rejects empty traces,
non-finite readings and duplicate channels.

The first disagreement reports the tick, channel and both values. Unequal
sample schedules are reported as a tick mismatch. Use `--atol VALUE` only
when a single absolute tolerance is meaningful across all supplied units.
Use `--synthetic` to label artificial inputs. A standalone comparison hashes
an optional command file for provenance and only compares recorded channels.
It cannot certify the commands were executed or detect a difference between samples.

Exit codes are 0 for success, 1 for different traces or a failed scenario, 2
for invalid inputs or unavailable prerequisites. These tools make no network
requests and never modify the starter kit.

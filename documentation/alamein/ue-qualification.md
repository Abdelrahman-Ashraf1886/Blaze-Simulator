# P09 · UE 5.6 Windows viewer qualification

Run this check in an interactive Windows x64 session with a graphics device, the UE 5.6 Editor and Windows C++ toolchain, Python 3.12, Blender, Node, Rust and installed Blaze npm dependencies. Close other Blaze and Unreal sessions first. The standalone smoke tests need UDP 14681 on loopback. Run at the Blaze checkout root.

```powershell
py -3.12 -B scripts/alamein/unreal/qualify_ue.py --engine 'C:\Program Files\Epic Games\UE_5.6\Engine'
if ($LASTEXITCODE -ne 0) { throw 'Viewer qualification failed. Review the printed report directory.' }
```

The default command exports from Blender and reopens every FBX. Use `--reuse-stage` if the entire import set already exists in `unreal-renderer/Intermediate/Alamein`. This skips Blender and still verifies the staged files, hashes, transforms and materials against the source. A missing Windows toolchain fails the run even if those checks pass. Use `--dry-run` to inspect the external build commands only. It prints `not-run` and produces no evidence.

## What a successful run demonstrates

1. The editor target compiles. The Python commandlet reports the expected group count, map and exact V8 collision revision after a successful save. The map file exists. Import updates the generated campus assets and tagged actors in the working project.
2. Unreal Automation Tool builds a Development archive for Entry and Alamein. The script checks the viewer executable and package files in a fresh archive before launching that specific executable.
3. A procedural legacy project with flat ground and a quad starts the receiver. A separate campus launch must log `Loaded authored level /Game/Blaze/Worlds/Alamein.` and confirm the authored level, collision digest and 1,240 obstacles twice on the same process with a forced TCP disconnect between handshakes. The script stops those two viewers after the checks. Raising just the Engineering roof proxy by 3 cm in an otherwise identical model must trigger the specific mismatch log and exit 42.
4. The script rebuilds Blaze, enables the opt-in Windows [Playwright test](../../tests/e2e/alamein-unreal.spec.ts) and uses the new cooked viewer with movers enabled. A skipped test, failure to start flight, missing attachments or identical PNG attachments fails the check.

## Evidence and limitations

Each execution creates a fresh ignored `release/ue-<UTC timestamp>` directory. Read `report.json` for the last gate, result, commands, hashes and accepted handshakes. Inspect `Engineering entrance.png` and `Onboard.png` at full size. Keep the process logs local because they may contain paths or temporary control tokens.

The desktop test temporarily places the new `Windows` directory in the fixed development path `release/blaze-unreal/Windows`. An existing directory moves to `previous-Windows` in the report directory and returns after the test, including on a normal test failure. If the process is forcibly interrupted, inspect these paths before another run. Preserve both archives and restore the original to the development path.

The smoke cook is limited to Entry and Alamein. Full multi-world packaging follows the [renderer guide](../../unreal-renderer/README.md). This test uses the development Electron build with a cooked viewer. T09 still requires the final packaged application, other authored worlds, in-engine camera and surface checks against Rapier, and trajectory comparison with snapshot recovery and actor counts through a disconnect. The double handshake only checks reconnection and world identity.

## Offline regression

```sh
python3 -B -Werror -m unittest discover -s scripts/alamein/unreal -v
```

This checks the command plan, missing tools and version detection, the single-collider negative fixture, handshake rejection, archive restoration and skipped or duplicate camera evidence. It also exercises the portable C++ control tests and desktop-export comparison where their toolchains are present. Track the Windows run separately.

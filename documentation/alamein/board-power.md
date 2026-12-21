# P08 · PCB, power distribution and regulator checks

**Use this for layout review before manufacture.** Blaze imports a physical assembly, identifies its copper routes and estimates steady losses for supported power rails. Check the original design rules in the authoring software. There is no measured qualification for a particular aircraft or PCB yet.

## Open a design

In **Electrical Designer → PCB → Import board…**, select an Altium Designer `.PcbDoc`, a KiCad `.kicad_pcb` or an EAGLE XML `.brd`. Use the layout of the PDB, PCB or power module. A schematic, Gerber set, bare STEP assembly or BOM alone cannot supply this connectivity. Imported formats pass through KiCad 10. Inspect conversion warnings for lost classes, fonts and constraints.

1. **Copper routes** shows projected straight tracks and pad markers. Choose a copper layer and an exact net to inspect its total straight length. This is the sum of segments, including branches. The rectangle shows board extents. The 3D view shows the actual outline. The 2D view omits planes, arcs and via geometry.
2. **3D assembly** opens the model converted locally on import. Drag to orbit, scroll to zoom and choose Top or Bottom to refit. **Silkscreen and source** lists searchable original markings with side and coordinates. Read the footprint list for designators, values and rotation. Amber indicates a missing model. Blank references receive temporary labels. Inspect both faces.
3. **Save .blend** exports the editable CAD assembly and its separate reference text collection. **Mount on top plate** places the model on the vehicle in metres. Set measured mass in Workshop. Move an existing part onto the board with **Attach to PCB**, using either a clear position or a top footprint with no imported model. A blocked footprint fails placement. Moving hardware changes assembly geometry. Connect it separately in Electrical Designer and check pin alignment and clearances. Manually placed parts are distinct from the imported Blender file.
4. **Open from assembly** reads the local design associated with a mounted board. The source, local STEP parts and project rules are never edited. Keep these files with your engineering project. The saved model, editable Blender file and metadata live in the local asset store. Load cases and bench readings are temporary. Moving a project to another machine may require reimporting its board.

## Install the local converters

Install KiCad 10 including `kicad-cli` and its matching `pcbnew` Python bindings, Blender and Python 3.12 with the MCP SDK. Tested with Linux x86-64, KiCad 10.0.8, Blender 4.3.2 and MCP 1.30.0. The desktop package includes the scripts. Install the external applications separately. For a typical Linux checkout, start Blaze from the configured shell.

```sh
python3 -m venv ../board-tools
../board-tools/bin/python -m pip install 'mcp>=1.20,<2'
export BLAZE_BOARD_PYTHON="$PWD/../board-tools/bin/python"
export BLAZE_KICAD_PYTHON=/usr/bin/python3
"$BLAZE_KICAD_PYTHON" -c 'import pcbnew; print(pcbnew.GetBuildVersion())'
kicad-cli version
blender --version
```

Use absolute executable paths in `BLAZE_KICAD_CLI`, `BLAZE_BLENDER` and the two Python settings when tools are outside PATH. On Windows use the Python that ships with KiCad for `BLAZE_KICAD_PYTHON`. Set `BLAZE_KICAD_3DMODELS` to the installed KiCad STEP library root if it differs from `/usr/share/kicad/3dmodels`. Windows and macOS conversions still need testing.

The local MCP server exposes one fixed, argument-free tool, `build_blender_board`, over stdio in the private job directory. It starts Blender in background mode with factory settings and auto-execution disabled. The app reports **Blender MCP** when that call completed. With no Python MCP package it runs the same Blender script directly and reports **Blender headless**. A failed MCP call surfaces as an error.

## Populate the board accurately

Use standalone supplier STEP models and the footprint's own transform. Keep project-relative models below the source folder. When conversion loses a component link, add an optional adjacent file with the same stem. For example, `Power.models.json` beside `Power.PcbDoc` can contain the following mapping.

```json
{
  "U1": {
    "file": "models/regulator.step",
    "offsetMm": [0, 0, 0],
    "rotationDeg": [0, 0, 90]
  }
}
```

Keys are exact, unique reference designators. XYZ translations in mm and rotations in degrees use KiCad footprint-local axes. Omitted transforms default to zero. Match the correct package revision, origin, pin 1 and seating plane. Existing usable models, do-not-populate parts, ambiguous references, external resources and out-of-project paths cannot be overridden this way. The importer limits board files and each GLB to 50 MiB, the mapping to 1 MiB, STEP to 16 MiB per file and 100 MiB total, and the editable project to 128 MiB.

Blender checks substrate width, height and centring to 0.05 mm against the converted outline, independently of component overhang. It also checks thickness when both outer mask faces are available. These are digital consistency checks. Supplier accuracy, actual machining and solder tolerances require measurements. Viewer annotations project 0.015 mm beyond each annotated face. Near edges the viewer shifts lettering inside the assembly extents while preserving anchors. Large generated boards retain visual detail up to one million vertices. Above the normal convex-hull input budget, the importer verifies vertex bounds and Workshop uses a conservative box for collisions. Holes and component gaps cannot be tested with that box.

## Exercise the electrical path

Choose input + and return pads, feed voltage measured across the two pads, finished copper thickness in µm, and copper temperature. Add one or more output pad pairs. Enter the DC supply current for each load, or use the maximum motor demand associated with an already wired ESC. That figure excludes ESC losses. For a regulated supply, enter its upstream input voltage and measured or specified efficiency at this load. This estimates upstream current and conversion loss from the supplied operating point.

Each rail must form a tree of straight segments on one layer with explicit end junctions. The two rails can be on different layers. Downstream currents add on shared trunks. Each segment uses R = ρ(T) L / (width × thickness), voltage drop I R and loss I²R. For each output, subtract the drops on both rails. Distribution efficiency is the sum of delivered load powers divided by feed power. The highlighted maximum A/mm² identifies a narrow, heavily loaded segment. It does not establish a safe current rating.

- **Design-rule check.** Standalone KiCad errors or unrouted connections disable the board estimate. The original project, schematic and custom rule files are outside the conversion. A standalone failure may reflect lost constraints. A clean standalone check cannot establish manufacturability.
- **Topology.** Unknown or ambiguous paths, planes, vias, arcs, net ties, shorts, loops, parallel paths, mixed layers on a rail and unsupported pad contacts withhold a result. Inspect the layout and use a field solver for distributed current in planes and via arrays.
- **Scope.** Uniform copper and ideal contacts at a fixed temperature. No pad spreading, connector resistance, self-heating, switching ripple, EMI, signal integrity, fault-current prediction or coupling back into the flight integrator.
- **Bench comparison.** Enter measured feed voltage and all output currents manually, then enter each differential output voltage under **Compare with a bench measurement**. The panel reports predicted minus measured voltage, efficiency error in percentage points and inferred loss. This assumes the measured currents account for the whole board input. Editing the case clears readings. Keep calibrated meter uncertainties, temperature and board revision with independent bench records.

## Reproduction and evidence

Use the [demo](../../scripts/alamein/boards/demo.kicad_pcb) with input J1.1 / J1.2, output J2.1 / J2.2, 16 V, 10 A, 35 µm and 20 °C. Two traces each measure 30 × 2 mm. The hand calculation gives 7.38916 mΩ per rail, 1.47783 W total copper loss, 15.85222 V at J2 and 99.07635% distribution efficiency. An illustrative 90% converter gives 89.16872% overall. The automated 15.84 V bench entry is a synthetic test value.

The [KiCad Altium QA board](https://github.com/KiCad/kicad-source-mirror/blob/717864d56427bc885c10852d9cb1e5272e6f12d1/qa/data/pcbnew/plugins/altium/HiFive/HiFive1.B01.PcbDoc) had SHA-256 `f3289722b2f5095fc76052acc8f2bd4f11cb2dc7b222607ea3d816d077f90da4`. The measured digital outline was 68.58 × 53.34 mm. The import preserved 116 footprints, 438 pads, 1,154 straight segments and 152 silkscreen entries. Four references were blank. No usable component models accompanied the standalone file. A PWR constraint did not transfer. DRC failed and the UI withheld DC results. A separate transform check used an illustrative STEP at C4. An EAGLE QA board, `issue18515.brd`, imported two footprints, four pads and one track. Its DRC also blocked the estimate. Neither board provides a physical accuracy benchmark.

```sh
boards=scripts/alamein/boards
"$BLAZE_KICAD_PYTHON" -B "$boards/test_import_board.py" -v
"$BLAZE_BOARD_PYTHON" -B "$boards/test_blender_board.py" -v
npx vitest run tests/unit/board-power.test.ts tests/unit/board-store.test.ts
# Build Blaze first. Omit BLAZE_TEST_HIFIVE to run the demo only.
BLAZE_TEST_CAD=1 BLAZE_TEST_HIFIVE=/absolute/path/HiFive1.B01.PcbDoc npx playwright test tests/e2e/board.spec.ts
```

For a standalone inspection create an empty directory, run `import_board.py SOURCE DIRECTORY` under the KiCad interpreter, then `board_mcp.py DIRECTORY --build` under the MCP interpreter. Keep `report.json` for the conversion record. `board.json` contains the source board digest, nets, labels and geometry. The editable file, its GLB and the mode indicator are produced in the same folder.

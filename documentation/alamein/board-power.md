# P08 · PCB, power distribution and regulator checks

**Use this for layout review before manufacture.** Blaze imports a physical assembly, identifies its copper routes and estimates steady losses for supported power rails. Check the original design rules in the authoring software. There is no measured qualification for a particular aircraft or PCB yet.

## Open a design

In **Electrical Designer → PCB → Import board…**, select an Altium Designer `.PcbDoc`, a KiCad `.kicad_pcb` or an EAGLE XML `.brd`. Use the layout of the PDB, PCB or power module. A schematic, Gerber set, bare STEP assembly or BOM alone cannot supply this connectivity. Imported formats pass through KiCad 10. Inspect conversion warnings for lost classes, fonts and constraints.

1. **Copper routes** shows straight tracks, pad markers, supported through vias and saved copper fills with their cutouts. Choose a layer and an exact net to inspect its total straight length, including branches. The rectangle shows board extents. The 3D view shows the actual outline. Arcs and unsupported copper can be missing from the projection. Filter dense designs to 4,000 objects or fewer to display the copper.
2. **3D assembly** opens the model converted locally on import. Drag to orbit, scroll to zoom and choose Top or Bottom to refit. **Silkscreen and source** lists searchable original markings with side and coordinates. Read the footprint list for designators, values and rotation. Amber indicates a missing model. Blank references receive temporary labels. Inspect both faces.
3. **Save .blend** exports the editable CAD assembly and its separate reference text collection. **Mount on top plate** places the model on the vehicle in metres. Set measured mass in Workshop. Move an existing part onto the board with **Attach to PCB**, using either a clear position or a top footprint with no imported model. A blocked footprint fails placement. Moving hardware changes assembly geometry. Connect it separately in Electrical Designer and check pin alignment and clearances. Manually placed parts are distinct from the imported Blender file.
4. **Open from assembly** reads the local design associated with a mounted board. The source, local STEP parts and project rules are never edited. Keep these files with your engineering project. The saved model, editable Blender file and metadata live in the local asset store. Load cases and bench readings are temporary. Moving a project to another machine may require reimporting its board.

## Feed the flight ESCs from the board

Mount the imported board. In **Electrical Designer → PCB**, choose the source and one output pair shared by all ESCs, with the upstream converter disabled. Solve the board and click **Use … mΩ as flight ESC feed**. The prompt shows the fixed copper loop resistance derived from the positive and return paths as total copper loss divided by current squared. The 10 A straight-trace example yields 14.778 mΩ. The current entered for this calculation does not override flight demand.

Every integration step solves the pack and copper drop together. The live **PCB supply** graph and the **Battery** recording layout show `board.busVoltage` and `board.loss`. Pack voltage and battery heat stay on the cell side. Maximum thrust and the fitted thrust curve account for the extra resistance once. The saved feed contains the model identity, pads, fixed temperature and resistance. Subsequent study edits require reapplying. Removing the model or removing the flight feed clears the selection. Older aircraft retain their previous behavior.

### Separate ESC outputs

For separate taps use one load row per motor mount, in the displayed mount order, with the converter disabled. Enter the supply current for each row or select a wired ESC for its study current. Click **Solve copper network**, review the positive and return pad pair beside each motor, then click **Use 4 ESC outputs in flight** for a quad. The current selector only controls the static study. The pad assignment saved against each motor mount controls the flight. Changing a motor on the same mount preserves that assignment. Reapply the feed after changing the number of mounts.

For two to eight distinct taps, Blaze halves one load at a time and divides each measured change in drop by the current change. The resulting transfer resistance matrix Z includes both rails. The entry Zᵢⱼ is the drop at output i per amp drawn at j. Diagonal entries are single-tap loop resistances. The off-diagonal terms include all shared copper. The solver checks reciprocity, positive definiteness and agreement with the original drops before enabling the feed. Identical or electrically dependent outputs are unsupported. The original one-pair workflow remains available for a common bus.

At every Runge–Kutta stage, the [engine](../../simulation-engine/engine-core/src/propulsion/ports.rs) solves for the winding currents using the actual effective duties and shaft speeds. The ideal ESC supply currents I are signed. The drop vector is Z I and heat is Iᵀ Z I. The minimum ESC input voltage appears on the bus gauge. Each recorded winding current uses its own input voltage. Hover, maximum thrust and the thrust curve use the corresponding coupled equilibrium. The built-in centre-of-mass offset trim check still requires a common bus and refuses separate taps.

#### Copper heating in flight

On by default in the app whenever a PCB feed is set (**Setup → Detailed physics → PCB heating**). The app takes the board size from the imported model, 25 W/m²K of cooling on both faces, a 1.6 mm laminate and the flight's air temperature. The cooling figure is an assumption.

Add `boardThermal` beside `boardResistanceOhm` or `boardPortsOhm` in the engine's propulsion definition to let the copper warm up during the flight. It takes `solvedTempC`, `ambientC`, `thermalResistanceKPerW` and `heatCapacityJPerK`. The [model](../../simulation-engine/engine-core/src/propulsion/thermal.rs) keeps one temperature for the whole board, multiplies the entire resistance matrix by the copper factor and integrates C dT/dt = P − (T − T_amb)/R_th exactly over each step. The battery reading then reports temperature, copper heat, rejected heat and whether the present current has no thermal equilibrium. Without the option three recorded flights keep their exact hashes. [Tests](../../simulation-engine/engine-core/tests/alamein_board_thermal.rs) compare with the closed-form solution including resistance feedback.

On the quad PDB fixture a 60 s sprint at 85% raised the copper from 25 °C to 83.3 °C and its loss from 3.32 W to 4.09 W (+23%). The lowest ESC input fell by a further 49 mV. The heat balance closed to 4 × 10⁻¹² J of 248 J. See the [data](evidence/P08-board-heat.csv), the [summary](evidence/P08-board-heat.json) and the [runner](../../scripts/alamein/benchmarks/p08_board_heat.py). The 25 K/W thermal resistance is an assumption for still air and dominates the result. One node averages over the laminate, so a narrow track runs hotter. No board was measured.

The quad PDB on the ready-made survey quad, flown in the desktop app. KiCad 10 was not available on this machine, so the 3D board was drawn from the saved KiCad import of the same file. The pads have no connector models.

| Mounted | In flight, with copper loss and temperature |
| --- | --- |
| ![Mounted](evidence/P08-app-pcb-mounted.png) | ![Flight](evidence/P08-app-flight.png) |

The converter and transient contact calculations remain separate studies. A selected feed does not establish that the component ratings or the board are adequate. See the [external converter and physical-board comparisons](board-bench.md).

### Four-output KiCad check

Use the [quad PDB](../../scripts/alamein/boards/quad-pdb.kicad_pcb) and its [imported geometry](evidence/P08/quad-pdb.json). The 40 × 20 mm test board has a battery at J1 and ESCs at J2 through J5. On each connector, pad 1 is positive and pad 2 is return. Set 16 V, 35 µm copper at 20 °C and loads of 2, 3, 4 and 5 A. Each two-rail section contributes 3.940887 mΩ. The sections carry 14, 12, 9 and 5 A respectively. The expected total loss is **1.757635 W** and the last input receives **15.842365 V**. KiCad 10.0.8 reported zero errors, zero unconnected items and five library warnings. Blender 4.3.2 reopened the five reference labels. The fixture contains wire pads and no component solids. These checks cover CAD conversion and arithmetic only.

The [live check](../../scripts/alamein/boards/check_quad_ports.py) uses the release self-check quad with its synthetic 10 V supply and five one-second collective settings. It reconstructs each section current from the downstream motor currents at every millisecond. On the debug sidecar the largest power discrepancy was 2.28 × 10⁻¹³ W or less across 5,000 samples. The lowest ESC voltage reached 7.597 V and the peak instantaneous copper loss reached 107.53 W. A rectangular sum gives 6.9204 J of copper heat. The test compares the numerical results against circuit equations. It does not predict safe ampacity, temperature rise or actual flight performance.

Run from the repository root with KiCad Python, Blender and the project dependencies installed.

```sh
out=$(mktemp -d)
"$BLAZE_KICAD_PYTHON" -B scripts/alamein/boards/import_board.py scripts/alamein/boards/quad-pdb.kicad_pcb "$out"
blender -b --factory-startup --python-exit-code 1 -P scripts/alamein/boards/blender_board.py -- "$out"
BLAZE_QUAD_PDB="$out/board.json" node_modules/.bin/vitest run tests/unit/board-ports.test.ts
cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-core --lib board_
cargo test --locked --manifest-path simulation-engine/Cargo.toml -p engine-host --test flight_session board_
python3 -B scripts/alamein/boards/check_quad_ports.py --engine simulation-engine/target/debug/drone-engine --board "$out/board.json"
```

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

Choose **Use imported foil** when the normalized KiCad stackup specifies every copper thickness. Otherwise the manual value applies to all layers. Enter barrel plating for vertical current paths, and choose one connection face for the through-hole terminals. Surface-mount terminals use their own layer. Check that the nominal bore represents the pre-plating drill diameter. The barrel area is πt(d − t) for thickness t and drill diameter d. Length is measured between foil midplanes. Without a stackup, a two-layer board uses the nominal board thickness instead. Reimport older designs to pick up layer data. Saved designs without layer data support only single-layer trees on each rail.

The solver balances currents through straight segments and parallel paths with explicit end junctions. Each element uses R = ρ(T) L / area, voltage drop I R and loss I²R. Subtract both rail drops at each output. Distribution efficiency is the sum of delivered load powers divided by feed power. The maximum A/mm² is the highest element density, measured normal to a cell face in sheet regions. It does not establish a safe current rating or a converged local maximum.

For a plane or a large design, choose **Solve copper network**. Blaze runs the calculation in a worker and clears the result on edits. For a filled layer, each cell represents the union of saved copper islands and tracks on that net. Holes and thermal reliefs are preserved. Pad faces and via lands are ideal equipotential disks with the inscribed contact diameter. Refill zones and save them in the original design before importing. An unfilled outline cannot supply its copper geometry.

Set **Coarse grid** between 0.05 and 2 mm. The solver repeats the calculation at half that pitch and reports the largest change in terminal drop relative to the refined value. It withholds results above 10% change. Whole cells erode narrow features. Reduce pitch if a neck or thermal spoke vanishes. If a rail exceeds 24,000 nodes, 50,000 links or the iteration budget, isolate a smaller circuit or increase pitch and repeat the convergence check. The table shows up to 200 elements by loss. The totals use all elements.

- **Design-rule check.** Standalone KiCad errors or unrouted connections disable the board estimate. The original project, schematic and custom rule files are outside the conversion. A standalone failure may reflect lost constraints. A clean standalone check cannot establish manufacturability.
- **Topology.** An affected net is excluded for unsupported copper such as arcs, blind or buried vias, noncircular plated holes, ambiguous pad contacts and net ties. Floating islands, overlapping conductors outside supported junctions and incomplete stack data can also block a case.
- **Scope.** DC assumes fixed load current, uniform temperature and ideal terminals. Pad spreading, solder joints, contact variation, signal integrity, and fault currents remain outside the model.
- **Bench comparison.** Enter measured feed voltage and all output currents manually, then enter each differential output voltage under **Compare with a bench measurement**. The panel reports predicted minus measured voltage, efficiency error in percentage points and inferred loss. This assumes the measured currents account for the whole board input. Editing the case clears readings. Keep calibrated meter uncertainties, temperature and board revision with independent bench records.

## Additional electrical checks

**Contact loss and board heating** applies one measured resistance per pin to the supply pair and each distinct output pad. Shared returns carry the summed load current. This separate case treats the feed voltage as the voltage upstream of the added contacts. Supply measured thermal resistance and heat capacity for the assembly in the expected airflow. The initial copper temperature is ambient. A single thermal RC with temperature-dependent copper loss predicts average temperature and minimum load voltage. Results are withheld for unstable heating, a reached temperature limit or an exhausted rail. A local hot spot or converter heat requires separate analysis.

**Buck ripple, load step and conducted noise** models an ideal fixed-duty buck, independent of the heating study. Give the input voltage, switching frequency, inductance, output capacitance and ESR. A positive load step starts at switch turn-on and scales the output loads proportionally. Keep the observation window shorter than the feedback response and within 128 switching periods. The model requires continuous conduction, an underdamped LC and switching frequency at least four times the LC resonance. It checks the peak current against the supplied limit. The estimated receiver voltage uses only the input-current fundamental and a measured transfer impedance at that frequency. It excludes parasitics, control response, switching loss, other harmonics and radiated emissions. EMC compliance requires independent measurements.

## Reproduction and evidence

Use the [demo](../../scripts/alamein/boards/demo.kicad_pcb) with input J1.1 / J1.2, output J2.1 / J2.2, 16 V, 10 A, 35 µm and 20 °C. Two traces each measure 30 × 2 mm. The hand calculation gives 7.38916 mΩ per rail, 1.47783 W total copper loss, 15.85222 V at J2 and 99.07635% distribution efficiency. An illustrative 90% converter gives 89.16872% overall. The automated 15.84 V bench entry is a synthetic test value.

The [multilayer fixture](../../scripts/alamein/boards/multilayer.kicad_pcb) uses the same terminal names, voltage, current and temperature. Select the imported 35 µm foils, 25 µm plating and a 0.125 mm coarse grid. VBAT follows two 0.4 mm bores between the front and back layers. GND uses a saved return plane with thermal spokes and a 2 × 2 mm cutout. The 0.0625 mm grid gives 1.0525 W loss and 99.342% efficiency. The return drop changes by about 8.7% during refinement. These digital results demonstrate grid sensitivity and are not measurements.

On the straight demo the automated thermal case uses 1 mΩ per contact, 10 K/W, 2 J/K and 20 s from 20 °C, giving 0.4 W contact loss. The switching example uses 24 V input, 400 kHz, 10 µH, 100 µF and 10 mΩ ESR, then adds 1 A for 10 µs. With a 20 A limit and illustrative 5 mΩ transfer impedance, the minimum feed is 15.887 V. The unit tests compare these waveforms with independent numerical integration.

The [KiCad Altium QA board](https://github.com/KiCad/kicad-source-mirror/blob/717864d56427bc885c10852d9cb1e5272e6f12d1/qa/data/pcbnew/plugins/altium/HiFive/HiFive1.B01.PcbDoc) had SHA-256 `f3289722b2f5095fc76052acc8f2bd4f11cb2dc7b222607ea3d816d077f90da4`. The measured digital outline was 68.58 × 53.34 mm. The import preserved 116 footprints, 438 pads, 1,154 straight segments and 152 silkscreen entries. Four references were blank. No usable component models accompanied the standalone file. A PWR constraint did not transfer. DRC failed and the UI withheld DC results. A separate transform check used an illustrative STEP at C4. An EAGLE QA board, `issue18515.brd`, imported two footprints, four pads and one track. Its DRC also blocked the estimate. Neither board provides a physical accuracy benchmark.

```sh
boards=scripts/alamein/boards
"$BLAZE_KICAD_PYTHON" -B "$boards/test_import_board.py" -v
"$BLAZE_BOARD_PYTHON" -B "$boards/test_blender_board.py" -v
npx vitest run tests/unit/board-*.test.ts
# Build Blaze first. Omit BLAZE_TEST_HIFIVE to run the KiCad fixtures only.
BLAZE_TEST_CAD=1 BLAZE_TEST_HIFIVE=/absolute/path/HiFive1.B01.PcbDoc npx playwright test tests/e2e/board.spec.ts
```

For a standalone inspection create an empty directory, run `import_board.py SOURCE DIRECTORY` under the KiCad interpreter, then `board_mcp.py DIRECTORY --build` under the MCP interpreter. Keep `report.json` for the conversion record. `board.json` contains the source board digest, nets, labels and geometry. The editable file, its GLB and the mode indicator are produced in the same folder.

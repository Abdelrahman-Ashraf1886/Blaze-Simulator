# Rules for catalog models

This folder holds detailed 3D models of specific library parts. The app draws them in the viewport, while size, collisions and checks use the part's stated envelope.

## Physics

| Rule | Checked |
| --- | --- |
| 1. Use values in this order: measured or entered, stated by the maker, calculated from the model, simple shape. Always show which one is in use. | by eye |
| 2. Use every dimension the maker states, including internal ones such as the stator. | outside: test; inside: by eye |
| 3. Every piece has a real material with a cited density, and is marked rotating or fixed. Pieces do not overlap. | material/density/rotating: test; overlap: `npm run models` |
| 4. Calculated mass for the pieces covered by the stated mass is within 10 % of it. Fix the estimates before comparing and never tune them to fit. A matching mass does not prove the inertia, so rotating and fixed mass are reported separately. A model that misses the 10 % limit may be marked looks-only. Its physics file must include `looksOnly: { reason }` with a non-empty reason string, and this README must list its calculated and stated mass. The simulation never uses its calculated values, and it must meet every other rule. | 10 % and looks-only reason: test; the rest by eye |
| 5. Every calculated value has a low and a high. | test |
| 6. Use a calculated value in the simulation only if it changes a result by more than about 1 %. | by eye |

## Model

| Rule | Checked |
| --- | --- |
| 7. The library states the part's full size. The model fills it and never goes outside it. | test |
| 8. The header lists what is Stated (with link and date), Estimated and Left out. | present: test; true: by eye |
| 9. `units("mm")`, Z up, +X forward, centred. Stated dimensions are named values at the top. | `units("mm")`: test; the rest by eye |
| 10. Passes Sculta's strict check, with at most 15,000 triangles and 500 kB. | `npm run models` and test |
| 11. Only material names from `../materials.ts`. No logos, text or copied images. | names: test; the rest by eye |
| 12. The exported file matches its source. | test, by hashes |

If a model cannot meet a rule, stop and say so. Do not loosen the rule.

## Looks-only models

- Pixhawk 6C (`pixhawk6c`) has a calculated mass of 48.60 g against 59.3 g stated.
- M10 and M9N GPS (`m10gps`) have a calculated mass of 26.75 g against the 31.5 g housing reference, which excludes the estimated cable and plug mass from the stated 36.8 g.
- PM02 V3 (`pm02`) has a calculated mass of 4.15 g against 20 g stated, which includes its XT60 input and output leads.
- PM06 V2 (`pm06`) has a calculated mass of 7.10 g against 24 g stated, which includes its XT60 battery lead.
- SiK Telemetry Radio V3 (`sikv3`) has a calculated mass of 15.13 g against 23.5 g stated, which includes its antenna.

## Adding a model

1. Write `<name>.sculta` with the header sections, `units("mm")`, named stated dimensions and one variable per piece.
2. Write `<name>.physics.json` with `statedMass` (`g`, `note`) and `pieces` keyed by piece name:
   - `rotating`: boolean (`true` for rotating pieces, `false` for fixed).
   - `inStatedMass`: optional boolean, defaults to `true`. Set to `false` for items omitted from the stated mass. These pieces still count toward total mass and their rotating or fixed quantities.
   - `material`: material name string.
   - `density`: `value`, `low`, `high` (g/cm³) and `source`.
   - `fill`: `value`, `low`, `high` and `note` — solid share of the drawn volume (0 to 1).
   - `extent`: `low`, `high` (`0 < low <= 1 <= high`) and `note` — how far the drawn volume may be off, used only for the range.
3. Run `npm run models -- <name>` with Sculta 0.4.6 on `PATH` or `SCULTA` set to its executable path. This exports `<name>.glb`, checks clearances and writes `calculated`.
4. Register the model in `index.ts`.
5. Run the unit test (`tests/unit/catalog-models.test.ts`).
6. Look at it in the app.

## Not covered by these rules

The frame follows the user's own dimensions, so it is drawn in code (`../frame-shapes.ts`) and its mass follows the same outline (`../frame-mass.ts`). With a plate thickness, two centre plates clamp the arms: the bottom plate lies below z = 0 and the top plate above the arms (`../frame-geometry.ts`). A model sits on its mount's face, so its own origin and Z-up rule above still apply. Sculta is GPL-3.0 and is not bundled; only its output ships.

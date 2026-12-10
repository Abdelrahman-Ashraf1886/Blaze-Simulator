# Rules for catalog models

This folder holds detailed 3D models of specific library parts. The app draws them in the viewport, while size, collisions and checks use the part's stated envelope.

## Physics

| Rule | Checked |
| --- | --- |
| 1. Use values in this order: measured or entered, stated by the maker, calculated from the model, simple shape. Always show which one is in use. | by eye |
| 2. Use every dimension the maker states, including internal ones such as the stator. | outside: test; inside: by eye |
| 3. Every piece has a real material with a cited density, and is marked rotating or fixed. Pieces do not overlap. | material/density/rotating: test; overlap: `npm run models` |
| 4. Calculated mass is within 10 % of the stated mass. Fix the estimates before comparing and never tune them to fit. A matching mass does not prove the inertia, so rotating and fixed mass are reported separately. | 10 %: test; the rest by eye |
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

## Adding a model

1. Write `<name>.sculta` with the header sections, `units("mm")`, named stated dimensions and one variable per piece.
2. Write `<name>.physics.json` with `statedMass` (`g`, `note`) and `pieces` keyed by piece name:
   - `rotating`: boolean (`true` for rotating pieces, `false` for fixed).
   - `material`: material name string.
   - `density`: `value`, `low`, `high` (g/cm³) and `source`.
   - `fill`: `value`, `low`, `high` and `note` — solid share of the drawn volume (0 to 1).
   - `extent`: `low`, `high` (`0 < low <= 1 <= high`) and `note` — how far the drawn volume may be off, used only for the range.
3. Run `npm run models -- <name>` with Sculta 0.4.6 on `PATH` or `SCULTA` set to its executable path. This exports `<name>.glb`, checks clearances and writes `calculated`.
4. Register the model in `index.ts`.
5. Run the unit test (`tests/unit/catalog-models.test.ts`).
6. Look at it in the app.

## Not covered by these rules

The frame follows the user's own dimensions, so it is drawn in code (`../frame-shapes.ts`) and its mass follows the same outline (`../frame-mass.ts`). Sculta is GPL-3.0 and is not bundled; only its output ships.

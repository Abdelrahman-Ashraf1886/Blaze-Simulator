# Aerodynamics analyser

The app's **Analysis › Aerodynamics** report runs this analyser on the build. It is the drone aerodynamics analyser 1.0 (`drone_aero/`) from the ML model handover. The trained model is inside it, at `drone_aero/data/trained_model.json`. Accuracy and limits are in `MODEL-RESULTS.md`.

## Set it up

```
npm run aero:setup
```

This creates `.venv` here with numpy, scipy, trimesh, manifold3d, pillow and networkx. The app looks for Python in this order: `BLAZE_AERO_PYTHON`, then `.venv`, then `python3` / `py -3`.

## How the app uses it

1. **Engineering Analysis › Export for ML model** saves the build as a design file (`drone-aero-design`, version 1). It lists every part except the propellers, with its kind, shape, size and place, plus the rotor centres, propeller size and take-off mass. `src/features/analysis/aero-design.ts` builds it, and `drone_aero/design.py` defines the format. Units are metres, with body axes x forward, y left, z up.
2. The Aerodynamics report builds the same file and runs:

   ```
   python -B blaze_aero.py DESIGN.json [--speed M/S] [--rho KG/M3] [--formulas] [--export-dir DIR]
   ```

   This calls `drone_aero.analyse_design` and prints `{"ok", "report", "markdown", "model", "accuracy", "spec"}` as JSON.
3. `accuracy` is shown at the top of the report. It holds the trained model's scores on drones it never saw, taken from `trained_model.json`. It also gives this design's distance to the nearest training drone, compared with the model's own limit for a familiar design, and the known gap to NASA's wind-tunnel drones.
4. `--formulas` uses the hand formulas without the trained model. `--export-dir` also writes `design.json`, `airframe.stl` and `spec.json`, so `python -m drone_aero design.json` gives the same report.

## Improving the model

The model is supervised: it learns drag from OpenFOAM airflow simulations. To improve it, simulate more designs like the ones it gets wrong, using the notebook `train_drone_analyser.ipynb`. Then copy the new `trained_model.json` to `drone_aero/data/`.

The UIUC propeller data (`drone_aero/data/uiuc_static.json`, and the trained propeller network) states no licence. Ask its authors before you publish or sell a build that includes it.

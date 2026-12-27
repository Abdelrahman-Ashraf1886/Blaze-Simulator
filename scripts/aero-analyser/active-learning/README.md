# Active learning for the drag model

The drag model learns from OpenFOAM airflow simulations. Nothing on this computer can make new ones.
So we pick the designs where the model is most likely wrong, simulate them in Colab, and retrain there.

Never train the model on its own predictions, or on the simulator's typed-in drag coefficient.
That makes it more confident, not more accurate.

## The loop

1. **Make the queue.** Put design files in a folder ("Export for ML model" writes them). Then run, from `scripts/aero-analyser`:

   ```
   .venv/bin/python -B active-learning/make_queue.py DESIGNS_FOLDER
   ```

   It writes `active-learning/queue/NNNN-name.json` and `queue.csv`. The CSV says why each design was picked.
   For a second queue, use `--start 101` (or any number not used yet), so the new results do not overwrite old ones.

2. **Simulate in Colab.** Open `train_drone_analyser.ipynb`. In the settings, turn on `SAVE_TO_DRIVE`.
   Paste `simulate_queue_cell.py` into a new cell after "Run extra simulations".
   Choose Runtime > Run all. The new cell asks for the queue files, or reads them from `/content/queue`.
   Each design takes about 8 minutes. Results go to `drone_training/simulations/open-blaze-NNNN.json` in Drive.

3. **Retrain.** Part 2 of the notebook runs after the new cell and picks up every `open-*.json`, so Run all retrains on them too.
   If you only ran the new cell, run Part 2 and "Save the trained model" again.

4. **Install the new model.** Download `trained_model.json` and copy it to `scripts/aero-analyser/drone_aero/data/`.

5. **Check.** Copy the `open-blaze-*.json` files from Drive to a folder here, then run:

   ```
   .venv/bin/python -B active-learning/check_simulations.py RESULTS_FOLDER
   ```

   It prints the OpenFOAM drag for each design next to the model's prediction when queued, the current trained model, and the formulas.
   Run it once with the old model to see its mistakes, and once with the new one.

## Things to know

- Each queue file is a normal design file plus `pitch_deg` and `queue`.
  `pitch_deg` is the attitude to simulate at. Negative is nose down. It is minus `nose_down_deg` from the analyser's report.
- Queue files set `speed_ms` to 12.19 m/s, the speed of every training simulation. The design's own speed is in `queue.design_speed_ms`.
- The notebook leaves out a simulation that does not settle, or whose drag is outside 0.001 to 0.1 m². `make_queue.py` skips designs it expects to fail this way.
- After retraining, the queued drones are training drones. Their "trained" error in `check_simulations.py` is then no longer a fair test.
  The fair checks are the notebook's cross-validated scores, and the "queued" column.
- The Colab cell could not be run here, because OpenFOAM is not installed. It was checked by reading, and by a dry run with the simulation step replaced.

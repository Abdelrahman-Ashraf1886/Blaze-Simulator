# Drone aerodynamics model, version 1.0

It reads a drone design, reports how good its aerodynamics are, and suggests improvements that Claude can act on.

| File | Use |
| --- | --- |
| `drone-analyser-1.0.mcpb` | The Claude tool with the trained model inside. See `INSTALL.md` |
| `train_drone_analyser.ipynb` | Colab notebook that trains and tests the model |
| `trained_model.json` | The trained model |
| `simulator-export/` | The input file format for the Blaze simulator, with export code, a test and an example |
| `example-report/` | The report for the simulator's 13-inch survey quad |
| `test-results.png` | Predicted against simulated drag |
| `simulations/`, `source.zip` | New airflow results and all the source code |

## Type of learning

Supervised learning. The model sees designs together with their simulated drag and learns to predict drag for a new design. A Gaussian process corrects physics formulas for drag, and a small neural network predicts propeller performance from wind tunnel data.

## Test results

Drag error is the average gap to our own airflow simulations, on designs that were not used for training.

| Input | Test designs | Formulas only | Trained model | True value inside the range |
| --- | --- | --- | --- | --- |
| Labelled design file | 48 drones, each hidden in turn | 8% | 6% | 94% |
| Labelled design file | 12 separate test drones | 8% | 8% | 92% |
| Labelled design file | 3 Blaze ready-made quads | 3% | 7% | 100% |
| Plain 3D model | 72 drones, each hidden in turn | 15% | 13% | 92% |
| Plain 3D model | 20 separate test drones | 14% | 11% | 90% |
| Plain 3D model | 3 Blaze ready-made quads | 7% | 6% | 100% |

- **Choosing the better of two designs:** when predicted drag differed by 10% or more, the model agreed with simulation in 94 of 96 pairs for design files, and 202 of 219 for plain 3D models. Treat smaller differences as a tie.
- **Largest single errors on the test drones:** 23% with design files, 42% with plain 3D models.
- **Suggestions:** on the survey quad, moving the GPS onto the plate was predicted to cut drag by 13.7%, and simulation gave 12.7%. Adding 25% thinner arms was predicted at 18.1% in total, and simulation gave 14.7%.
- **Propellers:** 11% average error in hover efficiency on 47 propellers the model had not seen.

The gain from training is small for labelled designs, and on the three Blaze quads the formulas alone were closer. Knowing the part types is what helped most.
Some test scores were seen on an early draft before the last fixes, so they may be slightly optimistic.

## Limits

- **Real drones have more drag than predicted.** On four drones measured by NASA, predictions were 7% to 49% too low. Three of those shapes were sized from photos, and our models leave out cables and small fittings.
- The simulations use one mesh size and one speed, 12.19 m/s. Finer meshes changed drag by up to about 6%.
- Of the 60 new Blaze-style drones, 35 have four rotors, 13 have six and 12 have eight, so quadcopters are covered best.
- The simulations cover the airframe without turning propellers.
- Downwash loss and rotor interference are formulas and have not been checked against simulation.
- The simulator has no export button yet. `simulator-export/DESIGN-FILE.md` explains how to add it.
- The tool passed its tests on Linux. It has not been run in the Claude desktop app on a Mac.

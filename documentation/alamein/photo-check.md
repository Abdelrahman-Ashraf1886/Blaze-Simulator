# T11.1 · Estimated Engineering camera comparisons

The seven original views missed the 3% target. Adjusting the orientation and focal length of each camera reduced all seven medians below 3% on the points used for fitting. **Five views also stayed below 3% on withheld points.** The side of the aircraft (ENG2) and the project corridor (ENG4) still need work. All seven comparisons remain estimates.

| Camera | Subject | Marks | Original | Fitted | Leave one out |
| --- | --- | ---: | ---: | ---: | ---: |
| ENG1 | Propeller and aircraft hall | 7 | 4.403% | 2.426% | 2.653% |
| ENG2 | Side of aircraft and mural | 8 | 12.044% | 2.671% | **3.609%** |
| ENG3 | Reception | 10 | 4.707% | 1.651% | 2.628% |
| ENG4 | Kart, exhibits and columns | 8 | 8.245% | 2.731% | **3.947%** |
| ENG5 | Gallery corners looking up | 5 | 9.396% | 0.566% | 0.845% |
| ENG6 | Entrance façade | 10 | 4.261% | 1.738% | 2.567% |
| ENG7 | Oblique entrance and tower | 10 | 7.531% | 0.900% | 1.184% |

Errors are median 2D distances as a percentage of the 800 pixel diagonal after expressing both frames at 480 × 640. The threshold is 24 pixels. The [58 annotations](../../scripts/alamein/world/photo_marks.csv) are manual estimates on supplied portrait photographs and the original Blender review views (stage `3ee010b4`). Near-duplicate photos do not count as additional views. Original photos stay private. Camera poses, distortion, exact focal lengths and site coordinates were unavailable. A wheel, a movable exhibit or a repeated gallery corner can be misidentified. In particular the five nearly collinear ENG5 points poorly constrain the camera. No precision survey or Unreal screenshot is implied.

## What the study changes

The [fit](../../scripts/alamein/world/photo_check.py) lifts each original render mark to a ray using the source camera. It rotates all rays together and changes the focal length, keeping the eye, principal point and geometry fixed. Each rotation-vector component is bounded to ±0.24 radians and the natural log of the focal length ratio to ±0.24. A robust least-squares fit uses a soft L1 loss with 12 pixel scale. ENG1 reaches the upper focal-length bound. The last column fits the other marks from scratch for each withheld mark. It assesses consistency within the same view. It does not validate the actual dimensions or generalization to new viewpoints.

[Camera parameters and residuals](evidence/photo-check.json) retain the originals. The [Blender script](../../scripts/alamein/world/study_cameras.py) creates seven extra cameras named `Study_ENG1` through `Study_ENG7` in a copy of the registered model. It projects the original rays through Blender and verifies the fitted medians within 0.002 percentage points before rendering. This verifies the camera transform. The new PNGs were inspected visually but have no second set of independent annotations. Changing the doorway geometry during registration may also shift visible features. Neither the original ENG7 reference nor the flight sensor mount is overwritten.

## Reproduce

With NumPy and SciPy installed, regenerate the report and compare it with the saved one. Build the [registered review scene](unreal-campus.md) first. Choose a new output directory for Blender.

```sh
python3 -B scripts/alamein/world/photo_check.py > ../photo-check.json
diff -u documentation/alamein/evidence/photo-check.json ../photo-check.json
python3 -B scripts/alamein/world/test_photo_check.py -v
blender -b unreal-renderer/Intermediate/Alamein/Alamein.blend --python-exit-code 1 \
  -P scripts/alamein/world/study_cameras.py -- --out ../camera-study --render
```

Small solver differences can affect the last digits. Establish physical camera intrinsics and corresponding fixed 3D landmarks before using image agreement for scale or flight clearance.

# T11.1 · Estimated Engineering camera comparisons

All seven study cameras now meet the **3% median leave-one-out target on the original 58 estimated correspondences**. The independent lens fit previously passed five. Repeating that fit gave the same two misses, ENG2 at 3.609% and ENG4 at 3.947%. The revised comparison uses a common wide-angle preset for the two exhibit views. Its small margins and sensitivity to the lens choice warrant a new set of measurements before treating the result as camera calibration.

| Camera | Subject | Marks | Original | Fitted | Leave one out |
| --- | --- | ---: | ---: | ---: | ---: |
| ENG1 | Propeller and aircraft hall | 7 | 4.403% | 2.426% | 2.653% |
| ENG2 | Side of aircraft and mural | 8 | 12.044% | 2.498% | **2.839%** |
| ENG3 | Reception | 10 | 4.707% | 1.651% | 2.628% |
| ENG4 | Kart, exhibits and columns | 8 | 8.245% | 2.466% | **2.899%** |
| ENG5 | Gallery corners looking up | 5 | 9.396% | 0.566% | 0.845% |
| ENG6 | Entrance façade | 10 | 4.261% | 1.738% | 2.567% |
| ENG7 | Oblique entrance and tower | 10 | 7.531% | 0.900% | 1.184% |

Errors are unweighted median 2D distances as a percentage of the 800 pixel diagonal after expressing both frames at 480 × 640. The threshold is 24 pixels. The [58 annotations](../../scripts/alamein/world/photo_marks.csv) are manual estimates on supplied portrait photographs and the original Blender review views (stage `3ee010b4`). Near-duplicate photos do not count as additional views. Original photos stay private. Camera poses, distortion, exact focal lengths and site coordinates were unavailable. A wheel, a movable exhibit or a repeated gallery corner can be misidentified. In particular the five nearly collinear ENG5 points poorly constrain the camera.

## What changed

The [fit](../../scripts/alamein/world/photo_check.py) lifts each original render mark to a ray using the source camera. It rotates all rays together and changes the focal length, keeping the eye, principal point and geometry fixed. Each rotation-vector component is bounded to ±0.24 radians and the natural log of the focal length ratio to ±0.24. A robust least-squares fit uses a soft L1 loss with 12 pixel scale. ENG1 reaches the upper focal-length bound. The [report](evidence/photo-check.json) retains the initial results for ENG2 and ENG4 under `independentLensFit`, including their fitted medians of 2.671% and 2.731%. The other five fits are unchanged.

For the two wide interior views, eight sparse marks each leave little information to estimate zoom and rotation together. The revised model assumes a common nominal focal length on Blender's 36 mm portrait review sensor. There is no camera metadata confirming a shared lens. For each candidate from 12 to 20 mm in 2 mm steps, fit each view's orientation separately. When the source marks lie entirely above or below the horizontal centreline, hold the optical-axis rotation component at zero because twist can mimic a pan over that region. This applies to ENG2. Select the preset with the smallest combined robust training cost. The winning 12 mm preset yields **12.000 mm in ENG2 and 12.822 mm in ENG4** after applying the original per-view zoom limits.

Each of the 16 folds removes one correspondence from its view before checking twist eligibility, fitting the angles and selecting the lens. The remaining seven pairs and all eight companion-view pairs contribute to the selection. Another view may show the same physical object. Fifteen folds choose 12 mm. Withholding the ENG2 propeller hub selects 14 mm. The other five cameras still fit independently with one mark withheld in turn. No marks were added, replaced or discarded.

## Sensitivity and limitations

The model family and candidate range were chosen after reviewing these seven views and exploring alternatives. The results measure consistency within this dataset. Fresh views are still needed for independent validation. The table holds the nominal lens fixed and refits orientation in each fold. The 10, 11 and 13 mm probes do not participate in preset selection.

| Fixed nominal lens | ENG2 leave one out | ENG4 leave one out |
| ---: | ---: | ---: |
| 10 mm | 3.228% | 2.899% |
| 11 mm | 3.114% | 2.899% |
| 12 mm | 2.839% | 2.899% |
| 13 mm | 3.163% | 2.960% |
| 14 mm | 3.584% | 3.468% |

Moving the nominal lens by 1 mm either way takes ENG2 over the threshold. ENG4 reaches its lower lens bound at all three shortest presets. Four individual marks in each exhibit view still exceed 3%. The worst misses are the ENG2 propeller hub (8.911%) and ENG4 display edge (9.375%). The ENG2 balcony overlaps the mural more than in the photograph, and the ENG4 display and aircraft placement need further reference measurements.

The [Blender script](../../scripts/alamein/world/study_cameras.py) creates seven extra cameras named `Study_ENG1` through `Study_ENG7` in a copy of the registered model. It projects the source rays through Blender and checks all 16 exhibit holdout errors and the fitted medians within 0.002 percentage points. It then saves the complete fits. The original cameras and flight sensor mount stay unchanged. This checks camera transforms only. The new renders have no independently annotated landmarks, registration may have shifted visible doorway features, and neither survey measurements nor Unreal captures are covered.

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

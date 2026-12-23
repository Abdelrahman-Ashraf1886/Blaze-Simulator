# P13.2 landmark measurements

**Field accuracy remains unverified.** The [model measurements](evidence/campus-survey.json) use the pinned V8 collider coordinates. V8 origin, photos, road estimates, building labels and renderings do not supply an independent metre-accurate reference. Horizontal errors stay null until survey observations are available.

| Landmark pair | Horizontal model distance |
| --- | ---: |
| Gate to Engineering | 447.17 m |
| Gate to minaret | 175.36 m |
| Gate to pitch | 294.87 m |
| Engineering to minaret | 274.11 m |
| Engineering to pitch | 295.51 m |
| Minaret to pitch | 220.46 m |

Distances connect the feature centres below. Rounding describes numerical precision only. These are straight-line distances in the model plane. The [connected flight](campus-flight.md) follows a different path.

## Fixed points and split

Use the same horizontal feature centres in the field. The row numbers refer to the zero-based [V8 geometry array](../../src/domain/alamein-colliders.json). The split is fixed in [the scorer](../../scripts/alamein/world/campus_survey.py) to keep evaluation points out of the fit.

| CSV point | Role | V8 rows | Feature |
| --- | --- | --- | --- |
| gate_ne_pier | Control | 979 | Centre of the northeastern gate pier |
| engineering_tower | Control | 342 | Axis of the round tower beside the Engineering entrance |
| medical_column | Control | 1036 | Centre of the northeastern ground-floor column at the Medical_2 frontage |
| gate | Holdout | 980 | Centre of the middle gate pier |
| engineering | Holdout | 329, 334 | Midpoint between the glazed sidelights at the main doorway |
| mosque | Holdout | 973 | Centre of the minaret shaft |
| pitch | Holdout | 1189, 1192 | Midpoint between the two goal crossbar centres |

## Running the comparison

```sh
python3 -B scripts/alamein/world/campus_survey.py --out ../model-only.json
python3 -B scripts/alamein/world/test_campus_survey.py -v
python3 -B scripts/alamein/world/campus_survey.py --survey ../field.csv --out ../landmarks.json
```

The field file is UTF-8 CSV with the following exact header.

```csv
point,east_m,north_m,horizontal_accuracy_m,frame,source
```

Supply each point once, in a common horizontal metric frame with east and north axes. Convert angular coordinates first. Record a positive horizontal reference accuracy in metres including feature identification and centring error. For a midpoint, propagate the two endpoint uncertainties before entry. In `frame` identify the projection and datum. In `source` identify the independent survey, method, epoch and accuracy convention. Retain instrument records and feature photographs with the field notes. The scorer records the input digest and supplied provenance. Authenticity, datum choice and stability of features require independent review.

The three controls determine an equal-weight rigid rotation and translation. Reflections and degenerate control triangles are rejected. Scale remains exactly one so that survey registration cannot absorb a model scale error. The output reports each transformed point, its horizontal error, its reference accuracy and the signed differences for all six distances. Pairwise errors use the original observations independently of registration.

The provisional target is at most 2 m per holdout. All controls must have reported accuracy strictly better than 2 m and residuals at most 2 m. If this fails, all holdouts stay estimated. A holdout with reference accuracy of 2 m or worse also stays estimated. The pointwise threshold is a diagnostic comparison and does not propagate control uncertainty into a confidence bound. With a survey, exit 0 means all four holdouts were within target, 1 means outside or estimated, and 2 means an invalid input. Without a survey, exit 0 only confirms that model measurements were produced. Unit tests use synthetic transformations exclusively.

# T11.4 exterior to lobby lighting check

The [measured report](evidence/lighting-pass.json) covers 46 paired Cycles views of Engineering. It compares a fixed exposure of −0.14 EV with a gradual increase to +0.57 EV near the entrance. Both images at each pose use the same rendered radiance and geometry. No changes were saved to the scene.

| Measurement over 46 frames | Fixed | Exposure ramp |
| --- | ---: | ---: |
| Saturated RGB pixels | 0 / 1,695,744 | 0 / 1,695,744 |
| Invalid depth pixels | 27,505 (1.622%) | 27,505 (1.622%) |
| Features attempted across 45 transitions | 4,290 | 4,092 |
| Features tracked successfully | 3,187 | 3,069 |
| Retention | 74.29% | 75.00% |
| Lowest tracked count on one transition | 15 | 13 |

The ramp retained a slightly higher fraction of detected features but yielded 118 fewer successful tracks. The data do not support choosing it for tracking alone. Depth is independent of the display exposure. The final oblique view through the glazing had the most invalid depth pixels, 8,108 of 36,864. A sky pixel with no finite surface is included in this metric. It does not isolate a glass sensor failure.

## Method

The camera travels along the Engineering entrance axis at 2.19 m above the apron, from Y = −8.8 m to +1.6 m in 0.4 m steps. It then turns right in 8° steps to 152°, looking down from 7° to nearly 25° and back toward the glazing. The ramp interpolates linearly from Y = −4.4 m to +1.2 m. These are spatial samples, with no assigned aircraft speed. Tests bound adjacent positions and angles. The object index pass showed at least 7,068 pixels from the entrance, envelope, reception and hall groups at every pose. The groups also include structural slabs. This check catches total loss of those groups and cannot rule out individual missing faces or runtime streaming issues.

Blender 4.3.2 rendered at 256 × 144 using Cycles, four samples, denoising, a 17.8 mm lens, a 36 mm sensor width and AgX. Saturation means any channel at 255 in the final 8-bit PNG. A nonfinite depth or one outside 0.05–3,000 m in the floating-point Z pass is invalid. Geometry passes are shared across exposures. OpenCV detects at most 120 Shi–Tomasi corners on the previous grayscale image of each pair. Pyramidal Lucas–Kanade tracking uses a 15 × 15 window and up to three pyramid levels. Both directions must succeed, the forward position must be in bounds and the round-trip error must be at most one pixel. Each transition starts a new feature set.

## Reproduce

Create the [review scene](unreal-campus.md) with `blender_campus.py --review` using the Blender script argument separator. Use Python 3.12 with `opencv-python-headless==5.1.0.95` and `numpy==2.5.5` for the scoring process. Run in the repository root with Blender on PATH, or supply `--blender PATH`.

```sh
python3 -B scripts/alamein/world/lighting_pass.py --out ../lighting-pass.json
python3 -B scripts/alamein/world/test_lighting_pass.py -v
```

The first command opens the saved scene read-only and renders into a temporary directory. The second checks the camera sequence and arithmetic of the checked-in report. Rebuilding the scene can change its binary digest. Denoising and corner decisions can vary with platform. This is an offline Blender test. Unreal viewport, instrumented depth cameras and field measurements remain separate checks.

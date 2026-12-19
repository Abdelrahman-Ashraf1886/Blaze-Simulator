# ENG7 · Engineering façade study

This study uses the original `Alamein_V8.blend` from the campus archive and the side façade photograph as a visual reference. Supply that file separately. Paths in the example assume the current directory holds the code and a sibling directory holds the original V8 scene.

```sh
blender -b ../Alamein_V8/Alamein_V8.blend -t 4 --python-exit-code 1 \
  -P scripts/alamein/engineering/facade.py -- artifacts/art-study both
```

Use a fresh output directory when preserving previous comparisons. `both` writes `before.png`, `after.png` and `settings.json`. You may run `before` and then `after` in separate Blender processes. The latter checks the original scene hash, camera, image settings and baseline hash before rendering. The script never saves the source scene. The first render uses the original materials and lighting. Both use the original ENG7 camera at 768 × 1024, 36 Cycles samples, seed 31, no denoiser and four CPU threads. The settings file records timing and hashes for each render. Hashes identify the specific output and can vary by host.

The second render adjusts sun, sky, exposure and the surface response of the glass, metal, plaster and stone. Local foreground additions interpret the reference photograph. The lawn extent, pavement, curb, inspection cover and service stair details are provisional. The changes are confined to the rendering process. They have no matching physics geometry yet and should stay out of the mission assets until the footprint is verified and corresponding colliders are exported. The dense grass triangles are for this offline study. Replace them with instanced foliage or a baked material in a future real-time version.

This preview covers one of seven review cameras. It does not close P11 or validate Unreal, Rapier, asset transfer or navigation.

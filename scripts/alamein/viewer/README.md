# Offline New Alamein study

After installing the repository dependencies with `npm ci`, build the standalone HTML from the repository root. Vite reads the exported V8 collision JSON and the seven route points copied from the V8 authoring kit. The Three.js and OrbitControls source and license are included in the HTML. No server or network connection is required to open it. Use a WebGL 2 browser.

```sh
node scripts/alamein/viewer/build.mjs Blaze_Alamein_3D.html
node scripts/alamein/viewer/test.mjs Blaze_Alamein_3D.html Preview.png
```

The smoke test uses the Playwright Chromium installation, or the executable set in `CHROMIUM_PATH`. It disables network access and checks all three views, station count, coordinate updates and phone-width layout. Pass `campus` or `building` after the PNG path for a different screenshot.

The display maps ENU metres to Three.js as (east, up, −north). A positive yaw is a rotation around the displayed Y axis. The cutaway displays engineering only and clips geometry vertically at 3.20 m. Rings and markers are annotations. At a selected station, Z is the nominal floor plus 1 m. The route joins marker centres. It is neither a navigation result nor a guaranteed collision-free flight. The preview does not drive the simulator or replace the authored Unreal level.

# New Alamein in Unreal Engine 5.6

**23 December 2026 · P09, P11 and P13 work in progress.** The repository now has a Blender authoring script and an Unreal Editor level builder. The views below are Cycles renders. The level has not been cooked, profiled or captured in Unreal. Only the ground-floor Engineering route has detailed interior reference coverage.

![Blender views of the entrance, reception and aircraft hall](evidence/P11-engineering.jpg)

The [surface checks](engineering-probes.md) cover selected Engineering features. The [seven photo comparisons](photo-check.md), [lighting passage](lighting-pass.md), [flight and pitch tests](campus-flight.md) and [survey audit](campus-survey.md) describe what can be measured offline. The [UE qualification procedure](ue-qualification.md) records the remaining Windows build and camera checks. Use the registered export for this revision. Older archives lack the required registration checksum.

## What changed since the last merge

| Revision | What it established | What the new branch changes |
| --- | --- | --- |
| [c063df4](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/commit/c063df4) | P07 evidence, P08 board import and P09 collision registry | Keep the original 1,240 V8 entries for replay. Register the revised exhibit wing separately in current flight models. |
| [98dfbba](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/commit/98dfbba) | Protocol 2 and collision digest | Require the expected level, campus capability and source marker for the authored view. Reject the old collision-only fallback. |
| [47676a2](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/commit/47676a2) through [72a0533](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/commit/72a0533) | LiDAR, navigation, timed traffic and replay | Keep simulation ownership in the engine. Reuse the coach at its original pivot, sample it and two walkers at the accepted flight time. |
| [d36e405](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/commit/d36e405) | Three.js exterior estimates for Flight and replay | Keep that view labelled as a lightweight preview. Add a dedicated UE art pipeline and two in-flight camera choices. |

On Windows, **High** graphics in the flight setup window shows the UE follow view. Choose **Onboard** under **Camera** for the aircraft camera. **Low** graphics works without Unreal. Managed Windows SITL uses a static campus. Recording replay and the Linux desktop use the lightweight renderer. The viewer streams one level at the origin. It does not currently stream individual world cells or switch LODs by distance. The embedded preview still uses the existing JPEG transport. **Picture** in the setup window sets its size for Alamein, V9, Pine Valley and Old Town: 1920×1080 by default, or 1280×720. Other worlds stay at 960×540. On an RTX 4050 laptop on 27 December 2026, a moving flight showed about 9.5 pictures a second at 1080p and 13.7 at 720p in V9, and 7.4 and 12.2 in Pine Valley. Each figure is one 10 s sample.

## Build and inspect

Run the commands in [Build the AAST New Alamein campus](../../unreal-renderer/README.md#build-the-aast-new-alamein-campus) on the UE machine. The import inputs live under `unreal-renderer/Intermediate/Alamein`. The editor commandlet generates `/Game/Blaze/Worlds/Alamein` and stores the visual assets separately under `/Game/Blaze/Alamein`. Keep these generated assets through the cook. Regeneration replaces generated actors and materials. Keep hand edits in separate assets and actors.

For the full review set, use this Blender command in place of the mesh-only export. It writes a self-contained Blender file, a portable GLB and ten PNGs alongside the FBX stage. Omit `--denoise` if your Blender build lacks OpenImageDenoise.

```sh
blender -b -t 6 --factory-startup --python-exit-code 1 -P scripts/alamein/world/blender_campus.py -- --review --denoise --samples 14 --size 1000 --render ENG7 ENG6 ENG3 ENG5 ENG4 ENG2 ENG1 Campus Medical Gate
python -B scripts/alamein/world/verify_campus.py
blender -b -t 2 --factory-startup --python-exit-code 1 -P scripts/alamein/world/roundtrip_campus.py
python -B -Werror -m unittest discover -s scripts/alamein/world -v
python -B -Werror -m unittest discover -s scripts/alamein/unreal -v
```

The [geometry](../../scripts/alamein/world/campus_mesh.py) is local to the Engineering doorway, with +X toward the tower and +Y through the door. `scene.json` carries east, north, up in metres and positive counterclockwise yaw, per-group bounds, material slots, source IDs and FBX hashes. A mesh can represent several anchors. Additional decoration can have no collider. FBX vertices use centimetres with no extra object scale. The [level builder](../../unreal-renderer/build_alamein.py) maps each ENU placement to (100E, −100N, 100U) and reverses yaw. It checks the reflected mesh bounds before placing actors. Registration of group bounds cannot establish local surface agreement.

## Evidence and assumptions

| View or area | Reference | Interpretation and gaps |
| --- | --- | --- |
| ENG7 and ENG6 | Three engineering exterior uploads and the [stored ENG7 pose](evidence/ENG7-settings.json) | Five window rows, recessed steps, round tower, trim, side grilles and plinth. ENG7 reuses the stored pose and lens. Heights and bay widths remain estimates. |
| ENG3 and ENG5 | Two reception photos and a portrait looking up | Desk, lifts, wood panelling, glossy tile, light strips, railings and the first skylight. The emblem is simplified. The lift area and route behind the desk need plan drawings. |
| ENG4 | Exhibition corridor photo | Three pinboards, kart and a line of sight to the aircraft. Board artwork and kart details are illustrative. |
| ENG2 and ENG1 | Two views across the aircraft hall | Ribbed columns, mural, floor pattern, glazed wall, aircraft, gallery edges and roof light. The exhibit is a lofted approximation with simplified landing gear and cockpit. Its existing contact proxies are still two boxes. |
| Building identity | [AAST Engineering opening](https://aast.edu/en/news/news-details.php?event_type_id=1&language=1&news_id=486105550&unit_id=656&view=1) | The Academy page establishes context for the new building. Earlier promotional footage may show different facilities. |
| Medical entries and transport | [Academy tour, entry at 0:42](https://www.youtube.com/watch?v=eL9BQqDeSRY&t=42s), [coaches around 3:32](https://www.youtube.com/watch?v=eL9BQqDeSRY&t=212s) and [gate approach](https://www.youtube.com/watch?v=eL9BQqDeSRY&t=240s) | Public storyboard frames show the recessed entrance, repeated glazing, steps, apron, white coaches with a dark band and blue rear. Identification of individual medical wings is unresolved. |
| Mosque, pitch, circulation and unvisited buildings | [Campus design film](https://www.youtube.com/watch?v=FN3M4FSZXkQ), [ECG project description](https://www.ecgsa.com/arab-academy-for-science-technology-maritime-transport-in-new-al-alamein-city/) and [V8 register](../../scripts/alamein/world/register.json) | The design film is concept imagery. Use it only for architectural cues. The gate, prayer hall, minaret, ground markings, roads and planting are estimates. Unknown uses stay unknown. Construction zones remain incomplete. |

![Blender campus overview, medical frontage and gate](evidence/P13-exteriors.jpg)

Source images and video frames are references only. The generator creates new geometry, colours and tileable normal maps. No user photos, faces or downloaded footage are bundled. The ENG1–6 cameras are approximate. Real sensor comparisons need matched intrinsics, distortion, position and exposure.

## What was measured

- Blender 4.3.2 exported **63 groups**, **459,440 triangles**, 35 finishes and 32 packed texture images. All 1,240 source rows were registered once. The source digest is pinned so a changed row or reordered file requires an explicit review.
- Reloading the 63 FBXs and comparing transformed vertices to the authored mesh gave 0.031841 mm maximum discrepancy. This measures conversion only. The GLB had the same triangle count. The Blender project reopened with ten cameras and all textures packed.
- The six line segments between the [seven stations](../../scripts/alamein/viewer/Engineering_route.csv) cleared the B1 triangle meshes at 1.40 m above the nominal floor. Sampling at intervals up to 5 cm found the nearest rendered surface 0.990 m away. No flight dynamics, propeller sweep or sensor occlusion model is involved in that check.
- The desktop, portable C++ control tests, Python checks and FBX stage ran on Linux. No Unreal Engine installation was present. The Windows smoke test in [alamein-unreal.spec.ts](../../tests/e2e/alamein-unreal.spec.ts) requires a cooked viewer and `BLAZE_TEST_WINDOWS_ALAMEIN=1`.

## Before acceptance

1. Build the Unreal modules, generate and cook the map, then run the Windows smoke test. Capture the seven views and depth at the same poses, including the lobby glass and both sides of the aircraft. Test refusal of an older viewer and a missing map.
2. Extend the sampled surface checks to the stairs, galleries, furniture, full aircraft, curbs and planting. Investigate the faster approach over the exhibit wing. Test lidar and camera agreement on the real GPU. The protocol marker identifies the source revision only.
3. Survey unobserved elevations, ground grades, roads and room connections. Add current aerial coverage and better material scans. Match dated construction progress before updating V8.
4. Profile frame time, streaming, GPU memory and latency at flight speed on target hardware. Establish a cell streaming and LOD budget before calling the campus production-ready. The scene is an environment prototype.

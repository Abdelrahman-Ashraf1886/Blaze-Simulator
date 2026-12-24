# Component library

The built-in library has 194 parts, 48 of them cameras. The data is in [components.v1.json](../database/seed/components.v1.json). Every value names the page it was read on and the date. Nothing is filled in by guess: an empty field means the page did not show it.

**Prices** are US dollars for one piece, before shipping and import tax. They change, so check the shop page before buying. A price marked **Shop** comes from a reseller or an article, not the maker. 180 parts have a price. **Workshop → Budget** adds up the linked parts and names the ones without a price.

| Category | Parts | Sources |
| --- | ---: | --- |
| Cameras | 48 | Stereolabs ZED, Luxonis OAK, RealSense, SIYI, RunCam, Raspberry Pi, Arducam |
| Motors | 40 | T-Motor, Holybro |
| ESCs | 27 | Holybro, T-Motor and Hobbywing through 3DXR |
| Flight controllers | 22 | Holybro |
| GPS, radios, sensors | 19 | Holybro, RadioMaster |
| Batteries | 13 | Tattu, Gens ace |
| Propellers | 13 | T-Motor, APC |
| Power modules | 12 | Holybro |

## What can fly

A flight needs a motor with a thrust table for the fitted propeller, or a propeller with performance data. MN3110 KV470, KV700 and KV780 have full tables. MN4014 KV330 has four published rows, enough for the P15*5 CF propeller. The other new motors carry electrical data, mass and price only. Copy the maker's test table into a duplicate of the part to fly them.

## Cameras in the simulator

Linking a camera part sets its size and mass. If the page states a vertical field of view, it also sets the onboard view. The fields for stereo baseline, depth range and depth field of view are recorded, but no depth image is simulated yet.

## Limits

- This is not the whole Holybro or 3DXR catalogue. It holds the parts whose price or data was readable on 24 December 2026.
- Many entries have a price and few specifications.
- Listed prices sometimes differ between two pages of the same shop. The one on the cited page was kept.

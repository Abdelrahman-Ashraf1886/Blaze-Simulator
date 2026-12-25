# Component library

The built-in library has 194 parts, 48 of them cameras. The data is in [components.v1.json](../database/seed/components.v1.json). Every value names the page it was read on and the date. Nothing is filled in by guess: an empty field means the page did not show it.

**Prices** are US dollars for one piece, before shipping and import tax. A price marked **Shop** comes from a reseller or an article, not the maker. 187 parts have a price. **Workshop → Budget** adds up the linked parts and names the ones without a price.

## Prices stay current

The app reads the shops again each time it starts, at most once an hour, and whenever you press **Components → Refresh prices**. The line beside the button shows when the shops were last read, which prices changed, and which parts kept an older price and why. Untick **Refresh when the app starts** to read them only on request.

- 161 parts have a live source in [price-sources.v1.json](../database/seed/price-sources.v1.json): Holybro, 3DXR, T-Motor, Luxonis, Stereolabs, Gens Tattu, SIYI, RunCam and Arducam.
- Only a price the shop gives in US dollars counts. Nothing is converted. 3DXR sells in pounds, so the app asks for its US price list by name.
- A propeller sold as a pair counts as half the pack.
- If a page cannot be read, or the new price is below 40% or above 250% of the last one, the last price and its date stay.
- The app sends plain page requests without cookies. Nothing about you or your projects is sent.

The other 33 parts keep the price and date in the library, or have none. The RealSense store tells automated readers to stay out, so its 11 cameras are among them.

Holybro, 3DXR and RunCam publish structured price data, and its format was checked on 24 December 2026. On the other shops the app reads the page itself, so a redesign can stop a price from updating. It then shows up in the list of older prices.

| Category | Parts | Sources |
| --- | ---: | --- |
| Cameras | 48 | Stereolabs ZED, Luxonis OAK, RealSense, SIYI, RunCam, Raspberry Pi, Arducam |
| Motors | 38 | T-Motor, Holybro |
| ESCs | 27 | Holybro, T-Motor and Hobbywing through 3DXR |
| Flight controllers | 22 | Holybro |
| GPS, radios, sensors | 19 | Holybro, RadioMaster |
| Batteries | 13 | Tattu, Gens ace |
| Propellers | 15 | T-Motor, APC |
| Power modules | 12 | Holybro |

## What can fly

A flight needs a motor with a thrust table for the fitted propeller, or a propeller with performance data. MN3110 KV470, KV700 and KV780 have full tables. MN4014 KV330 has four published rows, enough for the P15*5 CF propeller. The other new motors carry electrical data, mass and price only. Copy the maker's test table into a duplicate of the part to fly them.

## Cameras in the simulator

Linking a camera part sets its size and mass. If the page states a vertical field of view, it also sets the onboard view. The fields for stereo baseline, depth range and depth field of view are recorded, but no depth image is simulated yet.

## Limits

- This is not the whole Holybro or 3DXR catalogue. It holds the parts whose price or data was readable on 24 December 2026.
- Many entries have a price and few specifications.
- Listed prices sometimes differ between two pages of the same shop. The one on the cited page was kept.

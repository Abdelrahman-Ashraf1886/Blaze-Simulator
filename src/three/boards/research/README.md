# Batch 2 research: flight controllers, power modules and peripherals

Status on 28 December 2026: finished. All 53 library parts in these three groups are covered: 52 have a file here, and the Pixhawk 6C has its own finished board in `src/domain/boards`. There are 52 part files, because some parts share one and 5 baseboards have their own.

`index.json` maps each library id to its file. For a flight controller that plugs into a baseboard it also lists `carrierBoards`: the sockets the user wires are in those files, not in the module's file.

## Format

Same field names, axes and source style as the finished boards (mm, Z up, +X forward, +Y left). Differences:

- A value that is not known is `null` and named in `notVerified`, on the contact, the connector or the part.
- Many positions have a height of `null`. Only the drawing seen from above was available.
- `ratings`, `conflicts`, `mountingNotes`, `carrierBoards` and `usedWithComponentIds` are extra fields.
- A contact with a direction but no direction source has a direction inferred from its name. It is listed in `notVerified`.
- `positionXY` sources include positions measured from the maker's picture or drawing. The part's `notVerified` gives the accuracy.
- Contact numbers on solder pads, pin headers and unnumbered sockets are ours, and the connector note says so.

## Files

Size is X x Y x Z in mm. "Signals" and "positions" count contacts that have one.

| File | Library parts | Size | Connectors | Contacts | Signals | Positions |
|---|---|---|---|---|---|---|
| [holybro-dronecan-rm3100](holybro-dronecan-rm3100.json) | DroneCAN RM3100 Compass (IP66) | 34.1 x 36.2 x 12.7 | 1 | 4 | 4 | 0 |
| [holybro-durandal](holybro-durandal.json) | Durandal | 80 x 45 x 20.6 | 20 | 133 | 133 | 0 |
| [holybro-fettec-fc-g4](holybro-fettec-fc-g4.json) | FETtec FC G4 v1.7 | 37.2 x 37.2 x 7.9 | 14 | 72 | 72 | 72 |
| [holybro-kakute-f4-v2-4](holybro-kakute-f4-v2-4.json) | Kakute F4 V2.4 (MPU6000) | 37 x 37 x ? | 4 | 40 | 40 | 0 |
| [holybro-kakute-f405-wing-mini](holybro-kakute-f405-wing-mini.json) | Kakute F405-Wing Mini | 30 x 25 x 20 | 8 | 56 | 56 | 56 |
| [holybro-kakute-f722](holybro-kakute-f722.json) | Kakute F722 | 35 x 35 x ? | 8 | 51 | 51 | 51 |
| [holybro-kakute-g4-aio-35a](holybro-kakute-g4-aio-35a.json) | Kakute G4 AIO with 35A ESC (AM32) | 33 x 33 x ? | 14 | 47 | 45 | 47 |
| [holybro-kakute-h7-mini](holybro-kakute-h7-mini.json) | Kakute H7 Mini | 31 x 30 x 6 | 10 | 47 | 47 | 47 |
| [holybro-kakute-h7-v2](holybro-kakute-h7-v2.json) | Kakute H7 V2 | 35 x 35 x ? | 7 | 48 | 48 | 48 |
| [holybro-kakute-h743-wing](holybro-kakute-h743-wing.json) | Kakute H743-Wing | 45 x 30 x 14.6 | 7 | 67 | 67 | 0 |
| [holybro-kakute-h7](holybro-kakute-h7.json) | Kakute H7 | 35 x 35 x ? | 7 | 48 | 48 | 48 |
| [holybro-pix32-v5-v6](holybro-pix32-v5-v6.json) | Pix32 v6, Pix32 v5 | 44.8 x 44.8 x 13.5 | 3 | 6 | 6 | 0 |
| [holybro-pixhawk-4](holybro-pixhawk-4.json) | Pixhawk 4 | 84 x 44 x 12 | 20 | 114 | 113 | 102 |
| [holybro-pixhawk-5x-6x-rev3](holybro-pixhawk-5x-6x-rev3.json) | Pixhawk 5X, Pixhawk 6X (Rev 3) | 38.8 x 31.8 x 14.6 | 2 | 0 | 0 | 0 |
| [holybro-pixhawk-6c-mini](holybro-pixhawk-6c-mini.json) | Pixhawk 6C Mini | 54.3 x 39 x 17.5 | 15 | 103 | 103 | 36 |
| [holybro-pixhawk-6x-pro](holybro-pixhawk-6x-pro.json) | Pixhawk 6X Pro | 38.8 x 31.8 x 30.1 | 2 | 0 | 0 | 0 |
| [holybro-pixhawk-6x-rev8](holybro-pixhawk-6x-rev8.json) | Pixhawk 6X | 38.8 x 31.8 x 16.5 | 2 | 0 | 0 | 0 |
| [holybro-pixhawk-6x-rt](holybro-pixhawk-6x-rt.json) | Pixhawk 6X-RT | 38.8 x 31.8 x ? | 2 | 0 | 0 | 0 |
| [holybro-pix32-mini-baseboard](holybro-pix32-mini-baseboard.json) | baseboard only, no library entry | 60.5 x 45.5 x ? | 15 | 109 | 109 | 0 |
| [holybro-pix32-v6-baseboard](holybro-pix32-v6-baseboard.json) | baseboard only, no library entry | 98 x 49 x ? | 17 | 119 | 119 | 62 |
| [holybro-pixhawk-baseboard-v1](holybro-pixhawk-baseboard-v1.json) | baseboard only, no library entry | 103.4 x 52.4 x 16.7 | 23 | 169 | 169 | 92 |
| [holybro-pixhawk-baseboard-v2a](holybro-pixhawk-baseboard-v2a.json) | baseboard only, no library entry | 92.3 x 40.2 x 18.39 | 23 | 166 | 166 | 62 |
| [holybro-pixhawk-jetson-baseboard](holybro-pixhawk-jetson-baseboard.json) | Pixhawk Jetson Baseboard Bundle | 126 x 80 x 22.9 | 32 | 225 | 225 | 0 |
| [holybro-pixhawk-mini-baseboard](holybro-pixhawk-mini-baseboard.json) | baseboard only, no library entry | 72.8 x 43.4 x 14.2 | 15 | 94 | 94 | 71 |
| [holybro-pixhawk-rpi-cm4-5-baseboard](holybro-pixhawk-rpi-cm4-5-baseboard.json) | Pixhawk RPi CM4/5 Baseboard | 112 x 58 x 17.7 | 29 | 195 | 195 | 12 |
| [holybro-dronecan-m9n-gps](holybro-dronecan-m9n-gps.json) | DroneCAN M9N GPS | 54 x 54 x 14.5 | 1 | 4 | 4 | 0 |
| [holybro-h-rtk-mosaic-g5](holybro-h-rtk-mosaic-g5.json) | H-RTK mosaic-G5 (Dual Antenna Heading) | 52.29 x 48.58 x 23.5 | 5 | 16 | 16 | 0 |
| [holybro-m9n-m10-gps-v2](holybro-m9n-m10-gps-v2.json) | M10 GPS, M9N GPS, M9N and M10 GPS V2 (IP67) | 51.03 x 51.03 x 18.49 | 2 | 16 | 16 | 0 |
| [holybro-micro-m9n-m10-gps](holybro-micro-m9n-m10-gps.json) | Micro M9N GPS, Micro M10 GPS | 34.5 x 28 x 10.8 | 1 | 6 | 6 | 6 |
| [holybro-h-flow](holybro-h-flow.json) | H-Flow (optical flow and distance) | 28.4 x 41 x 14.22 | 1 | 4 | 4 | 0 |
| [holybro-pmw3901](holybro-pmw3901.json) | PMW3901 Optical Flow Sensor | 14 x 11 x 5 | 2 | 3 | 3 | 0 |
| [holybro-px4flow](holybro-px4flow.json) | PX4FLOW | 45.5 x 35 x ? | 3 | 10 | 0 | 0 |
| [holybro-pdb-300a-side-entry](holybro-pdb-300a-side-entry.json) | Power Distribution Board 300A, side entry | 80 x 80 x 23.5 | 9 | 16 | 16 | 16 |
| [holybro-pdb-300a-top-entry](holybro-pdb-300a-top-entry.json) | Power Distribution Board 300A, top entry | 80 x 60 x 23.5 | 10 | 18 | 18 | 18 |
| [holybro-pdb-60a](holybro-pdb-60a.json) | Power Distribution Board 60A | 50 x 50 x 1.65 | 7 | 14 | 14 | 14 |
| [holybro-pm02-v3](holybro-pm02-v3.json) | PM02 V3 | 25 x 25 x 10 | 3 | 10 | 10 | 0 |
| [holybro-pm02d](holybro-pm02d.json) | PM02D (2S-12S) | 25 x 25 x 10 | 4 | 12 | 12 | 8 |
| [holybro-pm03d](holybro-pm03d.json) | PM03D | 78 x 84 x 12 | 15 | 44 | 40 | 42 |
| [holybro-pm06-v2](holybro-pm06-v2.json) | PM06 V2 | 35 x 35 x 5 | 8 | 20 | 20 | 18 |
| [holybro-pm06d](holybro-pm06d.json) | PM06D (14S) | 35 x 35 x 10 | 8 | 22 | 22 | 16 |
| [holybro-pm07](holybro-pm07.json) | PM07 (14S) | 68 x 50 x 10 | 16 | 80 | 80 | 80 |
| [holybro-pm08-can](holybro-pm08-can.json) | PM08-CAN | 62.9 x 41.6 x 24.8 | 4 | 16 | 16 | 0 |
| [holybro-vl53l1x](holybro-vl53l1x.json) | ST VL53L1X Lidar | 25 x 10.7 x 3.2 | 2 | 10 | 10 | 0 |
| [radiomaster-rp3-v2](radiomaster-rp3-v2.json) | RP3 V2 ExpressLRS 2.4GHz Nano Receiver | 22 x 13 x 4 | 3 | 4 | 4 | 4 |
| [holybro-remote-id](holybro-remote-id.json) | Remote ID | 46.8 x 36 x 11.5 | 3 | 10 | 10 | 0 |
| [holybro-microhard-radio-v2](holybro-microhard-radio-v2.json) | Microhard Telemetry Radio V2 | 72 x 36.4 x 18.2 | 4 | 8 | 6 | 0 |
| [holybro-microhard-radio](holybro-microhard-radio.json) | Microhard Telemetry Radio | 74.1 x 36.6 x 12.1 | 5 | 14 | 10 | 10 |
| [holybro-sik-radio-v3-100mw](holybro-sik-radio-v3-100mw.json) | SiK Telemetry Radio V3 100mW | 53.2 x 27.8 x 10.4 | 3 | 6 | 6 | 0 |
| [holybro-sik-radio-v3-1w](holybro-sik-radio-v3-1w.json) | SiK Telemetry Radio V3 1W | 65.6 x 31.6 x 16.2 | 3 | 8 | 6 | 0 |
| [holybro-xbp9x-radio](holybro-xbp9x-radio.json) | XBP9X Telemetry Radio | 51.9 x 35.4 x 11.5 | 4 | 10 | 9 | 10 |
| [holybro-ubec-12a](holybro-ubec-12a.json) | UBEC 12A (3-14S) | 49 x 46.4 x 16.3 | 3 | 16 | 14 | 16 |
| [holybro-ubec-5a](holybro-ubec-5a.json) | UBEC 5A (3-14S) | 35 x 24 x 6.5 | 1 | 4 | 4 | 4 |

## Check before modelling

- **Contact 1 side.** It is not settled for the POWER sockets on the Pixhawk and Pix32 baseboards, every socket on the Pixhawk 4, four sockets on the Kakute F722, and the FETtec and Kakute G4 sockets. These carry "contact order along the socket" or "contact 1 side".
- **Pixhawk 6X-RT height.** No drawing of its own was found. It follows the Pixhawk 6X, which has two heights.
- **No socket positions:** Jetson baseboard, Durandal, Pix32 mini baseboard, Kakute F4 V2.4, Kakute H743-Wing, and side sockets on other boards.
- **Pix32 v5 standard baseboard** (106 x 49 mm) has no file. Its contact table was not found.
- **Pixhawk baseboard v2B** has no file. It is not a library part.
- **Polarity not published:** XT30 on the UBEC 12A, SiK 1W radio and Microhard V2.
- **Contact order not published:** RM3100 compass, PX4FLOW, PMW3901 plug.
- **PM02 V3** has no published drawing, so it has no positions.

## Conflicts between sources

- **holybro-durandal**: Height: specification 20.5 mm, drawing 20.6 mm. The drawing is used.
- **holybro-fettec-fc-g4**: The pin map picture shows a board marked v1.3; the product is v1.7. The manual lists the same contacts per socket.
- **holybro-h-rtk-mosaic-g5**: Size: shop page 48 x 52.3 x 22 mm; drawing 48.58 x 52.29 x 23.5 mm. The drawing is used.
- **holybro-kakute-f4-v2-4**: Battery input: 2S to 8S in the specification, 2S to 6S in the pad table of the same manual. Use 2S to 6S until settled.
- **holybro-kakute-f4-v2-4**: 5 V output: 2 A in the specification, 1.0 A maximum in the pad table.
- **holybro-kakute-f4-v2-4**: VTX socket: "JST-SH1.0 6pin" in the specification; a "JST GH 6 Pin Port" label also appears on the pinout page.
- **holybro-kakute-f722**: 9 V output: 3 A in the specification, 2.0 A maximum in the pad table of the same manual.
- **holybro-kakute-g4-aio-35a**: Bottom serial pads: the coloured labels say LRX1 then LTX1; the print on the board says LTX1 then LRX1. Not settled, so their signals are null.
- **holybro-kakute-h7-mini**: 5 V output: pinout page 1.5 A maximum, shop page 2 A.
- **holybro-kakute-h7**: Battery input: documentation 7 to 42 V, shop page 3S to 8S.
- **holybro-kakute-h7**: The picture shows board V1.3; the shop now sells V1.5.
- **holybro-kakute-h743-wing**: Height: specification 13.5 mm, drawing 14.6 mm. The drawing is used.
- **holybro-micro-m9n-m10-gps**: Case size: shop page 34 x 28 x 11 mm, drawing 34.5 x 28 x 10.8 mm. The drawing is used.
- **holybro-microhard-radio-v2**: Data port contact 1: the drawing and list say VCC / 5V, the table says NC (not connected). Holybro also says this port does not power the radio, so the table is used.
- **holybro-microhard-radio-v2**: Supply socket: the V2 specification table still says 4-contact JST GH; the V2 feature list and ports page say XT30.
- **holybro-microhard-radio**: Data port contact 1: the drawing and list say VCC / 5V, the table says NC (not connected). Holybro also says this port does not power the radio, so the table is used.
- **holybro-pix32-mini-baseboard**: TELEM3 / I2CA contacts 4 and 5: SCL4 and SDA4 with a Pix32 v5, not connected with a Pix32 v6. The v6 table is used.
- **holybro-pix32-v5-v6**: Pix32 v5 size: drawing 44.8 x 44.8 x 13.5 mm, shop page 45 x 45 x 13.5 mm.
- **holybro-pixhawk-6c-mini**: The library notes give Model B a height of 18.15 mm; Holybro's drawing and shop page give 18.2 mm.
- **holybro-pixhawk-6x-rev8**: Height: drawing 16.5 mm, shop page 16.8 mm. The drawing is used.
- **holybro-pixhawk-baseboard-v1**: Size: Rev 3 drawing 103.4 x 52.4 x 16.7 mm; Rev 8 drawing 101.9 x 52 x 16.4 mm; shop page 102 x 52.4 x 16.7 mm (aluminium case). The Rev 3 drawing is used.
- **holybro-pixhawk-jetson-baseboard**: Holybro's pinout sheet lists the GPIO contacts under "Orin-I2C"; the documentation page has separate Orin I2C and Orin GPIO tables. The documentation page is used.
- **holybro-pixhawk-jetson-baseboard**: Telemetry: the shop page lists three ports, one of them wired inside to the Jetson. Only TEL1 and TEL3 have sockets.
- **holybro-pixhawk-mini-baseboard**: The top view has the rear holes 19.4 mm from the rear edge; the bottom view has 19.4 mm at the end drawn on top and 22 mm at the other. They agree if the bottom view is drawn turned round. The top view is used.
- **holybro-pixhawk-rpi-cm4-5-baseboard**: The data table gives TELEM1, TELEM2 and TELEM3, but the case has only TELEM1 and TELEM3 sockets. TELEM2 is left out.
- **holybro-pm02-v3**: Burst current: Holybro says 100 A for under 60 seconds; PX4 says 120 A for under 60 seconds. Holybro is used.
- **holybro-pm02d**: Lead wire: the PM02D shop page says 14 AWG, the general rating page says 12 AWG for all Holybro power modules.
- **holybro-pm02d**: Length: 25 mm stated, about 28 mm in the drawing.
- **holybro-pm03d**: Package list in the manual calls the board "PM06"; the rest of the manual says PM03D.
- **holybro-pm06-v2**: Height: shop page 5 mm, comparison table 10 mm.
- **holybro-pm06-v2**: Output: 5.2 V x 3 A is 15.6 W, but the shop also states 18 W maximum.
- **holybro-pm06d**: Weight: shop page 24.5 g, comparison table 24 g.
- **holybro-pm07**: Battery: the guide and drawings say 2S to 12S; the shop says the 12S version was replaced by 14S.
- **holybro-pm07**: Weight: guide 40.3 g, shop 43.8 g.
- **holybro-pm07**: Voltage signal range: Holybro's guide says "0-60A", PX4 says 0-60 V. PX4 is right by context.
- **holybro-pm08-can**: Output voltage: shop page and case print 5.3 V; the comparison table says 5.2 V.
- **holybro-pm08-can**: Height: drawing 24.8 mm, shop page and table 26 mm. Depth: drawing 41.6 mm, shop page 41 mm.
- **holybro-pm08-can**: Input: shop 60.9 V, table 60 V.
- **holybro-remote-id**: Case size: shop text 38 x 26.5 x 11.5 mm; drawing 37 x 26 x 11.5 mm. The drawing is used.
- **holybro-sik-radio-v3-100mw**: Size: specification table 28 x 53 x 10.7 mm; drawing 27.8 x 53.2 x 10.4 mm. The drawing is used.
- **holybro-sik-radio-v3-100mw**: The drawing prints "PTS" for contact 5; the 1 W drawing prints RTS, and the usual order has RTS there.
- **holybro-sik-radio-v3-1w**: Size: specification table 66.5 x 32 x 16.5 mm; drawing 65.6 x 31.6 x 16.2 mm. The drawing is used.
- **holybro-ubec-12a**: Size: shop text 48 x 33.6 x 16.3 mm, drawing 49 x 33.4 x 16.3 mm. The drawing is used.
- **holybro-xbp9x-radio**: Data port contact 1: the drawing says VCC / 5V and the manual says the radio can run from 5 V on this socket at 100 mW; the table says NC (not connected). Not settled: do not rely on it for power.

## Sources

Makers' documents first (docs.holybro.com, holybro.com, RadioMaster), then PX4. Each file lists its own sources with the date read. No CAD, photo or drawing from a maker is stored here; positions were measured and only the numbers kept. No licence is stated on Holybro's pages, so only facts were taken.

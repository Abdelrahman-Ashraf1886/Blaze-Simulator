# Damage model: values and sources

Task R0 of `documentation/plans/collision-damage-plan.md`; used by section 3 of `documentation/plans/collision-damage.md`. Retrieved 2026-12-11. Source classes: **measured** (a test in the source), **stated** (a datasheet or code), **calculated** (derived here from stated inputs), **estimate** (no source found; reasoning given, with a low-high range). Every value can be overridden per component. Links marked "search summary, not opened" were seen only as search results: open them before depending on the number.

## Materials

| Quantity | Value | Unit | Low-high | Source class | Source | Retrieved | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CFRP flexural strength, unidirectional, 60 % fibre, T700S/epoxy | 1470 | MPa | 1470 (single stated value) | stated | [Toray T700S data sheet CFA-005](https://thyme.ornl.gov/CFCrush/materials/cmh17/T700SDataSheet.pdf) | 2026-12-11 | ASTM D-790, Toray 250 F epoxy, normalised to 60 % fibre volume. Upper bound for a plate: a woven or cross-ply plate is lower. |
| CFRP flexural modulus, unidirectional | 120 | GPa | 120 (stated as 17.5 Msi) | stated | [Toray T700S data sheet CFA-005](https://thyme.ornl.gov/CFCrush/materials/cmh17/T700SDataSheet.pdf) | 2026-12-11 | Same sheet and test. The sheet's modulus column is printed twice with mixed units; 17.5 Msi = 120 GPa. |
| CFRP 90-degree tensile strength (matrix-dominated) | 69 | MPa | 69 (stated as 10 ksi) | stated | [Toray T700S data sheet CFA-005](https://thyme.ornl.gov/CFCrush/materials/cmh17/T700SDataSheet.pdf) | 2026-12-11 | Matrix strength across the fibres; useful as the weak-direction limit. |
| CFRP interlaminar shear strength | 90 | MPa | 90 (stated as 13 ksi, 9 kgf/mm2) | stated | [Toray T700S data sheet CFA-005](https://thyme.ornl.gov/CFCrush/materials/cmh17/T700SDataSheet.pdf) | 2026-12-11 | ASTM D-2344. |
| CFRP flexural strength, frame-plate laminate (woven or cross-ply, 2-3 mm) | 700 | MPa | 450-900 | estimate | none (estimate) | 2026-12-11 | No datasheet for the actual plate was reached (Easy Composites TDS did not download intact). Reasoning: 0.3-0.6 of the UD value for a woven or 0/90 layup. Override per component. |
| CFRP flexural modulus, frame-plate laminate | 55 | GPa | 40-70 | estimate | none (estimate) | 2026-12-11 | Woven or 0/90 layup is roughly half the UD stiffness. Not verified. |
| CFRP density, laminate | 1.55 | g/cm3 | 1.45-1.65 | calculated | fibre 1.80 g/cm3 stated in [Toray T700S data sheet CFA-005](https://thyme.ornl.gov/CFCrush/materials/cmh17/T700SDataSheet.pdf) | 2026-12-11 | Rule of mixtures at 60 % fibre with epoxy assumed 1.2 g/cm3 (assumption, not from the sheet). |
| CFRP propeller (T-Motor CF+Epoxy) flexural strength | 700 | MPa | 400-1000 | estimate | none (estimate) | 2026-12-11 | T-Motor states only 'CF+Epoxy' and mass. Same reasoning as the plate; moulded props are often lower than plate. |
| PA6-GF30 flexural strength (glass-filled nylon) | 270 dry / 180 conditioned | MPa | 180-270 | stated | [BASF Ultramid B3EG6 product information, 09/2026](https://download.basf.com/p1/8a8081c57fd4b609017fd640cfa907fa/en/ULTRAMID%25C2%25AE_B3EG6) | 2026-12-11 | ISO 178, 23 C. The text extraction scrambled the table; the pairing 270/180 follows the row order after the flexural modulus 8600/5000 MPa. Re-check against the PDF before relying on it. |
| PA6-GF30 flexural modulus | 8600 dry / 5000 conditioned | MPa | 5000-8600 | stated | [BASF Ultramid B3EG6 product information, 09/2026](https://download.basf.com/p1/8a8081c57fd4b609017fd640cfa907fa/en/ULTRAMID%25C2%25AE_B3EG6) | 2026-12-11 | ISO 178. |
| PA6-GF30 tensile strength at break | 185 dry / 115 conditioned | MPa | 115-185 | stated | [BASF Ultramid B3EG6 product information, 09/2026](https://download.basf.com/p1/8a8081c57fd4b609017fd640cfa907fa/en/ULTRAMID%25C2%25AE_B3EG6) | 2026-12-11 | ISO 527. |
| PA6-GF30 density | 1360 | kg/m3 | 1360 | stated | [BASF Ultramid B3EG6 product information, 09/2026](https://download.basf.com/p1/8a8081c57fd4b609017fd640cfa907fa/en/ULTRAMID%25C2%25AE_B3EG6) | 2026-12-11 | ISO 1183. |
| Glass-nylon frame/prop typical (PA66-GF30) | E 8-12 GPa, tensile 120-180 MPa, density 1.35-1.40 | - | as stated | stated | [Mili et al., arXiv 2602.05922](https://arxiv.org/abs/2602.05922), Table I | 2026-12-11 | Authors' typical ranges for the DJI Avata and Flywoo frames; consistent with the BASF numbers. |
| APC MR propeller material | glass-fibre reinforced nylon composite (not confirmed) | - | - | estimate | none (estimate) | 2026-12-11 | The APC geometry files give total weight (10x4.5MR 14.3 g) and lowest bending frequency, not the material. Use the PA6-GF30 values as a stand-in and label it. |

## Fasteners and attachments

All fastener values are estimates: no holding-force test report was reached within the lookup budget.

| Quantity | Value | Unit | Low-high | Source class | Source | Retrieved | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M3 steel screw, class 8.8, tensile capacity | 4.0 | kN | 3.0-4.5 | calculated | none (estimate) | 2026-12-11 | Stress area 5.03 mm2 x 800 MPa minimum tensile. The ISO 898-1 and ISO 724 values are from memory, not opened. This is the bolt's own capacity, not the holding force in a standoff or plate. |
| M2 / M2.5 / M3 steel screw into a plastic or aluminium standoff (thread pull-out or shear) | M2 150, M2.5 250, M3 400 | N | M2 80-300, M2.5 130-500, M3 200-800 | estimate | none (estimate) | 2026-12-11 | No test report found within the budget. Reasoning: shear of a few threads of engagement in nylon/aluminium, scaled by thread area. Per fastener; multiply by count. |
| M2 / M2.5 / M3 nylon screw | M2 40, M2.5 70, M3 110 | N | M2 20-80, M2.5 35-130, M3 60-200 | estimate | none (estimate) | 2026-12-11 | Nylon 6/6 screw tensile capacity from an assumed 60-80 MPa on the stress area; conditioned nylon is weaker. Not verified. |
| Hook-and-loop strap, shear holding force | 30 | N per cm2 of overlap | 10-60 | estimate | none (estimate) | 2026-12-11 | Manufacturer figures were not reached. Reasoning: typical industrial hook-and-loop shear values; strongly dependent on product and wear. |
| Hook-and-loop strap, peel (normal) holding force | 5 | N per cm2 | 2-10 | estimate | none (estimate) | 2026-12-11 | Peel is far weaker than shear. |
| Double-sided foam tape, shear | 10 | N per cm2 | 5-25 | estimate | none (estimate) | 2026-12-11 | Not verified. Typical 1 mm acrylic foam tape range; falls on dirty or hot surfaces. |
| Loosened to torn-off ratio of holding force | loosened at 1.0, detached at 2.0 | x holding force | detach 1.5-3.0 | estimate | none (estimate) | 2026-12-11 | No literature value. Reasoning: slip or yield starts at the nominal holding force; complete separation needs the peak, with a dynamic increase. |

## Battery

| Quantity | Value | Unit | Low-high | Source class | Source | Retrieved | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| LiPo pouch pack, crush force to internal short circuit | 2000 | N | 500-20000 | estimate | none (estimate) | 2026-12-11 | Depends on cell, state of charge, indenter and confinement. Leads, not opened: Polzer et al., Batteries 12(361) reports forces up to 20 kN with confined aged cells (search summary only); Hoeschele et al., J. Energy Storage (preload 0, 300, 4000 N). A 5200 mAh 6S pack in a foam-wrapped case is likely far below the 20 kN end for a sharp object. |
| LiPo pack, puncture force with a sharp tip | 300 | N | 100-1000 | estimate | none (estimate) | 2026-12-11 | Not verified. The model only reports a hazard, so the exact value matters little. |

## ESC behaviour

| Quantity | Value | Unit | Low-high | Source class | Source | Retrieved | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AM32 stall protection action | raises throttle when the commutation interval exceeds a target; it does not cut the motor | - | - | stated | [AM32 main.c](https://github.com/am32-firmware/AM32/blob/main/Src/main.c) (variables stallPid Kp 1, Kd 50, output limit 50000, 1 kHz loop; stall_protect_target_interval from the target header) | 2026-12-11 | Read through the fetch tool; the logic body that applies it was past the part of the file returned. The plan's assumption that the Tekko32 cuts a stalled rotor is not supported by the AM32 code seen. The Tekko32 may run BLHeli_32 instead; not checked. |
| AM32 desync handling | desync lowers throttle and resets the interval average after 100 zero crossings | - | - | stated | [AM32 main.c](https://github.com/am32-firmware/AM32/blob/main/Src/main.c) (changelog lines 1.63: 'change desync event from full restart to just lower throttle'; 1.91: 'Reset average interval time on desync only after 100 zero crossings'; 1.56: stall check waits 40 zero crossings after start) | 2026-12-11 | Changelog comments in the file header. |
| BLHeli_32 stall protection modes | normal or relaxed (from revision 32.7); relaxed recovers faster after a prop strike but risks ESC or motor | - | - | stated | [BLHeli_32 manual (Scribd copy, search summary, not opened)](https://www.scribd.com/document/560339762/BLHeli-32-Manual-ARM-Rev32-x) | 2026-12-11 | Second-hand. Use only as a pointer. |
| AM32 stall-protection speed: below it the boost engages | 10 | % of max rpm | 5-25 | estimate | none (estimate) | 2026-12-11 | AM32 works on a commutation-interval target per build; no general rpm figure found. |
| AM32 stall boost: largest added duty | 0.25 | duty fraction | 0.1-0.5 | estimate | none (estimate) | 2026-12-11 | The PID output limit (50000) is in firmware units; its duty equivalent was not found. There is no cut-out (row above). |
| AM32 desync: throttle multiplier until recovered | 0.5 | - | 0.25-0.75 | estimate | none (estimate) | 2026-12-11 | AM32 lowers throttle on a desync (changelog 1.63); by how much was not found. |
| Lost sync: deceleration threshold | 30000 | rad/s2 | 10000-100000 | estimate | none (estimate) | 2026-12-11 | No source. Order of magnitude from a prop stopped by a strike in about a millisecond. |

## Contact stiffness

| Quantity | Value | Unit | Low-high | Source class | Source | Retrieved | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Contact stiffness of a LiPo pack under a hard part (effective, per contact) | 50 | N/mm | 10-200 | estimate | none (estimate) | 2026-12-11 | No measured value found. Soft foam-wrapped pack. Compare: the soft quadrotor in arXiv 2511.05426 is described with a 100 N/mm design stiffness (search summary, not opened). |
| Contact stiffness of a PCB stack (board on standoffs, normal load) | 300 | N/mm | 100-1500 | estimate | none (estimate) | 2026-12-11 | Not verified. Governed by the standoff and board bending, not the board's material. |
| Whole small drone against a hard surface, effective stiffness from measured pulses | use the pulses in the next group | - | - | calculated | [Mili et al., arXiv 2602.05922](https://arxiv.org/abs/2602.05922), Table II | 2026-12-11 | k = m (pi / contact time)^2 gives about 20 N/mm for the 410 g DJI Avata (22.1 ms) and about 12 N/mm for the 250 g Flywoo (17.2 ms). Calculation uses a half-sine pulse and the masses printed in Table I. |

## Crash and drop tests

Usable for the real-crash comparison: the four bench impacts of Mili et al. (rows 1-4), each with force, contact time, impulse and incoming energy. The others need opening first or are out of range.

| Quantity | Value | Unit | Low-high | Source class | Source | Retrieved | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| DJI Avata (410 g, PA66-GF30 frame): peak impact force, frontal | 230.4 +/- 27.3 | N | 203-258 | measured | [Mili et al., arXiv 2602.05922](https://arxiv.org/abs/2602.05922), Table II | 2026-12-11 | Bench impact rig, 3-4 m/s, impulse 1.846 +/- 0.311 N s, contact 22.1 +/- 0.9 ms, incoming energy 2.41 J, n = 4. |
| Flywoo FlyLens (rigid, 250 g): peak force | 120.8 +/- 11.7 | N | 109-132 | measured | [Mili et al., arXiv 2602.05922](https://arxiv.org/abs/2602.05922), Table II | 2026-12-11 | Contact 17.2 +/- 0.2 ms, impulse 1.192 N s, 1.57 J incoming. |
| Carbon Cognifly, TPU joints (250 g): peak force | 105.6 +/- 7.0 | N | 99-113 | measured | [Mili et al., arXiv 2602.05922](https://arxiv.org/abs/2602.05922), Table II | 2026-12-11 | Contact 36.0 +/- 3.3 ms, impulse 1.144 N s, 1.42 J. At 45 degrees: 133.9 +/- 30.0 N, 38.3 +/- 1.9 ms. |
| Bamboo Cognifly (270 g): peak force | 84.4 +/- 3.3 | N | 81-88 | measured | [Mili et al., arXiv 2602.05922](https://arxiv.org/abs/2602.05922), Table II | 2026-12-11 | Contact 41.4 +/- 11.3 ms, impulse 1.181 N s, 1.42 J. |
| Small quadcopter drops on a scale (rigid frame) | 16.7-24.0 reading | N | - | measured | [HoLoArm, arXiv 2605.25790](https://arxiv.org/pdf/2605.25790) (search summary, not opened) | 2026-12-11 | Free-fall drops at 4.4-7.7 m/s onto an electronic scale; a scale reads far below the true peak. Not usable as a peak force. Mass not checked. |
| Soft quadrotor drop tests, peak force | 255 and 369 | N | - | measured | [arXiv 2511.05426](https://arxiv.org/pdf/2511.05426) (search summary, not opened) | 2026-12-11 | 1.5 and 2 m/s, stiffness 100 N/mm design. Mass and frame not checked; open the paper before use. |
| DJI Phantom 3 (1.13 kg) cannon impacts on aluminium plates | load cells recorded, values not extracted | - | - | measured | [McNeill et al., Aerosp. Sci. Technol. 161 (2025) 110103](https://publications.polymtl.ca/63288/) | 2026-12-11 | 70-130 m/s, half-sine pulses of 5-6 ms. Far above the speeds of this simulator; use only for the half-sine pulse form. |
| FAA ASSURE A4/A11/A14 ground-collision reports | not reached | - | - | estimate | [ASSURE A14 final report](https://www.assure.msstate.edu/wp-content/uploads/2021/06/A14-Final-Report.pdf), [ROSA P record](https://rosap.ntl.bts.gov/view/dot/32208) | 2026-12-11 | Every fetch of these hosts timed out or was refused. Search summaries say the reports give kinetic energy, energy density and rotor diameter as the main injury drivers and list a 2.69 lb test weight with 100-121 ft-lb impact energies; unverified. |

Matrix cracking onset (E3 'cracked' limit): no source found. Estimate 0.6 of ultimate flexural strength, range 0.4-0.8, reasoning: first matrix damage in woven or cross-ply laminates appears well before fibre failure, while the unidirectional 90-degree strength (69 MPa) is under 5 % of the fibre-direction flexural strength (1470 MPa), which shows how much earlier a matrix limit can sit.

## Blade stations

Ten stations at r/R = 0.14, 0.23, ..., 0.95 (0.14 is just outside the 0.12 R root). Area, second moment I about the centroidal axis parallel to the chord (flapwise bending) and section modulus Z = I / (largest distance from that axis to the surface).

**T-Motor P13x4.4 and P15x5 (calculated).** From `src/three/catalog/p13x44.sculta` and `p15x5.sculta`: chord = R (0.06 + 0.35 x (1 - x)) with the tip taper above 0.88 R; thickness = chord x (0.10 falling to 0.06 with radius); 1.5 % camber; thickness skew 0.25. The 32-point section polygon from `profile` was integrated exactly (script: `scratchpad/r0/st.py`, not in the repo). Twist is ignored: the section is taken in its own chord frame. These are the model's solid sections, not the real laminate (the Sculta header marks the blade planform as an estimate), so the numbers are only as good as that estimate; the real blade is probably hollow or ply-built and stiffer per mass but with the same outer shape.

P13x4.4, R = 165.1 mm:

| r/R | r (mm) | chord (mm) | thickness (mm) | area (mm²) | I (mm⁴) | Z (mm³) |
| --- | --- | --- | --- | --- | --- | --- |
| 0.14 | 23.1 | 16.86 | 1.67 | 21.99 | 3.928 | 4.366 |
| 0.23 | 38.0 | 20.14 | 1.91 | 30.07 | 7.055 | 6.829 |
| 0.32 | 52.8 | 22.48 | 2.04 | 35.85 | 9.618 | 8.686 |
| 0.41 | 67.7 | 23.88 | 2.07 | 38.65 | 10.701 | 9.491 |
| 0.50 | 82.5 | 24.35 | 2.01 | 38.28 | 10.034 | 9.124 |
| 0.59 | 97.4 | 23.88 | 1.88 | 35.01 | 8.001 | 7.769 |
| 0.68 | 112.3 | 22.48 | 1.68 | 29.40 | 5.370 | 5.816 |
| 0.77 | 127.1 | 20.14 | 1.42 | 22.30 | 2.934 | 3.732 |
| 0.86 | 142.0 | 16.86 | 1.12 | 14.73 | 1.212 | 1.943 |
| 0.95 | 156.8 | 7.78 | 0.48 | 2.94 | 0.046 | 0.168 |

P15x5, R = 190.5 mm:

| r/R | r (mm) | chord (mm) | thickness (mm) | area (mm²) | I (mm⁴) | Z (mm³) |
| --- | --- | --- | --- | --- | --- | --- |
| 0.14 | 26.7 | 19.46 | 1.93 | 29.28 | 6.962 | 6.708 |
| 0.23 | 43.8 | 23.24 | 2.21 | 40.03 | 12.505 | 10.490 |
| 0.32 | 61.0 | 25.94 | 2.36 | 47.73 | 17.048 | 13.344 |
| 0.41 | 78.1 | 27.56 | 2.39 | 51.45 | 18.967 | 14.579 |
| 0.50 | 95.2 | 28.10 | 2.32 | 50.97 | 17.786 | 14.016 |
| 0.59 | 112.4 | 27.56 | 2.17 | 46.61 | 14.182 | 11.935 |
| 0.68 | 129.5 | 25.94 | 1.93 | 39.14 | 9.518 | 8.934 |
| 0.77 | 146.7 | 23.24 | 1.64 | 29.69 | 5.200 | 5.734 |
| 0.86 | 163.8 | 19.46 | 1.29 | 19.61 | 2.148 | 2.985 |
| 0.95 | 181.0 | 8.98 | 0.56 | 3.92 | 0.081 | 0.258 |

**APC 10x4.5MR, 11x4.5MR, 12x4.5MR (calculated from stated chord and thickness).** Chord and `MAX-THICK` columns of APC's geometry files, linearly interpolated to the stations: [10x45MR](https://www.apcprop.com/propeller-technical-data-files/10x45MR-PERF.PE0), [11x45MR](https://www.apcprop.com/propeller-technical-data-files/11x45MR-PERF.PE0), [12x45MR](https://www.apcprop.com/propeller-technical-data-files/12x45MR-PERF.PE0) (file version v2025-1001, listed on [apcprop.com/propeller-technical-data](https://www.apcprop.com/propeller-technical-data/)). **The section is treated as an ellipse**: area = pi c t / 4, I = pi c t^3 / 64, Z = pi c t^2 / 32. A real cambered section with a flat underside differs; for the 10 inch the files' own cross-section area is 6-20 % below the ellipse area from 0.14 R to 0.68 R (for example 39.0 against 48.6 mm2 at 0.23 R) and 9-12 % above it at 0.86 R and 0.95 R, so the ellipse is a rough stand-in. Script: `scratchpad/r0/apc.py`. The APC files also give the 10 inch propeller's weight as 14.3 g and lowest bending frequency as 9462 rpm, which could check a modulus.

APC 10x4.5MR, R = 127 mm:

| r/R | r (mm) | chord (mm) | thickness (mm) | area (mm²) | I (mm⁴) | Z (mm³) |
| --- | --- | --- | --- | --- | --- | --- |
| 0.14 | 17.8 | 17.06 | 3.03 | 40.66 | 23.401 | 15.422 |
| 0.23 | 29.2 | 24.15 | 2.56 | 48.63 | 19.966 | 15.579 |
| 0.32 | 40.6 | 27.83 | 2.36 | 51.61 | 17.976 | 15.229 |
| 0.41 | 52.1 | 28.01 | 2.21 | 48.59 | 14.815 | 13.415 |
| 0.50 | 63.5 | 26.59 | 2.00 | 41.67 | 10.369 | 10.394 |
| 0.59 | 74.9 | 24.42 | 1.78 | 34.09 | 6.730 | 7.574 |
| 0.68 | 86.4 | 21.61 | 1.55 | 26.35 | 3.968 | 5.113 |
| 0.77 | 97.8 | 18.25 | 1.31 | 18.77 | 2.012 | 3.073 |
| 0.86 | 109.2 | 14.44 | 1.05 | 11.87 | 0.812 | 1.552 |
| 0.95 | 120.6 | 10.26 | 0.75 | 6.06 | 0.214 | 0.569 |

APC 11x4.5MR, R = 139.7 mm:

| r/R | r (mm) | chord (mm) | thickness (mm) | area (mm²) | I (mm⁴) | Z (mm³) |
| --- | --- | --- | --- | --- | --- | --- |
| 0.14 | 19.6 | 17.92 | 3.39 | 47.66 | 34.145 | 20.169 |
| 0.23 | 32.1 | 25.43 | 2.86 | 57.18 | 29.286 | 20.461 |
| 0.32 | 44.7 | 29.30 | 2.64 | 60.68 | 26.367 | 20.000 |
| 0.41 | 57.3 | 29.46 | 2.47 | 57.04 | 21.665 | 17.577 |
| 0.50 | 69.8 | 27.95 | 2.22 | 48.84 | 15.112 | 13.584 |
| 0.59 | 82.4 | 25.66 | 1.98 | 39.94 | 9.802 | 9.893 |
| 0.68 | 95.0 | 22.71 | 1.73 | 30.87 | 5.782 | 6.680 |
| 0.77 | 107.6 | 19.18 | 1.46 | 21.98 | 2.926 | 4.010 |
| 0.86 | 120.1 | 15.18 | 1.17 | 13.91 | 1.184 | 2.029 |
| 0.95 | 132.7 | 10.80 | 0.84 | 7.12 | 0.314 | 0.748 |

APC 12x4.5MR, R = 152.4 mm:

| r/R | r (mm) | chord (mm) | thickness (mm) | area (mm²) | I (mm⁴) | Z (mm³) |
| --- | --- | --- | --- | --- | --- | --- |
| 0.14 | 21.3 | 19.48 | 3.68 | 56.25 | 47.521 | 25.850 |
| 0.23 | 35.1 | 27.72 | 3.12 | 67.91 | 41.287 | 26.476 |
| 0.32 | 48.8 | 31.94 | 2.87 | 72.05 | 37.140 | 25.865 |
| 0.41 | 62.5 | 32.12 | 2.68 | 67.72 | 30.508 | 22.728 |
| 0.50 | 76.2 | 30.47 | 2.42 | 57.98 | 21.270 | 17.559 |
| 0.59 | 89.9 | 27.98 | 2.16 | 47.45 | 13.827 | 12.807 |
| 0.68 | 103.6 | 24.76 | 1.88 | 36.64 | 8.129 | 8.629 |
| 0.77 | 117.3 | 20.91 | 1.59 | 26.14 | 4.141 | 5.202 |
| 0.86 | 131.1 | 16.54 | 1.27 | 16.49 | 1.662 | 2.618 |
| 0.95 | 144.8 | 11.75 | 0.91 | 8.44 | 0.440 | 0.964 |

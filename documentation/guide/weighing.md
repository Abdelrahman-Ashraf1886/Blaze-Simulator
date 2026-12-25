# Weigh parts to replace estimates

The ready-made drones use some estimates. A kitchen or jewellery scale reading to 0.1 g replaces the four that matter most. Blaze uses a value you enter before any estimate.

## One 13-inch propeller

Weigh the whole propeller, including both blades and the hub. T-Motor's listed weight may be for one blade. The preset's moment of inertia, 735 g·cm², assumes about 14.2 g.

Enter the weight in the propeller's Mass field. Then enter a new moment of inertia of about 51.8 × your weight in grams, in g·cm². This is 0.19 × mass × radius², with a radius of 16.51 cm, from APC's published propellers. For the 15-inch propeller the factor is 69.0, with a radius of 19.05 cm, and the preset assumes about 21.0 g. [Part mass](../../src/features/workshop/PartPanels.tsx#L473)

## The MN3110 motor bell

Remove the circlip under the motor and lift off the bell with its magnets and shaft, then weigh that. The preset's rotor inertia, 88 g·cm², comes from the motor's 3D model, whose spinning parts weigh 33.9 g.

In Specifications on the motor, choose Override to enter a new rotor inertia of 88 × your weight ÷ 33.9 g·cm², shown as Override on this part. Put the bell back with its circlip before flying. [Override on this part](../../src/features/workshop/PartPanels.tsx#L907) · [Specifications](../../src/features/workshop/PartPanels.tsx#L942)

## The Pixhawk 6C and the GPS

Weigh each part. The library lists 59.3 g for the Pixhawk 6C and 36.8 g for the GPS with its cable, and Flight already uses these values. Enter your weight in the part's Mass field only if it differs.

Their 3D models are marked looks-only because their calculated weights, 48.6 g and 26.75 g without the cable, miss the listed ones by more than 10 %. A weighed value shows which is right.

After entering values, run the flight again; the result uses your values and shows them as measured.

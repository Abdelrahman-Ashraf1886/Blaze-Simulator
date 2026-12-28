# Components and electrical checks

## Component data

1. Open **Components**. Select an item in **Library** and read its specifications and their sources. Use **New component** for a part you have data for, or **Import pack…** for a component pack. Use **Duplicate** to make an editable copy of a built-in item.
2. For a missing library value, choose **Enter value**. Record the value, its source, and the condition it applies to. For a value that applies to just one part, use **Override** on that part in Drone Workshop. Review the linked component on each part. [Component actions](../../src/features/components/ComponentsPage.tsx#L83) · [Duplicate](../../src/features/components/ComponentsPage.tsx#L288) · [Missing values](../../src/features/components/ComponentsPage.tsx#L414) · [Part override](../../src/features/workshop/PartPanels.tsx#L900)

![Motor specifications and provenance in Components](../screenshots/guide/components.png)

## Electrical Designer

1. Open **Electrical Designer** for the current project, or switch projects with the sidebar select. The 3D bench shows the electrical parts you added in Drone Workshop. The **15-inch endurance quad** preset shows the Pixhawk 6C, M10 GPS, PM02 V3, Tekko32 ESCs, MN3110 motors, Tattu battery and SiK radio.
2. Choose **Auto-wire** to build the reference harness, or click a contact and then another. On the drone's parts this fits a whole cable, so only matching plugs join. If they do not match, a note says why. **Join two contacts** does the same from lists, without the mouse. [Bench](../../src/features/electrical/WiringBench.tsx#L42) · [Join two contacts](../../src/features/electrical/BenchPanel.tsx#L46)
3. Point at a contact to read its name, direction, voltage and use. Click a part to zoom in and open **Contacts** to see its pinout. If a contact says **Check the maker's manual before wiring**, one or more details could not be verified. Drag a part to move it, and choose **Show everything** to see the whole bench again.
4. Select a wire. Check its endpoints and enter its **Gauge (AWG)** and **Length (mm)**. Review **Checks** for problems, such as 5 V on a 3.3 V contact, a missing shared ground, or ESC signals in the wrong motor order. Open **Calculations** for current, voltage drop and losses where the required inputs are present. [Wire fields](../../src/features/electrical/ElectricalPage.tsx#L628) · [Calculations](../../src/features/electrical/CalculationsPanel.tsx)

![The complete example wired on the 3D bench in Electrical Designer](../screenshots/guide/electrical.png)

**2D** shows the same cables as a diagram. It does not show microcontrollers or their single wires.

The bench, Workshop and built-in Flight view load the selected project's library models as needed. Simple shapes appear while a model loads or when it is unavailable. The displayed model is independent of the part dimensions and mass used by the engineering checks and simulator. The bench shows parts without wiring ports in a separate row.

The bench uses the measured contacts of the first-drone parts and microcontrollers, and places existing wire endpoints at physical contacts where the saved port can be matched by signal. For example, the three motor phases, ESC throttle and ground, and some serial and CAN ports have direct matches. Generic contacts remain available where the model has alternative sockets, unspecified polarity, or no complete match to a saved port. Follow **Check the maker's manual before wiring** whenever it appears. [Model sources and verification notes](../../src/three/boards/README.md)

The wiring page and **Checks** flag a power module when the motors it feeds can together exceed its continuous rating. For example, four MN3110 KV470 motors can draw 60 A combined. The PM02 V3's XT60 plug and 12 AWG lead are rated for 30 A continuous and 60 A for under one minute. Reduce the motor load or use hardware rated for the combined current. If a rating or motor current is missing, the check identifies the missing value.

## Microcontrollers and Arduino sketches

1. Under **Microcontrollers**, choose Arduino UNO R3 or ESP32-DevKitC V4, then **Add**. The board is on the bench only and adds no weight to the drone.
2. Join its contacts one wire at a time. Vinci allows a wrong wire on the bench but warns about it.
3. Select the board. **Software for this board** says which flight stacks run on it, with the source. **Not verified** means that no source we read settles it. [Board details](../../src/features/electrical/BenchPanel.tsx#L110)
4. Choose **Arduino sketch** to write code. **Open .ino** loads a sketch, **Update pins from wiring** writes the wired pins at the top and keeps your own code, and **Export .ino** saves it in a folder that the Arduino IDE opens. Vinci does not compile, upload or run sketches. [Sketch editor](../../src/features/electrical/SketchEditor.tsx#L13)

## PCB and power distribution

Choose **PCB → Import board…** in Electrical Designer to review an Altium, KiCad or EAGLE layout. Inspect the 3D assembly, individual nets and silkscreen, select the positive and return pads and enter a load. The [board guide](../alamein/board-power.md) covers local setup, attaching STEP models, mounting hardware and comparing DC predictions with measurements. Use the board designer’s original fabrication checks before manufacture.

Next, [review Engineering Analysis](analysis.md).

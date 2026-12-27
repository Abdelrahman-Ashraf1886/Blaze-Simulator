# Components and electrical checks

## Component data

1. Open **Components**. Select an item in **Library** and read its specifications and their sources. Use **New component** for a part you have data for, or **Import pack…** for a component pack. Use **Duplicate** to make an editable copy of a built-in item.
2. For a missing library value, choose **Enter value**. Record the value, its source, and the condition it applies to. For a value that applies to just one part, use **Override** on that part in Drone Workshop. Review the linked component on each part. [Component actions](../../src/features/components/ComponentsPage.tsx#L83) · [Duplicate](../../src/features/components/ComponentsPage.tsx#L288) · [Missing values](../../src/features/components/ComponentsPage.tsx#L414) · [Part override](../../src/features/workshop/PartPanels.tsx#L900)

![Motor specifications and provenance in Components](../screenshots/guide/components.png)

## Electrical Designer

1. Open **Electrical Designer** for the current project, or switch projects with the sidebar select. Every electrical part you added in Drone Workshop is on the 3D bench, with its real connectors. The **15-inch endurance quad** preset is a complete example: Pixhawk 6C, GPS, power module, four ESCs and motors, battery, receiver and telemetry radio.
2. Choose **Auto-wire** to build the reference harness, or click a contact and then another. On the drone's parts this fits a whole cable, so only matching plugs join. If they do not match, a note says why. **Join two contacts** does the same from lists, without the mouse. [Bench](../../src/features/electrical/WiringBench.tsx#L42) · [Join two contacts](../../src/features/electrical/BenchPanel.tsx#L46)
3. Point at a contact to read its name, direction, voltage and use. Click a part to zoom in on it, drag it to move it, and choose **Show everything** to see the whole bench again.
4. Select a wire. Check its endpoints and enter its **Gauge (AWG)** and **Length (mm)**. Review **Checks** for problems, such as 5 V on a 3.3 V contact, a missing shared ground, or ESC signals in the wrong motor order. Open **Calculations** for current, voltage drop and losses where the required inputs are present. [Wire fields](../../src/features/electrical/ElectricalPage.tsx#L628) · [Calculations](../../src/features/electrical/CalculationsPanel.tsx)

![The complete example wired on the 3D bench in Electrical Designer](../screenshots/guide/electrical.png)

**2D** shows the same cables as a diagram. It does not show microcontrollers or their single wires.

The Pixhawk 6C, Arduino UNO R3 and ESP32-DevKitC V4 have their real contacts, measured from the makers' files. [Sources and values that are not verified](../../src/three/boards/README.md). For other parts, contact names and order follow the connector type, so check the maker's manual before you wire a real drone.

## Microcontrollers and Arduino sketches

1. Under **Microcontrollers**, choose Arduino UNO R3 or ESP32-DevKitC V4, then **Add**. The board is on the bench only and adds no weight to the drone.
2. Join its contacts one wire at a time. Blaze allows a wrong wire on the bench but warns about it.
3. Select the board. **Software for this board** says which flight stacks run on it, with the source. **Not verified** means that no source we read settles it. [Board details](../../src/features/electrical/BenchPanel.tsx#L110)
4. Choose **Arduino sketch** to write code. **Open .ino** loads a sketch, **Update pins from wiring** writes the wired pins at the top and keeps your own code, and **Export .ino** saves it in a folder that the Arduino IDE opens. Blaze does not compile, upload or run sketches. [Sketch editor](../../src/features/electrical/SketchEditor.tsx#L13)

## PCB and power distribution

Choose **PCB → Import board…** in Electrical Designer to review an Altium, KiCad or EAGLE layout. Inspect the 3D assembly, individual nets and silkscreen, select the positive and return pads and enter a load. The [board guide](../alamein/board-power.md) covers local setup, attaching STEP models, mounting hardware and comparing DC predictions with measurements. Use the board designer’s original fabrication checks before manufacture.

Next, [review Engineering Analysis](analysis.md).

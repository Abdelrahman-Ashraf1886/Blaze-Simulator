# Welcome to Blaze UAV

Blaze UAV lets you **design a hobby multicopter (a drone with several rotors) on your PC and fly it in a simulator** before you buy parts or risk a real crash. You put together a virtual drone from real components, the app checks your design, and then you can fly it with a gamepad or your keyboard.

> **Who this guide is for**
> You don't need to be an engineer or a pilot. Each chapter covers one task, in this order: what you'll do, the steps, what you should see, and what to try if it goes wrong.

## What you need

- A Windows 11 PC (64-bit). A dedicated graphics card helps but is not required.
- The Blaze UAV installer or portable file, plus its checksum file, from whoever sent it to you.
- Optional: a USB or Bluetooth gamepad. A PlayStation-style controller works well. You can also fly with the keyboard.
- Optional: the data sheets for the motors, propellers and battery you plan to use. The more real numbers you enter, the more realistic the results.

## How the app is laid out

The **sidebar** on the left takes you to each area of the app:

| Area | What it's for |
| --- | --- |
| **Dashboard** | Your projects and the status of the simulation engine |
| **Drone Workshop** | Building the drone in 3D: frame, motors, propellers, battery |
| **Components** | The parts library: specifications and where each number came from |
| **Electrical Designer** | Wiring the parts together and checking the wires |
| **Engineering Analysis** | A health check of your design: weight, balance, thrust, power |
| **Flight Simulator** | Flying the drone |
| **Scenarios** | Ready-made tests, such as "hover" or "hold position in wind" |
| **Tuning** | Adjusting how the flight controller reacts |
| **Telemetry** | Replaying saved flights, graphs, and reports |
| **Settings** | Graphics, backups, logs and versions |

## The usual path

1. Install the app (chapter 3).
2. Create a project and build the drone (chapter 4).
3. Pick real components and wire them up (chapters 5 and 6).
4. Check the design in Engineering Analysis (chapter 7).
5. Fly it (chapter 8), then run tests and review what happened (chapters 9 to 12).

# Drone basics in two pages

If you're new to drones, this chapter explains the words you'll see in the app. Skip it if you already know them.

## The parts of a multicopter

| Part | What it does, in plain words |
| --- | --- |
| **Frame** | The skeleton everything bolts onto. Its size is the **motor-to-motor diagonal**, the distance between opposite motors (for example 250 mm). |
| **Motor** | Spins a propeller. Its **KV** rating is how many RPM it turns per volt with no load. Higher KV means faster, suited to smaller props. |
| **Propeller (prop)** | Pushes air down to make **thrust**. Its size is written as diameter × pitch in inches, for example 5×4.3. |
| **ESC** (electronic speed controller) | Takes orders from the flight controller and powers each motor. Its current rating (amps) must handle what the motor draws. |
| **Battery** | Usually a LiPo pack. **S count** is the number of cells (each about 3.7 V nominal, so 4S is about 14.8 V). **mAh** is capacity, meaning how long it lasts. **C rating** is how fast it can safely deliver current. |
| **Flight controller (FC)** | The drone's brain. It reads sensors and adjusts the motors hundreds of times a second to keep the drone stable. Blaze UAV uses the logic from **PX4**, a popular open-source flight controller. |
| **GPS** | Tells the drone where it is, so it can hold a position or fly home. |

## Key ideas

- **Thrust-to-weight ratio (T/W).** Total maximum thrust divided by the drone's weight. Below 1 it can't take off. Around 2 is a calm, efficient drone. 4 or more is sporty.
- **Centre of mass (CoM).** The balance point. It should sit near the middle, between the motors. If it is off to one side, some motors work harder than others.
- **Hover.** Staying still in the air. At hover, thrust equals weight.
- **Voltage sag.** Under heavy load the battery voltage drops for a moment. The app takes this into account.
- **Cut-off.** The point where the battery counts as empty, so the run ends.
- **Axes.** In the app, body **X points forward, Y points left, and Z points up**.
- **Roll, pitch, yaw, throttle.** Roll is tilting left and right, pitch is tilting forward and back, yaw is turning on the spot, and throttle is going up and down.

## Flight modes

| Mode | What it feels like |
| --- | --- |
| **Stabilized** | The sticks tilt the drone and you control height yourself. The hardest mode. |
| **Altitude** | Like Stabilized, but it holds its height when the throttle stick is centred. |
| **Position** | Holds its place in the air when you let go of the sticks. **Best for beginners.** |
| **Attitude hold** | A keyboard mode that keeps vertical speed at zero when throttle is centred. |

# Install the app

> **What you'll do**
> Check that the file you received is genuine, then install or run it. This takes about 5 minutes.

There are two versions. Pick one:

- **Setup** (`BlazeUAV-Setup-1.0.0.exe`) installs the app with a Start menu shortcut. Recommended.
- **Portable** (`BlazeUAV-Portable-1.0.0.exe`) runs without installing.

Both keep your projects in the same place for your Windows account.

## Step 1: Check the file (checksum)

A checksum is a fingerprint of a file. If it matches the one the sender gave you, the file hasn't been damaged or tampered with.

1. Put the `.exe` and `SHA256SUMS.txt` in the same folder.
2. Open that folder in File Explorer, click the address bar, type `powershell` and press **Enter**.
3. Type these two commands, using the name of the file you received:

```powershell
Get-Content .\SHA256SUMS.txt
Get-FileHash .\BlazeUAV-Setup-1.0.0.exe -Algorithm SHA256
```

4. Compare the long code from the second command with the line for that file in `SHA256SUMS.txt`, and with what the sender told you. Upper or lower case doesn't matter.

**What you should see:** all three codes match. **If they differ, stop** and ask the sender for a fresh copy.

## Step 2: Open the app

1. Double-click the `.exe`.
2. Windows may show **Windows protected your PC**, because the app isn't signed by a publisher. This is expected. Click **More info**, check the file name, then click **Run anyway**. Only do this after the checksum matched.
3. **Setup:** follow the installer, choose a folder, then start **Blaze UAV** from the Start menu or desktop. **Portable:** the app opens straight away.

**What you should see:** the **Dashboard**. After a few seconds, the simulation engine status shows **Connected**.

## Upgrading from an older version (0.1.0)

1. In the old app, press **Alt** to show the menu and choose **Help → About Blaze UAV**. Note the folder that holds the **Data file**.
2. Close the app and **copy that whole folder somewhere safe**. This is your backup.
3. Run the new installer and choose the same installation folder. For portable, run the new file under the same Windows account.
4. Open a project. The app updates the database by itself.

> **If it goes wrong**
> There's no **Run anyway** button: your PC's policy blocks unsigned apps, so ask whoever manages your PC. The engine never connects: see **Troubleshooting**.

# Build your first drone

> **What you'll do**
> Create a project and assemble a quadcopter (four motors) in Drone Workshop. Allow about 15 minutes.

## Step 1: Create a project

1. Go to **Dashboard** and click **New project**.
2. Type a **Name**, for example "My first quad".
3. Pick the frame layout that matches your number of rotors. For a quadcopter, pick a four-rotor layout.
4. Click **Create project**.
5. Under **Recent projects**, click your project's name. **Drone Workshop** opens.

## Step 2: Describe the frame

1. Under **Frame**, enter the **Motor-to-motor diagonal** (for example 250 mm) and any other sizes you know.
2. Enter the **Frame mass**, meaning how much the bare frame weighs in grams.

![Assembled quad in Drone Workshop](../../screenshots/guide/workshop.png)

## Step 3: Add motors and propellers

1. Click one of the **motor mounts** on the frame to select it.
2. Under **Add part**, choose **Motor**. Then pick your actual motor from the part's **Component** list.
3. With that motor still selected, choose **Propeller** under **Add part** and pick the propeller component.
4. Do the same for every other motor mount.

> **Tip**
> **Add part** always shows what the new part will attach to. Check it before you click.

## Step 4: Add the battery and other parts

1. Click the frame, or click empty space to clear the selection.
2. Under **Add part**, add a **Battery** and choose your pack.
3. Add the rest the same way: flight controller, ESCs, GPS.

A new part starts as a placeholder with no weight. Either link it to a component from the library, or type in its size and mass yourself.

## Step 5: Fix the warnings

1. Look at the **Checks**, **Interference** (parts overlapping) and **Mass** panels.
2. Click any finding. The app highlights the parts involved.
3. Open **Ready to fly**. It lists everything still missing before you can fly. Work down the list until it's empty.
4. Open **Propulsion** to see how well your motors and props match.

## Moving around the 3D view

- **Left drag** orbits, **right drag** pans, the **mouse wheel** zooms.
- Press **1 / 2 / 3 / 4** for top, front, right and isometric views, and **F** to fit the drone in view.

**What you should see:** a drone with all parts in place and an empty **Ready to fly** list.

> **If it goes wrong**
> A part is in the wrong place: select it and look at its position, rotation and attachment in **Assembly**. You made a mistake: press **Ctrl+Z** to undo.

# Choose components

> **What you'll do**
> Look up part specifications, add your own parts, and fill in missing numbers.

Every number in Blaze UAV records **where it came from**, such as a data sheet, a test, or your own measurement. That way you always know how much to trust a result.

![Motor specifications and provenance in Components](../../screenshots/guide/components.png)

## Look up a part

1. Open **Components** from the sidebar.
2. Click an item in the **Library**. Its specifications and their sources appear.

## Add a part you own

- **New component** creates a blank part for you to fill in from its data sheet.
- **Import pack…** loads a component pack file someone shared with you.
- **Duplicate** makes an editable copy of a built-in part. Built-in parts can't be edited directly.

## Fill in a missing value

1. Next to the missing value, click **Enter value**.
2. Type the value, **where it came from**, and **under what conditions** it applies (for example "at 16 V").

If a value applies to just one part on your drone, for example a motor you modified, use **Override** on that part in Drone Workshop instead.

# Wire it up

> **What you'll do**
> Connect the electrical parts on a 3D bench and check the wires can carry the current.

![The complete example wired on the 3D bench in Electrical Designer](../../screenshots/guide/electrical.png)

1. Open **Electrical Designer** and choose your project. Every electrical part you added in Drone Workshop is on the bench with its real connectors. To start from a complete example, make a project from the **15-inch endurance quad** preset.
2. Make connections in one of two ways:
   - Click a contact, then another. Only matching plugs join. If they do not match, a note says why.
   - Or click **Auto-wire** to let the app build a standard harness. If you already have wires, it asks before replacing them. Read the **Auto-wire notes** afterwards.
3. Point at a contact to read its name and voltage. Click a part to zoom in, and drag it to move it. **Show everything** brings the whole bench back.
4. Click a wire. Enter its **Gauge (AWG)**, which is wire thickness (a smaller number means a thicker wire), and its **Length (mm)**.
5. Look at **Checks** for problems.
6. Open **Calculations** to see current, voltage drop and power lost in the wires.

**What you should see:** every port connected and no serious findings under **Checks**.

**2D** shows the same cables as a flat diagram.

## Add an Arduino or ESP32

1. Under **Microcontrollers**, choose a board, then **Add**. It adds no weight to the drone.
2. Join its contacts one wire at a time. Blaze warns you about a dangerous wire, such as 5 V into a 3.3 V contact.
3. Select the board to see which flight software runs on it, and why.
4. Choose **Arduino sketch** to write code, open a `.ino` file, or export one for the Arduino IDE. Blaze does not compile, upload or run sketches.

> **Tip**
> **Ctrl+Z** undoes and **Ctrl+Y** redoes in Electrical Designer too.

# Check your design

> **What you'll do**
> Read the Engineering Analysis report to see whether your drone will fly well, before you try.

1. Open **Engineering Analysis** from the sidebar and choose your project.

![Engineering Analysis for the example quad](../../screenshots/guide/analysis.png)

2. Read the sections from top to bottom:

| Section | What to look for |
| --- | --- |
| **Mass properties** | Total weight and the centre of mass. The centre of mass should be near the middle. Look for parts with missing weight. |
| **Hover balance** | How much of the load each motor carries. They should be close to equal. |
| **Propulsion** | **Maximum T/W**. Aim for 2 or more. Also battery voltage and current at full throttle. |
| **Electrical** | Wiring problems. |
| **Readiness** | Anything still blocking a flight. |

3. Click a linked finding to jump straight to the field you need to fix.

A value shown as **not available** usually means some data is missing, not that something is broken.

# Your first flight

> **What you'll do**
> Set the flight conditions, set up a gamepad (optional), then take off, fly and land.

## Step 1: Set the conditions

1. Open **Flight Simulator** and choose your project.
2. In **Flight setup**, enter **Ambient altitude**, meaning how high above sea level you're flying. Optionally enter **Air temperature**. If you leave it blank, the app uses standard conditions.
3. Under **Battery cut-off at**, choose **pack voltage** or **charge drawn**, then enter the **Cut-off value** (in V or mAh). The flight ends when this limit is reached.
4. Follow any missing-input links. For example, the ground's friction and bounce are set under **Environment** in Drone Workshop.
5. Wait until **Ready to fly** is shown and the engine is connected.

## Step 2: Set up a gamepad (optional)

1. Plug in the gamepad and open **Input devices**. Press any button so it appears under **Connected devices**, then select it.
2. Move the sticks. The **Axes** readings should move.
3. Quick option: click **Use standard gamepad preset** if it's offered.
4. Manual option, for each control:
   - Choose its **Axis**.
   - Click **Start sweep**, then follow the arrow to one end and the other. Let go of the stick: the sweep finishes and sets the centre by itself.
   - For a throttle stick that doesn't spring back, click **Finish sweep** after both ends, then choose **No, use measured midpoint**.
5. For a PlayStation controller, choose a **PlayStation stick mode** using the description beside it. Click **Start guided setup**, then follow the arrows. If you push the other way, the prompt shows which way to push and stays on that step.
6. To reverse a calibrated stick control, tick **Reverse** under **Advanced**. Guided setup keeps this setting when the control uses the same axis. Button actions are fixed. Stick controls can be changed.
7. Click **Save calibration**. Guided setup saves by itself when it finishes.

![Gamepad axes and calibration controls](../../screenshots/guide/input.png)

## Step 3: Take off

1. Under **World**, pick where to fly. If the picture is jerky, choose **720p** next to **Picture**. If your computer is slow, choose **Low** next to **Graphics**. Tick **Record this flight** if you want to replay it later.
2. Select the **Position** flight mode. It's the easiest one.
3. Choose your gamepad or the keyboard in **Input source**.
4. Click **Start flight**. A picture of the world shows while it loads, and the flight then starts by itself.
5. Press **F** to show the flight data. Type a height in **Takeoff altitude (m above start)**, for example 5, and click **Takeoff**.

![A flight with its data shown](../../screenshots/guide/flight.png)

## Step 4: Fly

The flight fills the screen. Fly with the keyboard:

| Key | Action |
| --- | --- |
| **W / S** | Up / down (throttle) |
| **A / D** | Turn left / right (yaw) |
| **↑ / ↓** | Forward / back (pitch) |
| **← / →** | Left / right (roll) |

Let go of the keys to centre the controls. In Position mode, the drone then stops and holds its place.

Useful keys while flying:

- **F** shows the flight data over the world, with buttons such as **Takeoff**, **Hold** (stay here) and **Manual** (fly it yourself again).
- **Esc** pauses and opens the menu. **Space** only pauses.
- **C** changes the camera. In the built-in 3D view, **Follow** stays behind and above the drone, turns smoothly with it, and keeps the horizon level. **Chase** turns the same way and offers settings for distance, height and field of view.
- **T** takes off by itself, in a PX4 mode such as Position.

## Step 5: Land and finish

1. Press **L** to land where you are, or **H** to fly straight back to the start and land there. The way back doesn't avoid obstacles, so check the path is clear.
2. Press **Esc** and choose **End flight** to go back to the setup window, or **Restart** to fly again.

> **If it goes wrong**
> **Start flight** is greyed out: check **Ready to fly** and the engine status. The keyboard does nothing: click the flight view first. The gamepad disconnected: the run pauses, so reconnect it and follow the message on the screen.

# Run ready-made tests (Scenarios)

> **What you'll do**
> Run standard tests on your drone with one click, and read the results.

![Built-in scenarios and project conditions](../../screenshots/guide/scenarios.png)

1. Open **Scenarios** and choose your project.
2. Check **Conditions** and follow any links to fill in missing information.
3. Start with **Balanced hover**. It's the simplest test.
4. Some tests need an extra value first:
   - **Added payload** needs **Payload mass**.
   - **Wind hold** needs **Mean wind**.
   - **Gust recovery** needs **Gust**.
5. Click **Run** on one row, or **Run all** to run every test that's ready.
6. Read the verdict and each check underneath it.

> **Good to know**
> **Too heavy to climb** and **Centre of mass out of reach** are designed to show a drone failing. A "fail" from the drone there can mean the test **passed**.

To keep these runs for Telemetry, switch on **Record runs** in **Settings** first.

# Tune the flight controller

> **What you'll do**
> Change how quickly and firmly the drone reacts, then measure the result with a step test.

This is an advanced topic. The default PX4 settings work well for most drones, so try flying first.

![Tuning parameters and step test form](../../screenshots/guide/tuning.png)

## Change a setting

1. Open **Tuning** and choose your project. Fix anything listed under **Step test readiness**.
2. Find the setting. Next to it you'll see the **PX4 default**, its unit, and the allowed range.
3. Change the value and click **Save**.
4. Made a mistake? Click **Reset** on that row, or **Reset all to PX4 defaults**.

## Measure the response (step test)

A step test gives the drone a sudden command, such as "tilt 10 degrees now", and records how it responds.

1. Under **Step test**, choose what to test: rate, attitude, altitude or position.
2. Enter:
   - **Amplitude**: how big the command is.
   - **Hold (s)**: how long to wait before the command.
   - **Duration (s, including hold)**: the total test length.
   - **Decimation**: how often to record a sample. Leave the default if unsure.
3. Click **Run step test**. It uses your last saved settings.
4. Compare the command line with the measured line:

| Number | Good means |
| --- | --- |
| **Rise time** | Short. It reacts quickly. |
| **Overshoot** | Small. It doesn't swing past the target. |
| **Settling time** | Short. It calms down quickly. |
| **Steady-state error** | Near zero. It ends up where you asked. |

# Simulate sensors

> **What you'll do**
> Add realistic sensor noise (gyro, accelerometer, barometer, GPS) to your flights.

![Sensor mode in Flight setup](../../screenshots/guide/sensors.png)

1. In **Flight Simulator**, open **Sensors** under **Flight setup**.
2. Choose a **Sensor mode**:
   - **Off**: no sensor models.
   - **Recorded only**: sensor readings are saved for graphs, but the drone flies on perfect data.
   - **Fly on gyro**: the drone's rate control uses the noisy gyro, which feels more like a real drone.
3. If you have several flight controllers or GPS parts, choose which one to use.
4. Enter any measured values you have. A blank field uses the catalogue value, and typing `off` switches that effect off.
5. To get exactly the same noise every time, set the **Seed (repeats sensor noise)**.
6. Tick **Record this flight**, fly, then look at the sensor channels under **Graphs** in Telemetry.

# Replay flights and make reports

> **What you'll do**
> Watch a saved flight again, compare two flights, and export a CSV file or a PDF report.

## Replay a flight

1. Before flying, tick **Record this flight**. To make this the default, use **Settings → Recording → Record runs**. For graphs during the flight, press **F** and open **Recording**.
2. After the flight, open **Telemetry** and click the run's title. If it isn't listed, click **Refresh runs**.
3. Under **Replay**, click **Play**, drag the slider, or step with **Previous sample** and **Next sample**.

![Saved-run details, replay controls, and comparison selector](../../screenshots/guide/telemetry.png)

## Look at graphs and compare

1. Under **Graphs**, choose a **Starting layout**, or click **Add graph** and pick channels such as altitude or battery voltage.
2. To compare, pick a second flight under **Compare with**.
3. Under **Align by**, choose **Run start** to line up by time, or **Selected moments** to line up one moment from each flight.

## Check a recording (Verify)

Click **Verify**. The app replays the recorded inputs in a separate engine and checks that the result is identical. This needs a complete recording made with the same engine version. Older runs may show **cannot verify** but can still be replayed.

## Export

- **CSV (for Excel):** click **Export CSV** and choose where to save. Optional ticks: **Mode names instead of codes** and **Run details as comment lines**.
- **PDF report:** open **Report** from the selected run, check it, then click **Save as PDF**.

![Flight report with the Save as PDF control](../../screenshots/guide/report.png)

# Settings, backups and logs

> **What you'll do**
> Set graphics, back up your work, move a project to another PC, and gather logs for support.

Open **Settings** from the sidebar.

![Graphics preferences and the active drawing card in Settings](../../screenshots/guide/settings.png)

## Graphics

1. Under **Graphics**, check which **Drawing card** (graphics card) is in use.
2. Choose a **Power source** preference: **High performance** (the default, smoothest), **Power saving** (saves battery on laptops), or **System** (Windows decides).
3. Click **Restart now**, then check **Drawing card** again. Windows can override the app's choice.

## Back up everything

1. Under **Data**, click **Open data folder**.
2. Close Blaze UAV.
3. Copy that **whole folder** to a USB drive or cloud folder.

## Restore an automatic copy

The app keeps the last three database copies, made before each update.

1. Finish any recording.
2. Under **Database copies**, click **Restore** next to the date you want, then confirm with **Restore database**. The app restarts.

These copies only hold the database. 3D models, terrain and recording files need your full-folder backup.

## Move one project to another PC

1. Open **Projects** and click **Export project** on its row. Tick **Include recordings** if you want them.
2. Copy the `.blazeproj` file to the other PC.
3. There, open **Projects → Import project** and pick the file.

## Logs for support

1. Under **Logs and diagnostics**, click **Preview diagnostics** to see what will be included.
2. Leave **Include database** unticked unless asked, because it contains your project data.
3. Click **Save diagnostics** and choose where to save the zip. Nothing is sent automatically, so you decide who to share it with.

## Check your computer

Press **Alt**, then choose **Help → Check this computer**. The app runs three known simulations and confirms your PC gives the expected results. Versions are listed under **Settings → About**.

# Limits of the simulation

A simulator is a model, not reality. Use Blaze UAV to compare designs and learn, and check before you trust any single number. The main limits:

- **No real-flight comparison yet.** The app's validation report compares its results with equations and published data, not with real flights.
- **Perfect knowledge.** The simulated flight controller knows exactly where the drone is. A real drone has to estimate this from its sensors.
- **Wind.** Wind pushes on the drone's body. Effects on the propellers themselves are not modelled.
- **Ground effect** (extra lift near the ground) uses a simple single-rotor formula.
- **Return** flies one straight line home and **does not avoid obstacles**.
- **Sensors** use simplified noise, bias and delay.
- **Performance** depends on the data you entered. Wrong battery or propeller numbers give wrong flight times.

# Troubleshooting

| Problem | What to do |
| --- | --- |
| **Engine not connected** | Go to **Dashboard → Simulation engine** and wait for **Connected**. If an error stays, close and reopen the app. Still stuck? Save diagnostics (see Settings). |
| **"Windows protected your PC"** | Check the checksum first (chapter 3), then click **More info → Run anyway**. No **Run anyway** button? Your PC's policy blocks it, so ask your administrator. |
| **Checksum doesn't match** | Don't open the file. Ask the sender for a fresh copy. |
| **Flight is jerky or stutters** | In the setup window, choose **720p** next to **Picture**, or **Low** next to **Graphics**. Then open **Settings → Graphics**: choose **High performance**, click **Restart now**, and check **Drawing card** shows your faster graphics card. |
| **Start button is greyed out** | Open **Ready to fly** and fill in what's missing, and check the engine is connected. |
| **Keyboard controls do nothing** | Click the flight view first. |
| **Gamepad not listed** | Press a button on it while **Input devices** is open. |
| **"Database integrity check failed" on start** | Choose **Restore newest good copy**. If there is none, **Continue read-only at own risk** lets you look at your data, and **Quit** closes the app. |
| **A run isn't in Telemetry** | **Record this flight** was off. Switch it on before the next flight, then click **Refresh runs**. |

# Keyboard shortcuts

## Anywhere

| Key | Action |
| --- | --- |
| **F1** or **?** | List the keys for this page |
| **F11** | Full screen on or off |
| **Ctrl+1 to Ctrl+6** | Dashboard, Workshop, Electrical, Analysis, Flight, Tuning |

## Drone Workshop

| Key | Action |
| --- | --- |
| **1 / 2 / 3 / 4** | Top / front / right / isometric view |
| **F** | Fit drone in view |
| **P** | Switch perspective / flat view |
| **G** | Show or hide grid |
| **X** | Exploded view |
| **M** | Measure |
| **C** | Show centre-of-mass marker |
| **B** | Show collision shapes |
| **W / E / R** | Move / rotate / scale tool |
| **S** | Snap on or off |
| **Arrow keys, Page Up/Down** | Nudge the selected part |
| **Delete** | Delete the selected part |
| **Ctrl+Z / Ctrl+Y** | Undo / redo |
| **Ctrl+D** | Duplicate the selected part |
| **Esc** | Clear measurement or selection |

Shortcuts are ignored while you're typing in a text box.

## Flight Simulator

| Key | Action |
| --- | --- |
| **W / S** | Throttle up / down |
| **A / D** | Yaw left / right |
| **↑ / ↓** | Forward / back |
| **← / →** | Left / right |
| **Space** | Pause or resume |
| **Esc** | Menu |
| **F** | Show or hide the flight data |
| **C** | Next camera |
| **T / L / H** | Take off / land / return and land |

## Telemetry and menu

| Key | Action |
| --- | --- |
| **← / →** | Previous / next sample on a graph |
| **Enter** | Mark each end of a zoom range |
| **Esc** | Clear cursor and range |
| **Alt** | Show the menu bar |

# Glossary

| Word | Meaning |
| --- | --- |
| **AWG** | American Wire Gauge, a wire thickness scale. A smaller number means a thicker wire. |
| **C rating** | How fast a battery can safely deliver current, as a multiple of its capacity. |
| **Centre of mass** | The drone's balance point. |
| **Checksum (SHA-256)** | A file fingerprint used to confirm a download is genuine. |
| **ESC** | Electronic speed controller. It powers and controls a motor. |
| **Gauge** | See AWG. |
| **Inertia** | How hard it is to start or stop the drone rotating. |
| **KV** | Motor RPM per volt with no load. |
| **LiPo** | Lithium-polymer battery, the usual drone battery. |
| **mAh** | Battery capacity. |
| **Overshoot** | Going past the target before settling. |
| **Payload** | Extra weight carried, such as a camera. |
| **PX4** | Open-source flight controller software. Blaze UAV uses its control logic. |
| **S count** | Number of battery cells in series. 1S is about 3.7 V. |
| **Scenario** | A ready-made test flight. |
| **Step test** | A sudden command used to measure how the drone responds. |
| **Telemetry** | Data recorded during a flight. |
| **T/W** | Thrust-to-weight ratio. |
| **Yaw / pitch / roll** | Turning / tilting forward and back / tilting sideways. |

# First flight

## Set up the flight

**Flight Simulator** opens on a setup window. Choose everything there, then click **Start flight**.

1. Open **Flight Simulator** for the current project, or switch projects with the sidebar select. Under **World**, pick where to fly. On Windows, **High** graphics draws the world in Unreal. **Low** draws a simpler picture for slower computers. The flight itself is the same. In the campus worlds, Pine Valley and Old Town, **Picture** sets how sharp Unreal looks: **1080p** is sharper, **720p** lowers the graphics load. Compatible Windows viewers can share up to 60 pictures per second. If sharing fails, the flight view shows the reason and uses JPEG pictures when available. For a graphics card mismatch, choose **High performance** in Graphics settings and restart Vinci. [World and graphics](../../src/features/flight/Preflight.tsx)
2. In **Flight setup**, enter **Ambient altitude**. Enter **Air temperature** if you have a value for this run. A blank temperature uses the standard atmosphere.
3. Under **Battery cut-off at**, choose **pack voltage** or **charge drawn**. Enter the corresponding **Cut-off value** in V or mAh. The run ends at that limit.
4. Follow the missing-input links. In Drone Workshop, use **Environment** to enter friction and restitution for the ground or terrain and each obstacle you use. Configure wind or ground effect in **Flight setup** if they are part of this run. Wait for **Ready to fly** and an engine connection before starting. Conditions take effect at the next start. [Flight setup](../../src/features/flight/FlightSetup.tsx#L62) · [Surface inputs](../../src/features/workshop/EnvironmentPanel.tsx#L48)

## Choose who flies

Leave **Use an autopilot** off to fly with Vinci's own controller, using the keyboard or a gamepad. Turn it on to hand the drone to a flight stack, which then has full control. You fly it from its ground station.

- **SITL** runs the flight stack on this computer. Vinci starts ArduCopter itself on Windows, and Mission Planner connects by TCP to 127.0.0.1, port 5760. The first ArduCopter flight needs the internet, to download it. PX4, ESP32 and custom firmware are programs you start yourself. The setup window shows the port to connect them to.
- **HITL** lets a real flight board fly the simulated drone. Take the propellers off the real drone first. This path has not been flown with a real board yet.
- Betaflight and INAV are listed, but cannot fly in the app yet. [Autopilot choices](../../electron/ipc/firmware.ts)

## Calibrate a gamepad

1. Connect a gamepad and open **Input devices**. Press a button to make it appear under **Connected devices**, then select it. The diagram shows live stick movement and button presses. Select a control in the list or on the diagram to highlight its label and connection.
2. On a recognized PlayStation gamepad, choose a **PlayStation stick mode**. The description beside it shows what each stick does. A DualShock 4 starts in Mode 3 when it has no saved calibration. Select **Start guided setup**, then follow each arrow and hold the stick near the end of its travel. If you push the other way, the prompt shows which way to push and stays on that step. Release both sticks when prompted so Vinci can measure their centres and dead zones.
3. Open **Advanced** to calibrate a generic device or edit the guided measurements. Pick an **Axis**, select **Start sweep**, follow the arrow to both ends, then release the stick. The sweep finishes and sets the centre by itself. For throttle that does not centre, select **Finish sweep** and choose **No, use measured midpoint**. Check the live preview and adjust **Reverse** and **Dead zone** as needed. Guided setup keeps your **Reverse** setting for a stick control when its axis stays the same. Button actions are fixed. Stick controls can be changed.
4. Guided setup saves by itself. After other changes, select **Save calibration**. In **Flight Simulator**, select the device under **Input source** before starting and choose a PX4 mode. If the run pauses after a disconnect, reconnect and follow the message on the screen. [Calibration](../../src/features/input/CalibrationPanel.tsx) · [Flight input controls](../../src/features/flight/FlightControls.tsx)

## Start, take off and land

- **Stabilized** uses stick tilt and yaw with direct throttle shaping. **Altitude** adds altitude hold when the vertical stick is centred and the craft slows enough. **Position** adds horizontal braking and position hold. **Attitude hold** uses the keyboard and targets zero vertical speed at centred throttle. [Mode labels](../../src/features/flight/flight-mode.ts) · [Manual mode behaviour](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/blob/ad35d57eecd8be1f91b923d670dafafc668dc1a3/documentation/plans/phase-5-flight-control.md#L166) · [Attitude hold](../../src/features/flight/FlightPage.tsx)

1. Select **Position**, choose an **Input source**, and click **Start flight**. A picture of the world and a loading bar show until everything is ready, and the flight then starts by itself. For keyboard input, focus the flight view. Use **W/S** for throttle, **A/D** for yaw, and the arrow keys for pitch and roll. Release the keys to centre them.
2. Press **F** for the flight data, enter **Takeoff altitude (m above start)** and click **Takeoff**. A blank field uses the app's displayed takeoff setting. Use **Hold** to capture a position and heading. Use **Manual** to go back to the selected mode.
3. Click **Land** to descend in place. To fly back to the run start and land there, use **Return**. Return uses a straight path and has no obstacle avoidance. Check the ground and the path first.
4. Tick **Record this flight** in the setup window if you want a saved recording. [Keyboard inputs](../../src/features/flight/FlightPage.tsx) · [Automatic commands](../../src/features/flight/FlightControls.tsx) · [Hold and land](../../simulation-engine/engine-core/src/auto_modes.rs#L55) · [Return limits](../validation/report.md#L603)

## What is on the screen

A flight shows only the world. Crashes, a low battery and lost connections appear as short messages. Everything else is one key away:

- **F** shows or hides the flight data, over the world: mode, input source, instruments, the takeoff controls, live graphs and debug readouts.
- **Esc** pauses and opens the menu: **Resume**, **Restart**, **End flight** and full screen. **End flight** goes back to the setup window with your choices kept. With an autopilot the flight keeps going, because your ground station controls it.
- **Space** pauses and resumes. **C** changes the camera. High graphics keeps the one camera you chose in the setup window.
- In the built-in 3D view, **Follow** starts behind and above the drone and eases around as it turns. The horizon stays level as the drone rolls or pitches. **Chase** uses the same turn behaviour and lets you set the distance, height and field of view.
- In the Unreal **Follow** view, the flight controls sit below the picture when flight data is visible.
- **T** takes off, **L** lands and **H** returns to the start and lands. They need a PX4 mode such as **Position**. [All keys](shortcuts.md) · [Flight keys](../../src/features/flight/use-game-mode.ts)

## ArduCopter: location, missions and practice failures

These work with **ArduCopter** in **SITL**, which Vinci starts itself. Press **F** in flight to find them.

- **Location.** In the two AAST New Alamein worlds, Mission Planner shows the drone at the campus's estimated position, about 30.8293° N, 28.8847° E at the start point. Other worlds are not real places, so their map position means nothing.
- **Sensors.** Without GPS, a compass or position estimation, ArduCopter itself refuses waypoint missions.
- **Settings.** Vinci keeps the parameters you change in the ground station, for each project, and sets them again on the next flight. Its own values for the simulated drone and sensors always win. If a change stops the drone from flying, use **Reset autopilot settings** under **Advanced** in the setup window.
- **Missions.** Write a mission from your ground station, then name it and choose **Save mission**. This keeps the waypoints, geofence and rally points for this project and world. **Load** puts them back on another flight, only while the drone is disarmed. It never arms the drone or starts the mission. Read the mission in your ground station to see it.
- **Practice failures.** Fail the GPS, one motor or the radio link, now or after 10 or 30 seconds, and restore it. The failure also appears in the ground station's messages. A new flight starts with everything working.

The app itself opens in full screen. **F11**, or the button in the bottom right corner, switches to a window, and the app remembers your choice. The buttons to minimize and close are next to it.

![A flight with its data shown](../screenshots/guide/flight.png)

Next, [run scenarios](scenarios.md) or [review your recording](telemetry.md).

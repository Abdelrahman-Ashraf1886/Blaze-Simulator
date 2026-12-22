# P10 · Scanning LiDAR without a renderer

Rapier supplies every range. The scan runs on the simulation clock whether or not a viewer is open.

## Enable it

Add `lidar` to an Alamein model that already has `sensorSuite`. Omitting it changes nothing. Unknown keys, an unknown
profile or an explicit null are invalid.

```json
"lidar": { "profile": "scan-16" }
```

| Profile | Channels | Columns | Period | Sweep |
| --- | --- | --- | --- | --- |
| `reference-36` | 1 at 0° | 36 | 100 ms | All columns at one instant, body-centred, for the V8 station regression |
| `scan-16` | 16 from −15° to +15° in 2° steps | 360 | 100 ms | Columns spread evenly over the period |

`scan-16` is mounted 5 cm above the body origin and `reference-36` at the origin. Both are level and face forward.
Only `sensor-stream` accepts `lidar`. Every other mode refuses the model.

These are generic geometries, not a model of a product. Range noise and multiple returns are not modelled.

## Stream format 1

`sensor-stream` writes one extra NDJSON line per completed scan, apart from the `event` lines:

```json
{"lidar":{"version":1,"scan":0,"profile":"scan-16","frame":"lidar_link","start_us":0,"period_us":100000,
"mount":{"position_m":[0,0,0.05],"sensor_to_flu_xyzw":[0,0,0,1]},"limits_m":[0.1,40],
"elevations_rad":[-0.2617993878],"azimuths_rad":[0],"column_offset_us":[0],
"ranges_m":[1.5],"status":"H"}}
```

- `elevations_rad` has one entry per channel, `azimuths_rad` and `column_offset_us` one per column. Azimuth 0 is sensor
  forward and grows to the left. Elevation grows upward.
- `ranges_m` and `status` are column-major. Beam `column * channels + channel`.
- A beam starts at the mount at `start_us + column_offset_us[column]`, using the body pose at that time. The point is
  `range * [cos(el) cos(az), cos(el) sin(az), sin(el)]` in the sensor frame at that time. Points are not motion-corrected.
- `ranges_m` is null unless the status is `H`.

| Status | Meaning |
| --- | --- |
| `H` | Return inside the limits |
| `N` | The beam reached the maximum range with nothing in the way |
| `U` | A surface tagged `glass:` or `mesh:` was hit first, at any distance. The space behind it is unknown, not free |
| `C` | A surface closer than the minimum range |

Only `N` is evidence of free space, up to the maximum range.

Column offsets are whole microseconds, rounded down. A scan that is unfinished when the run ends is not written. Parts
that broke off the drone count as surfaces.

## Results

![Returns from one scan over the collision shapes of the Engineering hall](evidence/P10-lidar-plan.png)

One `scan-16` scan at the Hall station, decoded by the ROS 2 converter. The two short lines beside the drone are the
aircraft exhibit, whose wing lies just below the cut. [The same scan as a range image](evidence/P10-lidar-panorama.png).

| Check | Result |
| --- | --- |
| Static room with walls, a 2 cm post, an opening and a glass panel | Worst error 7e-15 m against closed-form answers |
| Yaw at 3 rad/s while moving | Worst error 1.7e-7 m against the pose at each column's time |
| Seven V8 stations, shortest of 36 beams | All within 0.001 m of the reference |
| Door with 72 beams | 0.9938 m |
| Wing at the Hall | 2.6547 m at 1.79 m height and 0.8954 m at 1.70 m. `scan-16` finds the wing from 1.79 m, nearest 0.860 m |
| P05 sensor events with and without `lidar` | Identical |
| Cost at the Hall with 1,240 colliders | About 30 ms and 122 kB per `scan-16` scan, including JSON |

## ROS 2

```sh
simulation-engine/target/app/drone-engine --autopilot sensor-stream 3000 model.json \
  | python3 -B scripts/alamein/ros2/sensor_bridge.py --clock --tf
```

`blaze/points` is an organized `PointCloud2` with one row per channel and the fields `x y z t ring status`. `t` is
nanoseconds after the header stamp and `status` is the letter's ASCII code. Beams without a return have NaN coordinates.
`--clock` publishes `/clock` and `--tf` the static `base_link` to `lidar_link` transform. Use one bridge per world. The
conversion is tested without ROS. The publisher has not been run on a live ROS graph.

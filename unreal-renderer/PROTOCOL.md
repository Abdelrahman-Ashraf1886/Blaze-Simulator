# Renderer control protocol 2

Poses keep using best-effort UDP version 1 on `127.0.0.1:14681`. This document adds a reliable control
channel between the desktop and a viewer that the desktop launched. Rust and Rapier never wait for it.

## Transport

- The desktop listens on TCP `127.0.0.1`, ephemeral port, and launches the viewer with
  `-BlazeControl=127.0.0.1:<port>` and `-BlazeControlToken=<32 lowercase hex characters>`.
- One UTF-8 JSON object per line, ending in `\n`. A line may not exceed 65,536 bytes including the newline.
  A longer line, invalid JSON, a non-object or an unknown `type` is a `bad-message` error and closes the connection.
- Images never travel on this channel.
- Without `-BlazeControl` the viewer runs in legacy mode: UDP version 1 with no verification.
- One authenticated viewer at a time. A new authenticated connection replaces the previous one.
- At most 64 outbound messages may be queued on either side. Snapshots replace an unsent snapshot.
  Overflow closes the connection.

## Messages

Sequence for every connection, including a reconnection:

| # | Direction | Message |
| --- | --- | --- |
| 1 | viewer to desktop | `{"type":"hello","protocolVersions":[2],"token":"...","capabilities":["pose-udp-v1","collision-check","alamein-v8"]}` |
| 2 | desktop to viewer | `{"type":"ready","protocolVersion":2,"sessionId":"<digits>","projectId":"..."}` |
| 3 | desktop to viewer | `{"type":"worldManifest","worldId":"alamein","frame":"map_enu","units":"m","obstacleCount":1240,"collidersDigest":"<40 hex>"}` |
| 4 | viewer to desktop | `{"type":"worldStatus","accepted":true,"worldId":"alamein","geometry":"authored","level":"/Game/Blaze/Worlds/Alamein","obstacleCount":1240,"collidersDigest":"<40 hex>","maxPlacementErrorCm":null,"reason":null}` |
| 5 | desktop to viewer | `{"type":"snapshot","sessionId":"...","state":{...}}` with the full latest `diagnostic.state`, or no message if no flight has started |

- Afterwards the desktop sends `{"type":"reset","sessionId":"<new digits>","reason":"flight-start"}` when a flight
  restarts, then a snapshot. `sessionId` matches
  `^\d{1,24}(-\d{1,12})?$` and every new one is newer than the last. A local flight uses digits of equal length, ordered
  as text. A SITL bridge uses `<start in microseconds>-<process ID>` for its whole life: these are ordered by the number
  before the dash, and another process ID with the same number is a different session, not a newer one.
- In a SITL session the bridge sends the UDP poses itself, without waiting for the handshake, so only the viewer's gate
  applies. The desktop takes `sessionId` and the snapshot state from the frames the bridge also sends to it.
- Both sides send `{"type":"heartbeat"}` every 1 s. Five seconds without any message closes the connection.
- `{"type":"error","code":"...","reason":"..."}` precedes a deliberate close.
  Codes: `unsupported-version`, `bad-token`, `bad-message`, `world-mismatch`, `stale-session`, `timeout`.
- `hello` must arrive within 5 s of connecting, and `worldStatus` within 5 s of `worldManifest`.
- `unsupported-version`, `bad-token` and `world-mismatch` are final. The viewer does not reconnect.
  After any other loss it retries every 1 s, performs the whole sequence again and reuses its existing actors.
- The desktop publishes UDP poses only after an accepted `worldStatus` on the current connection.
- With control enabled the viewer ignores every UDP pose until `worldStatus` was accepted on the current connection,
  and ignores UDP poses whose `sessionId` differs from the one last given by `ready` or `reset`.
- A wrong `projectId` in `ready` is a `world-mismatch`. A `ready` or `reset` with an older session is `stale-session`.
- `reset` may arrive any time after `ready`. A snapshot older than the displayed step is ignored without an error.
- A replaced connection closes without an error message.
- A viewer whose model or level fails to load never connects. The desktop reports a missing handshake after 30 s. A missing or incompatible Alamein level requests exit code 42 and the desktop reports the rebuild required.
- The token only stops accidental connections from other local programs. Unreal may log its command line.
- A snapshot applies even if its step equals the last displayed step. A snapshot for another session is `stale-session`.

## World check

The viewer refuses the world (`accepted:false` and a `reason` naming the differing field, then a `world-mismatch`
error) when `worldId`, `frame`, `units`, `obstacleCount` or `collidersDigest` differs from the model file it loaded,
or when any placed box or cylinder component, converted back from Unreal, is more than 2 cm from the model.
The error of a box is the largest distance between matching oriented corners. World-axis bounds would hide a
mirrored yaw. The error of a cylinder is the largest cap-centre distance plus the difference in radius.
`maxPlacementErrorCm` reports the largest error.

`geometry` is `collision` for procedural geometry and `authored` for a streamed level. `level` is the package that
actually loaded or `null`. An authored level has no registered colliders yet, so it reports
`maxPlacementErrorCm:null`. The desktop shows it as unverified. Detailed racks, buildings, crowns, boulders,
hulls and terrain are not measured. When nothing was measured the value is `null`.

The desktop makes the same comparison on the values in `worldStatus`. It treats a status it disagrees with, or a
placement error above 2, as `world-mismatch` even if `accepted` is true.

For the authored Alamein preset the desktop also requires the `alamein-v8` hello capability,
`geometry: "authored"` and the exact level `/Game/Blaze/Worlds/Alamein`. Both desktop launchers
withhold previews until the handshake completes. The viewer checks that exactly one actor
in the streamed level has a `BlazeCampusV8_<collidersDigest>` tag matching the flight's
1,240 obstacles and that the coach actor tagged `BlazeCoach1237` exists exactly once.
This checks source revision. The detailed surfaces still have the unverified status above.
The check runs on level load even when launching without a control endpoint.

For local moving flights the viewer reads the three preset paths from
`flightStart.environment.movers`. It animates the coach actor in place, after checking
its starting pivot and heading against the path, and spawns two walkers. Positions are
sampled from the existing `timeS` in TCP snapshots and accepted UDP poses. No wall clock
drives motion. Reset restores time zero. The collider digest remains the static source
revision and does not attest to dynamic paths.

The V9 campus (`worldId: "alamein-v9"`) works the same way with the `alamein-v9` capability, the level
`/Game/Blaze/Worlds/AlameinV9`, or `AlameinV9Night` when the model has `visualization.campusNight`, and one `BlazeCampusV9_<collidersDigest>` tag. There is no coach tag. Every mover in
`flightStart.environment.movers` needs an actor tagged `BlazeMover_<id>` in the level. The viewer moves those,
hides the rest and refuses the flight if one is missing. `visualization.campusEffects` switches the pictures-only effects.

## Collider digest

A revision check, not a security feature. Input: `flightStart.environment.obstacles` of the model JSON.
Obstacle IDs, names, surface values and order do not affect it.

`Q(v, s) = floor(v * s + 0.5)` in IEEE double, printed as a base-10 integer, never `-0`.
Lengths use s = 10000 (0.1 mm) and quaternion components s = 1000000.
Quantize the quaternion first. If the first nonzero of (w, z, y, x) is negative, negate all four integers.

One line per obstacle, fields joined by `|`. A missing `type` means `box`.

- box: `box|cx|cy|cz|qx|qy|qz|qw|hx|hy|hz` (`halfExtents`)
- cylinder: `cylinder|cx|cy|cz|qx|qy|qz|qw|radius|height`
- hull: `hull|cx|cy|cz|qx|qy|qz|qw|<point count>|x0|y0|z0|x1|...` in stored order

Sort lines by ASCII byte order, join with `\n` without a trailing newline and take the lowercase hex SHA-1.
An empty list hashes the empty string.

Test vector (`tests/fixtures/renderer-digest.json`) covers both sides.

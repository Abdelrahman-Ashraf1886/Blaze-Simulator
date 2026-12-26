# Open the campus without Unreal

Fly a drone around the whole V9 campus, by day or night. You do not need Unreal, Git or anything else installed.

1. [Download this branch as a ZIP](https://github.com/Abdelrahman-Ashraf1886/Blaze-Simulator/archive/refs/heads/unreal-5.9-campus.zip). It is large, more than 426 MB.
2. Right-click the ZIP, choose **Extract All**, and wait until it finishes.
3. Open the folder `play-campus` and double-click **Play Campus.bat**. The first time it checks and unpacks the game. After that it starts at once.

Windows may show two messages:

- *Windows protected your PC*: the launcher is not signed. Choose **More info**, then **Run anyway**.
- *Allow public and private networks to access this app?*: choose **Cancel**. The game does not need the network.

| Key | |
|---|---|
| W A S D, Space / Ctrl, Q E or mouse, Shift | fly, up / down, turn and look, faster |
| C / N / F | camera on the drone / day or night / dust, birds and leaves |
| T / R / H / Esc | automatic tour / back to the start / hide the help / quit |

**Needs** 64-bit Windows 10 or 11, a graphics card with DirectX 12, and about 2 GB of free disk space. It was measured only on an RTX 3050 Ti laptop with 4 GB: about 69 fps at 1080p. Slower cards are untested.

This is for looking around. The drone is a simple hover model, not Blaze's flight physics. Building positions and heights are estimates, not a survey.

To remove it, delete the folder. Settings and logs are kept in the same folder.

## For developers

`game.zip.*` and `world.zip.*` are pieces of two ZIP files, because GitHub refuses files over 100 MB. `parts.txt` holds their SHA-256 checksums. To renew them, run `package_fly.py` and then `publish_fly.py` in `unreal-renderer/campus_v9`. Every renewal adds about 426 MB to the repository for good, so do it only for a real release.

Made with Unreal Engine 5.9. Unreal® is a trademark or registered trademark of Epic Games, Inc. in the United States of America and elsewhere. Surface pictures: Poly Haven (CC0). People: MakeHuman (CC0).

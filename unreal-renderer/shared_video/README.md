# Shared video test page

A small Electron program that starts the packaged viewer, flies a circle, shows the picture and measures it. It does not use the app's code.
The app-side steps are in [APP_HANDOFF.md](APP_HANDOFF.md), the messages in [PROTOCOL.md](../PROTOCOL.md).

```powershell
node_modules\electron\dist\electron.exe unreal-renderer\shared_video --model=C:\path\blaze-autopilot-model.json --seconds=60 --out=C:\path\result.json
```

| Option | Meaning |
| --- | --- |
| `--model=` | Model exported from Blaze. Required |
| `--viewer=` | Another `BlazeUnreal.exe`. Default: `release/blaze-unreal/Windows/BlazeUnreal/Binaries/Win64` |
| `--mode=shared` | `shared`, `jpeg` (JPEG of the main view at the full size) or `legacy` (the launch options Blaze uses today) |
| `--seconds=60 --settle=10` | Measured time, and waiting time before it |
| `--pose-hz=60` | Poses per second. The app sends about 30 today |
| `--size=1920x1080` | Picture and window size |
| `--still` | The drone stands in one place, for comparing pictures |
| `--shot=file.png` | Screenshot of the page after measuring |
| `--tour` | Fly turns, backward, sideways, hard tilt and close to a wall instead of the circle |
| `--record=film.mp4` | Fly that tour once and film it, with captions |
| `--gpu=low` | Electron draws on the power-saving GPU, to test two GPUs |
| `--test=` | Half way: `reconnect`, `stop`, `viewer-restart` or `desktop-crash` |
| `--viewer-args=` | More options for the viewer, separated by spaces |

`sendToScreenMs` runs from sending a pose to drawing the picture that shows it, and does not include the screen itself. `poseToPictureMs` is the
viewer's own part of that. `cardMiB` is the memory used on the whole graphics card, not only by the viewer.

`python test_video_core.py` tests the message rules without Unreal. It needs the Visual Studio C++ tools.

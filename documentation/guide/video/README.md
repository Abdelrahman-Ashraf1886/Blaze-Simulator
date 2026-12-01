# Offline narrated video guide

Run from the repository root:

```powershell
npm run build
npm run guide:video
```

The generator uses Windows PowerShell `System.Speech.Synthesis.SpeechSynthesizer`, installed English voices, Playwright Chromium, and Playwright `_electron`. No network services, downloads, or package installation are used. App requests to HTTP/HTTPS are blocked. The example quad reproduces the existing guide screenshot fixture. Its isolated data profile is under `out/profile/`; personal app data is not opened.

`script.json` contains one narration per slide or live demonstration. The seven chapter pairs follow the PDF workflow order: launch, engineering analysis, first flight, scenarios, tuning, telemetry, settings. Logs are introduced with analysis and demonstrated in Settings. The opening and closing slides complete 16 segments. Slides use the app's CSS colour tokens and locally embedded IBM Plex Sans. Generated HTML, screenshots, recordings, WAVs, and intermediate MP4s live under `out/`.

`speech.ps1` writes a WAV for each segment. The WAV data size and byte rate determine duration, with 0.7 seconds of extra screen time, rounded up to a 30 fps frame. Capture records preparation followed by a timed demonstration. Assembly trims preparation from the beginning of each recording, pads audio, encodes consistent H.264/AAC segments, and concatenates them. `chapters.md` and `captions.srt` follow the same timeline. Subtitle sentence boundaries are estimated by word count within each audio-aligned segment.

`FFMPEG_PATH` can name an existing ffmpeg executable. Otherwise PATH is searched. If absent, the generator leaves completed recordings and WAVs and prints the final assembly command. Once ffmpeg is available, run:

```powershell
node documentation/guide/video/record.mjs --assemble-only
```

This reads the real WAV durations and generates `assemble.ps1`, containing the exact ffmpeg commands, before assembling `Blaze-UAV-Guide.mp4`. Nothing is downloaded.

## Current execution status

`npm run build` passed on this machine. Final video generation is blocked by two host restrictions: Windows System.Speech throws a null-reference exception in `SAPICategories.DefaultDeviceOut()` when initializing the synthesizer (also when directly setting WAV output), and Playwright Electron process launch returns `spawn EPERM`. English David and Zira voice registrations are present. ffmpeg is also absent from PATH and `FFMPEG_PATH`.

Consequently **no WAVs, recorded clips, rendered screenshots, or final MP4 were produced or visually verified**. The HTML slides, script, and provisional chapters/subtitles are prepared. Their estimated runtime is **6:22.47**. Resolve the Windows speech and process-launch restrictions, then rerun `npm run guide:video`; this replaces provisional timing with actual WAV timing. The current session cannot grant the required host access.

For offline static preparation only, run `npm run guide:video -- --prepare-only`. To attempt visual recordings with estimated durations, use `--visuals-only`; these are previews, not the final synchronized deliverable.

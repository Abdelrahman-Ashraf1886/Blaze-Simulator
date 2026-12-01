$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$mediaRoot = Join-Path $PSScriptRoot 'out'
New-Item -ItemType Directory -Force -Path $mediaRoot | Out-Null
$scriptData = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'script.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $voice = $speaker.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'en-*' } | Select-Object -First 1
  if (-not $voice) { throw 'An installed English Windows System.Speech voice is required. No network voice will be used.' }
  $speaker.SelectVoice($voice.VoiceInfo.Name)
  $speaker.Rate = 0
  $speaker.Volume = 100
  foreach ($segment in $scriptData.segments) {
    $speaker.SetOutputToWaveFile((Join-Path $mediaRoot ($segment.id + '.wav')))
    $speaker.Speak($segment.narration)
    $speaker.SetOutputToNull()
  }
  $voice.VoiceInfo.Name | Set-Content -LiteralPath (Join-Path $mediaRoot 'voice.txt') -Encoding UTF8
} finally { $speaker.Dispose() }

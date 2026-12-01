import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { here, out, segments, timeline } from './media.mjs'
const seconds = timeline()
const executable = process.env.FFMPEG_PATH || 'ffmpeg'
const probe = spawnSync(executable, ['-version'], { windowsHide:true })
if (probe.error && probe.error.code !== 'ENOENT') throw probe.error
if (!probe.error && probe.status !== 0) throw Error('ffmpeg was found but failed to run')
const commands = []
for (const s of segments) {
  const video = join(out, s.id + '.webm'), audio = join(out, s.id + '.wav')
  if (!existsSync(video)) throw Error('Missing video: ' + video)
  // Recordings include preparation at the beginning. Keep the timed demonstration at their end.
  commands.push(['-y', '-sseof', '-' + s.duration.toFixed(6), '-i', video, '-i', audio,
    '-map','0:v:0','-map','1:a:0','-t', s.duration.toFixed(6),
    '-vf','fps=30,scale=1920:1080,setsar=1,tpad=stop_mode=clone:stop_duration=1',
    '-af','apad','-c:v','libx264','-preset','medium','-crf','20','-pix_fmt','yuv420p',
    '-c:a','aac','-ar','48000','-ac','2','-video_track_timescale','90000',join(out,s.id+'.mp4')])
}
writeFileSync(join(out,'concat.txt'), segments.map(s => `file '${s.id}.mp4'`).join('\n')+'\n')
commands.push(['-y','-f','concat','-safe','0','-i',join(out,'concat.txt'),'-c','copy','-movflags','+faststart',join(here,'Blaze-UAV-Guide.mp4')])
const quote = x => "'" + x.replaceAll("'", "''") + "'"
writeFileSync(join(here,'assemble.ps1'), "$ErrorActionPreference = 'Stop'\nif (-not $env:FFMPEG_PATH) { $env:FFMPEG_PATH = 'ffmpeg' }\n" + commands.map(args => '& $env:FFMPEG_PATH ' + args.map(quote).join(' ') + "\nif ($LASTEXITCODE -ne 0) { throw 'ffmpeg failed' }").join('\n')+'\n')
if (probe.error) {
  console.log(`Prepared ${segments.length} narrated segments; ${(seconds/60).toFixed(2)} minutes. ffmpeg is absent.`)
  console.log('Final command once ffmpeg is available (or FFMPEG_PATH is set):')
  console.log('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "documentation/guide/video/assemble.ps1"')
} else {
  for (const args of commands) {
    const result = spawnSync(executable,args,{stdio:'inherit',windowsHide:true})
    if (result.error) throw result.error
    if (result.status !== 0) throw Error('ffmpeg assembly failed')
  }
  console.log(`Created Blaze-UAV-Guide.mp4: ${seconds.toFixed(2)} seconds, H.264 + AAC.`)
}

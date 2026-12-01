import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
export const here = dirname(fileURLToPath(import.meta.url))
export const out = join(here, 'out')
export const script = JSON.parse(readFileSync(join(here, 'script.json'), 'utf8').replace(/^\uFEFF/, ''))
export function wavDuration(path) {
  const b = readFileSync(path)
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw Error('Invalid WAV: ' + path)
  let rate, bytes
  for (let p = 12; p + 8 <= b.length;) {
    const n = b.readUInt32LE(p + 4), type = b.toString('ascii', p, p + 4)
    if (type === 'fmt ') rate = b.readUInt32LE(p + 16)
    if (type === 'data') bytes = n
    p += 8 + n + (n % 2)
  }
  if (!rate || !bytes) throw Error('Empty WAV: ' + path)
  return bytes / rate
}
export const segments = script.segments.map(s => {
  const audioSeconds = process.env.BLAZE_GUIDE_VISUALS_ONLY === '1' ? s.narration.split(/\s+/).length / 2.45 : wavDuration(join(out, s.id + '.wav'))
  // Frame-aligned duration: audio plus 0.7 s, rounded up to 30 fps.
  return { ...s, audioSeconds, duration: Math.ceil((audioSeconds + .7) * 30) / 30 }
})
export function timeline() {
  mkdirSync(out, { recursive: true })
  let seconds = 0, cues = [], chapters = ['# Blaze UAV video guide', '', script.order, '', ...(process.env.BLAZE_GUIDE_VISUALS_ONLY === '1' ? ['**PROVISIONAL: speech generation is blocked on this computer. Times below use estimated speech lengths; rerun guide:video after repairing Windows speech.**', ''] : [])]
  const stamp = (t, srt = false) => {
    const ms = Math.round(t * 1000)
    return `${String(Math.floor(ms / 3600000)).padStart(2,'0')}:${String(Math.floor(ms / 60000) % 60).padStart(2,'0')}:${String(Math.floor(ms / 1000) % 60).padStart(2,'0')}${srt ? ',' : '.'}${String(ms % 1000).padStart(3,'0')}`
  }
  for (const s of segments) {
    chapters.push(`- ${stamp(seconds)} — ${s.title}: ${s.caption}`)
    const sentences = s.narration.match(/[^.!?]+[.!?]+|[^.!?]+$/g).map(x => x.trim())
    const weights = sentences.map(x => x.split(/\s+/).length), total = weights.reduce((a,b) => a+b, 0)
    let pos = seconds
    sentences.forEach((sentence, i) => {
      const end = pos + s.audioSeconds * weights[i] / total
      // Timing within each spoken segment is estimated by sentence word count.
      const lines = sentence.replace(/(.{1,76})(?:\s+|$)/g, '$1\n').trim()
      cues.push(`${cues.length + 1}\n${stamp(pos,true)} --> ${stamp(end,true)}\n${lines}\n`)
      pos = end
    })
    seconds += s.duration
  }
  if (seconds < 240 || seconds > 480) throw Error(`Narrated duration ${seconds.toFixed(1)}s is outside 4–8 minutes`)
  writeFileSync(join(here, 'chapters.md'), chapters.join('\n') + `\n\nTotal: ${stamp(seconds)}. Sentence subtitle timing is estimated within each audio-aligned segment.\n`)
  writeFileSync(join(here, 'captions.srt'), cues.join('\n'))
  writeFileSync(join(out, 'timeline.json'), JSON.stringify({ width:1920, height:1080, fps:30, seconds, segments }, null, 2))
  return seconds
}

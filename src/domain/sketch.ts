/** Arduino sketches for the boards on the wiring bench. Pure text work: nothing is compiled or run here. */
import type { PinWire } from '../../electron/ipc/contract'
import type { BenchIndex } from './pins'

const START = '// Pins from the Blaze wiring (Blaze rewrites this part)'
const END = '// End of the Blaze pins'

/** The pin as Arduino code names it: 9 for D9 and GPIO9, A0 for A0. Null for supplies and unnumbered contacts. */
export function arduinoPin(contact: string): string | null {
  const digital = /^(?:D|GPIO)(\d+)$/.exec(contact)
  if (digital) return digital[1]!
  return /^(A\d|SDA|SCL)$/.test(contact) ? contact : null
}

const constant = (label: string) => {
  const name = label.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase()
  return /^\d/.test(name) ? `PIN_${name}` : name || 'PIN'
}

/** One constant per wired signal pin, named after what it connects to. */
export function pinDefinitions(index: BenchIndex, boardId: string, wires: readonly PinWire[]): string {
  const used = new Map<string, number>()
  const lines = wires.flatMap((w) => {
    const [mine, other] = w.from.partId === boardId ? [w.from, w.to] : w.to.partId === boardId ? [w.to, w.from] : []
    const pin = mine && arduinoPin(mine.pin)
    if (!pin || !other) return []
    const base = constant(index.label(other))
    const n = (used.get(base) ?? 0) + 1
    used.set(base, n)
    return [`const int ${n > 1 ? `${base}_${n}` : base} = ${pin};`]
  })
  return [START, ...(lines.length ? lines : ['// No signal pins are wired yet.']), END].join('\n')
}

/** Puts the definitions into the sketch, replacing the block Blaze wrote before. The rest is untouched. */
export function withPins(sketch: string, definitions: string): string {
  const eol = sketch.includes('\r\n') ? '\r\n' : '\n'
  const block = definitions.replaceAll('\n', eol)
  const start = sketch.indexOf(START)
  const end = sketch.indexOf(END, start)
  if (start >= 0 && end > start) return sketch.slice(0, start) + block + sketch.slice(end + END.length)
  return `${block}${eol}${eol}${sketch}`
}

export const newSketch = (definitions: string) => `${definitions}

void setup() {
  // Runs once when the board starts.
  Serial.begin(115200);
}

void loop() {
  // Runs again and again.
}
`

/** A name the Arduino IDE accepts for a sketch and its folder. */
export function sketchName(name: string): string {
  const clean = name.normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[^A-Za-z0-9]+|_+$/g, '').slice(0, 60)
  return clean || 'sketch'
}

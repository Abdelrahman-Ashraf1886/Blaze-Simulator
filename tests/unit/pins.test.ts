import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as path } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Component } from '../../electron/ipc/component-fields'
import type { BenchBoard, PinWire, Wire } from '../../electron/ipc/contract'
import { readSketch, writeSketch } from '../../electron/main/sketch-files'
import { BOARDS, boardOfComponent, contactsOfPort, stackRefusal } from '../../src/domain/boards'
import { benchIndex, benchParts, conductorsOf, join, pinFindings, voltsOf } from '../../src/domain/pins'
import { arduinoPin, newSketch, pinDefinitions, sketchName, withPins } from '../../src/domain/sketch'
import { autoWire, type WiringPart } from '../../src/domain/wiring'
import seed from '../../database/seed/components.v1.json?raw'
import { parsePack } from '../../electron/main/components/pack'

const library = parsePack(seed).map(({ id, input }) => ({ ...input, id }) as unknown as Component)
const component = (name: string) => library.find((c) => c.name === name)!
const part = (id: string, name: string, kind: WiringPart['kind'], componentName: string, motorNumber: number | null = null): WiringPart =>
  ({ id, name, kind, component: component(componentName), motorNumber })

const drone: WiringPart[] = [
  part('fc', 'Pixhawk', 'flight-controller', 'Pixhawk 6C'),
  part('bat', 'Battery', 'battery', 'Tattu G-Tech 5200mAh 4S 35C'),
  part('pm', 'Power module', 'payload', 'PM02 V3'),
  part('gps', 'GPS', 'gps', 'M10 GPS'),
  part('radio', 'Radio', 'sensor', 'SiK Telemetry Radio V3 100mW'),
  part('rx', 'Receiver', 'sensor', 'RP3 V2 ExpressLRS 2.4GHz Nano Receiver'),
  ...[1, 2, 3, 4].flatMap((n) => [part(`esc${n}`, `ESC ${n}`, 'esc', 'Tekko32 F4 45A ESC (AM32)'), part(`m${n}`, `Motor ${n}`, 'motor', 'MN3110 KV470', n)]),
]
const boards: BenchBoard[] = [{ id: 'uno', model: 'arduino-uno-r3', name: 'Arduino' }, { id: 'esp', model: 'esp32-devkitc-v4', name: 'ESP32' }]
const parts = benchParts(drone, boards)
const index = benchIndex(parts)
let n = 0
const single = (a: [string, string], b: [string, string]): PinWire => ({ id: `w${n++}`, from: { partId: a[0], pin: a[1] }, to: { partId: b[0], pin: b[1] }, color: null })
const problems = (...wires: PinWire[]) => pinFindings(parts, wires, []).filter((f) => f.rule !== 'pin-ground').map((f) => [f.rule, f.severity])

describe('real contacts', () => {
  const pixhawk = boardOfComponent(component('Pixhawk 6C').id)!
  it('finds the contacts behind every library port and output of the Pixhawk 6C', () => {
    for (const port of (component('Pixhawk 6C').specs.ports!.value as unknown as { name: string }[])) expect(contactsOfPort(pixhawk, port.name), port.name).not.toHaveLength(0)
    expect(contactsOfPort(pixhawk, 'PWM3').map((c) => c.id)).toEqual(['MAIN_3', 'MAIN_GND'])
    expect(contactsOfPort(pixhawk, 'PWM9').map((c) => c.id)).toEqual(['AUX_1', 'AUX_GND'])
    expect(contactsOfPort(pixhawk, 'GPS1')).toHaveLength(10)
  })
  it('reads stated voltages only', () => {
    expect([voltsOf('5 V'), voltsOf('7-12 V'), voltsOf('4.75-5.25 V'), voltsOf(null), voltsOf('high')]).toEqual([[5, 5], [7, 12], [4.75, 5.25], null, null])
  })
  it('says which stacks a board cannot run, and why', () => {
    expect(stackRefusal(pixhawk, 'px4')).toBeNull()
    expect(stackRefusal(pixhawk, 'betaflight')?.url).toMatch(/^https:/)
    expect(stackRefusal(pixhawk, 'esp32')?.detail).toContain('ESP32')
    expect(stackRefusal(BOARDS['arduino-uno-r3'], 'ardupilot')?.detail).toContain('AVR')
    expect(stackRefusal(BOARDS['esp32-devkitc-v4'], 'px4')).toBeNull() // not verified is not a refusal
  })
})

describe('the first example', () => {
  const { wires, notes } = autoWire(drone, () => `c${n++}`)
  const cable = (id: string) => wires.find((w) => w.from.partId === id && w.to.partId === 'fc')!
  it('wires every part and passes the pin checks', () => {
    expect(notes).toEqual([])
    expect(pinFindings(parts, [], wires)).toEqual([])
  })
  it('crosses transmit and receive, and joins like with like', () => {
    const pairs = (w: Wire) => conductorsOf(index, w).map((c) => [c.from.pin, c.to.pin])
    expect(pairs(cable('gps'))).toHaveLength(10)
    expect(pairs(cable('gps'))).toEqual(expect.arrayContaining([['data:TX', 'GPS1_RX'], ['data:RX', 'GPS1_TX'], ['data:SCL', 'GPS1_SCL'], ['data:GND', 'GPS1_GND']]))
    expect(pairs(cable('radio'))).toEqual(expect.arrayContaining([['data:TX', 'TELEM1_RX'], ['data:RX', 'TELEM1_TX'], ['data:RTS', 'TELEM1_CTS'], ['data:CTS', 'TELEM1_RTS']]))
    expect(pairs(cable('rx')).sort()).toEqual([['data:GND', 'TELEM2_GND'], ['data:RX', 'TELEM2_TX'], ['data:TX', 'TELEM2_RX'], ['data:VCC', 'TELEM2_VCC']])
    const signal = wires.find((w) => w.from.port === 'PWM2')!
    expect(pairs(signal)).toEqual([['MAIN_2', 'sig1:S'], ['MAIN_GND', 'sig1:G']])
    const phases = wires.find((w) => w.to.port === 'phases')!
    expect(pairs(phases)).toHaveLength(3)
    expect(pairs(wires.find((w) => w.from.partId === 'bat')!)).toEqual([['power:+', 'in:+'], ['power:-', 'in:-']])
  })
  it('names an output that drives another motor', () => {
    const swapped = wires.map((w) => (w.from.port === 'PWM1' ? { ...w, from: { ...w.from, port: 'PWM2' } } : w.from.port === 'PWM2' ? { ...w, from: { ...w.from, port: 'PWM1' } } : w))
    expect(pinFindings(parts, [], swapped).map((f) => f.rule)).toEqual(['motor-order', 'motor-order'])
  })
})

describe('joining contacts', () => {
  const at = (partId: string, pin: string) => ({ partId, pin })
  it('plugs in a whole cable between drone parts, and refuses a plug that does not fit', () => {
    expect(join(index, at('gps', 'data:TX'), at('fc', 'GPS1_RX'))).toMatchObject({ type: 'cable', from: { port: 'data' }, to: { port: 'GPS1' } })
    expect(join(index, at('esc1', 'sig1:S'), at('fc', 'MAIN_4'))).toMatchObject({ type: 'cable', to: { port: 'PWM4' } })
    const refused = join(index, at('gps', 'data:TX'), at('fc', 'MAIN_4'))
    expect(refused).toMatchObject({ type: 'refused' })
    expect((refused as { reason: string }).reason).toMatch(/does not fit.*It fits/)
  })
  it('refuses a second cable on a taken port', () => {
    const wires = autoWire(drone, () => `t${n++}`).wires
    expect(join(index, at('radio', 'data:TX'), at('fc', 'GPS1_RX'), wires)).toMatchObject({ type: 'refused', reason: 'Radio UART already has a cable. Remove it first.' })
  })
  it('uses single wires on a microcontroller', () => {
    expect(join(index, at('esc1', 'sig1:S'), at('uno', 'D9'))).toMatchObject({ type: 'pin', problem: null })
    expect(join(index, at('m1', 'phases:A'), at('uno', 'D9'))).toMatchObject({ type: 'refused' })
    expect(join(index, at('uno', 'NC'), at('uno', 'D9'))).toMatchObject({ type: 'refused' })
  })
  it('warns before damage', () => {
    expect(problems(single(['uno', 'D7'], ['esp', 'GPIO4']))).toEqual([['pin-voltage', 'error']])
    expect(problems(single(['uno', '5V'], ['esp', 'GPIO4']))).toEqual([['pin-voltage', 'error']])
    expect(problems(single(['uno', '3V3'], ['esp', 'GPIO4']))).toEqual([])
    expect(problems(single(['uno', '5V'], ['esp', 'GND_1']))).toEqual([['pin-conflict', 'error']])
    expect(problems(single(['uno', '5V'], ['esp', '3V3']))).toEqual([['pin-conflict', 'error']])
    expect(problems(single(['uno', '5V'], ['esp', '5V']))).toEqual([])
    expect(problems(single(['uno', '5V'], ['uno', 'VIN']))).toEqual([['pin-voltage', 'warning']])
    expect(problems(single(['bat', 'power:+'], ['uno', 'VIN']))).toEqual([['pin-voltage', 'error']])
    expect(problems(single(['uno', 'D7'], ['gps', 'data:RX']))).toEqual([['pin-voltage', 'error']])
    expect(problems(single(['esp', 'GPIO4'], ['gps', 'data:RX']))).toEqual([])
    expect(problems(single(['fc', 'TELEM3_TX'], ['gps', 'data:TX']))).toEqual([['pin-conflict', 'error']])
  })
  it('asks for a common ground once per pair', () => {
    const signal = [single(['uno', 'D9'], ['esc1', 'sig1:S']), single(['uno', 'D10'], ['esc1', 'sig1:S'])]
    expect(pinFindings(parts, signal, []).map((f) => f.rule)).toEqual(['pin-ground'])
    expect(pinFindings(parts, [...signal, single(['uno', 'GND_1'], ['esc1', 'sig1:G'])], [])).toEqual([])
  })
})

describe('sketches', () => {
  it('writes the wired pins and keeps the user’s own code', () => {
    const wires = [single(['esc1', 'sig1:S'], ['esp', 'GPIO25']), single(['esp', 'GND_1'], ['esc1', 'sig1:G'])]
    const pins = pinDefinitions(index, 'esp', wires)
    expect(pins).toContain('const int ESC_1_SIGNAL = 25;')
    expect(pins.match(/const int/g)).toHaveLength(1)
    const mine = newSketch(pins).replace('// Runs again and again.', 'digitalWrite(ESC_1_SIGNAL, HIGH);')
    const next = withPins(mine, pinDefinitions(index, 'esp', []))
    expect(next).toContain('digitalWrite(')
    expect(next).toContain('No signal pins are wired yet')
    expect(withPins(next, pins)).toBe(mine)
    expect(withPins('void setup() {}', pins)).toMatch(/End of the Blaze pins\n\nvoid setup/)
  })
  it('names pins as Arduino code does', () => {
    expect(['D13', 'A0', 'GPIO34', 'SDA', '5V', 'GND_1', 'ICSP_SCK'].map(arduinoPin)).toEqual(['13', 'A0', '34', 'SDA', null, null, null])
    expect([sketchName('Arduino UNO R3 1'), sketchName('  !!  ')]).toEqual(['Arduino_UNO_R3_1', 'sketch'])
  })
  it('exports into a folder of the same name and never replaces another sketch', async () => {
    const root = mkdtempSync(path(tmpdir(), 'blaze-sketch-'))
    try {
      const written = await writeSketch(path(root, 'my blink.ino'), 'one')
      expect(written).toBe(path(root, 'my_blink', 'my_blink.ino'))
      await expect(writeSketch(path(root, 'my blink.ino'), 'two')).rejects.toThrow('already a sketch')
      expect(readFileSync(written, 'utf8')).toBe('one')
      expect(await writeSketch(written, 'three')).toBe(written)
      expect(await readSketch(written)).toEqual({ name: 'my_blink', text: 'three' })
      writeFileSync(path(root, 'a.txt'), 'x')
      await expect(readSketch(path(root, 'a.txt'))).rejects.toThrow('.ino')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
